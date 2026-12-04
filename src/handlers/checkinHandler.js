// src/handlers/checkinHandler.js
// Handles Channel Points redemption events matched to the Daily Check-In reward

import logger from '../lib/logger.js';
import { enqueueMessage } from '../lib/ircSender.js';
import { getCheckinConfig, recordCheckin } from '../components/customCommands/checkinStorage.js';
import { parseVariables } from '../components/customCommands/variableParser.js';
import { resolvePrompt } from '../components/customCommands/promptResolver.js';
import { withLlmCaller } from '../components/llm/llmRequestLog.js';
import { getContextManager } from '../components/context/contextManager.js';
import { buildContextPrompt } from '../components/llm/gemini/prompts.js';
import { CHECKIN_SOURCE } from '../components/llm/inferenceHistoryStorage.js';
import { pronounService } from '../lib/pronounService.js';
import { noteUser } from '../lib/userIdentity.js';
import { PLATFORM_ALTSTREAM, PLATFORM_TWITCH, isValidLogin, platformOf, qualifyFor, stripPlatform, withPlatform } from '../lib/platform.js';
import { updateRedemption } from '../components/altstream/altstreamClient.js';

/**
 * The check-in config field that holds the AltStream reward the streamer picked in the
 * dashboard (chatsage-web-ui/functions/src/api/checkin.altstream.ts). The Twitch reward
 * is in `rewardId`, which the bot creates; AltStream rewards are made by the streamer.
 */
export const ALTSTREAM_REWARD_ID_FIELD = 'altstreamRewardId';

/**
 * Handle a Channel Points redemption event for the Daily Check-In feature.
 * Called from eventsub.js when a channel.channel_points_custom_reward_redemption.add event fires.
 *
 * @param {object} event - The EventSub redemption event payload.
 */
export async function handleCheckinRedemption(event) {
    const channelLogin = (event?.broadcaster_user_login || event?.broadcaster_user_name)?.toLowerCase();
    const rewardId = event?.reward?.id;
    const userId = event?.user_id;
    const userName = event?.user_name || event?.user_login || 'Viewer';

    if (!channelLogin || !rewardId || !userId) {
        logger.debug({ channelLogin, rewardId, userId },
            '[CheckinHandler] Missing required fields in redemption event');
        return;
    }

    // Load the channel's check-in config
    const config = await getCheckinConfig(channelLogin);
    if (!config || !config.enabled) {
        logger.debug({ channelLogin }, '[CheckinHandler] Check-in not enabled for this channel');
        return;
    }

    // Match the reward ID
    if (config.rewardId !== rewardId) {
        logger.debug({ channelLogin, rewardId, configuredRewardId: config.rewardId },
            '[CheckinHandler] Redemption is not for the check-in reward');
        return;
    }

    const userLogin = (event?.user_login || userName).toLowerCase();
    await _recordAndRespond({ channelLogin, config, userId, userName, userLogin });
}

/**
 * Records a check-in and posts the response. Shared by the Twitch and AltStream paths.
 * @param {object} params
 * @param {string} params.channelLogin - In-memory channel name ('as:<login>' on AltStream).
 * @param {object} params.config - The channel's check-in config.
 * @param {string} params.userId - Qualified user ID.
 * @param {string} params.userName - Display name.
 * @param {string} params.userLogin - Bare lowercase login.
 * @param {boolean} [params.requireRecorded=false] - Throw, without posting, when the count
 *   could not be saved (recordCheckin reports that as count 0). The AltStream path refunds then.
 */
async function _recordAndRespond({ channelLogin, config, userId, userName, userLogin, requireRecorded = false }) {
    // Record the check-in
    const { count, isNew } = await recordCheckin(channelLogin, userId, userName);
    if (requireRecorded && !count) {
        throw new Error('Check-in was not recorded');
    }

    logger.info({
        channel: channelLogin,
        user: userName,
        userId,
        count,
        isNew,
    }, '[CheckinHandler] Check-in recorded');

    // Fetch user pronouns (fire and forget / non-blocking if slow)
    // We await it here since we need it for context, but it has a short timeout
    noteUser(userId, userLogin);
    const grammar = await pronounService.getUserPronouns(qualifyFor(channelLogin, userLogin));
    const userPronouns = grammar ? { display: grammar.display, grammar } : null;

    // Build response context
    const channel = `#${channelLogin}`;
    const context = {
        user: userName,
        channel: channelLogin,
        args: [],
        useCount: count,
        checkinCount: count,
        userPronouns,
    };

    // Helper: build the static fallback message
    // HeyGuys is a Twitch emote; elsewhere it would show as a plain word.
    const buildStaticMessage = async () =>
        config.responseTemplate
            ? await parseVariables(config.responseTemplate, context)
            : (platformOf(channelLogin) === PLATFORM_TWITCH
                ? `@${userName} Daily check-in #${count}! HeyGuys`
                : `@${userName} Daily check-in #${count}!`);

    let responseMessage;

    if (config.useAi && config.aiPrompt) {
        // AI mode: resolve the prompt template, then feed to LLM
        const startTime = Date.now();
        try {
            const resolvedPrompt = await parseVariables(config.aiPrompt, context);

            // Gather stream context and chat context for richer AI responses
            let streamContextString = null;
            let botLanguage = null;
            let chatContext = null;
            try {
                const contextManager = getContextManager();
                botLanguage = contextManager.getBotLanguage(channelLogin);
                const llmContext = contextManager.getContextForLLM(channelLogin, userName, '', userPronouns);
                if (llmContext) {
                    streamContextString = buildContextPrompt(llmContext);
                    if (llmContext.recentChatHistory) {
                        chatContext = llmContext.recentChatHistory;
                    }
                }
            } catch (ctxError) {
                logger.debug({ err: ctxError, channel: channelLogin },
                    '[CheckinHandler] Could not gather stream context, proceeding without it');
            }

            // resolvePrompt encapsulates the full dedup lifecycle:
            // fetch history → inject into prompt → generate → log response
            const aiResponse = await withLlmCaller('checkin', () => resolvePrompt(resolvedPrompt, botLanguage, streamContextString, true /* isCheckin */, {
                channel: channelLogin,
                source: CHECKIN_SOURCE,
                chatContext,
                useMemory: true,
                memoryUserIds: [userId],
            }));

            const elapsed = Date.now() - startTime;

            if (aiResponse) {
                responseMessage = aiResponse;
                logger.debug({ channel: channelLogin, user: userName, elapsed },
                    '[CheckinHandler] AI response received');
            } else {
                // AI returned empty — use static template
                logger.warn({ channel: channelLogin, user: userName, elapsed },
                    '[CheckinHandler] AI returned empty, using static template');
                responseMessage = await buildStaticMessage();
            }
        } catch (error) {
            logger.error({ err: error, channel: channelLogin, user: userName },
                '[CheckinHandler] AI resolution failed, using static template');
            responseMessage = await buildStaticMessage();
        }
    } else {
        // Static mode: resolve the response template
        responseMessage = await buildStaticMessage();
    }

    // Send the message
    await enqueueMessage(channel, responseMessage);
}

/**
 * Reads a redemption from an AltStream event. The webhook shape is not confirmed, so
 * this accepts the REST shape ({id, rewardId, rewardName, user: {id, username, displayName}})
 * and close variants, and returns null fields for anything missing.
 * @param {object} event
 * @returns {{redemptionId: string|null, rewardId: string|null, user: {id: string|null, login: string|null, displayName: string|null}}}
 */
export function parseAltstreamRedemption(event) {
    const src = event?.redemption && typeof event.redemption === 'object' ? event.redemption : (event || {});
    const asId = (value) => (value === undefined || value === null || value === '' ? null : String(value));
    // The live chat event names the viewer in `redemption.from` (confirmed 2026-12-03); the
    // REST list uses `user`. The event also carries the viewer as its top-level `author`.
    const user = src.from || src.user || src.redeemer || src.author || event?.author || {};
    const login = user.username ?? user.channelName ?? user.login ?? null;
    return {
        redemptionId: asId(src.id ?? src.redemptionId),
        rewardId: asId(src.rewardId ?? src.reward?.id),
        user: {
            id: asId(user.id),
            login: typeof login === 'string' ? login.trim().toLowerCase() : null,
            displayName: typeof user.displayName === 'string' && user.displayName ? user.displayName : null,
        },
    };
}

/**
 * Handles an AltStream reward redemption for the Daily Check-In. A redemption of the
 * reward the streamer picked is recorded, answered, and then marked fulfilled on
 * AltStream; if the bot cannot record it, the viewer's points are refunded. Other
 * rewards are left alone for the streamer.
 * @param {string} channelName - 'as:<login>'.
 * @param {object} event - The raw AltStream redemption event.
 * @returns {Promise<'ignored'|'fulfilled'|'refunded'|'failed'>}
 */
export async function handleAltstreamCheckinRedemption(channelName, event) {
    const { redemptionId, rewardId, user } = parseAltstreamRedemption(event);
    if (!rewardId) {
        logger.debug({ channel: channelName }, '[CheckinHandler] AltStream redemption without a reward ID');
        return 'ignored';
    }

    const config = await getCheckinConfig(channelName);
    const configuredRewardId = config?.[ALTSTREAM_REWARD_ID_FIELD];
    if (!config || !config.enabled || !configuredRewardId || String(configuredRewardId) !== rewardId) {
        logger.debug({ channel: channelName, rewardId }, '[CheckinHandler] AltStream redemption is not for the check-in reward');
        return 'ignored';
    }

    const settle = async (action) => {
        if (!redemptionId) {
            logger.warn({ channel: channelName, action }, '[CheckinHandler] AltStream redemption has no ID; cannot settle it');
            return false;
        }
        try {
            const result = await updateRedemption(channelName, redemptionId, action);
            if (!result.ok) {
                logger.warn({ channel: channelName, redemptionId, action, status: result.status ?? null, reason: result.reason ?? null },
                    '[CheckinHandler] AltStream did not accept the redemption update');
            }
            return result.ok;
        } catch (err) {
            logger.warn({ channel: channelName, redemptionId, action, kind: err?.kind ?? null }, '[CheckinHandler] AltStream redemption update failed');
            return false;
        }
    };

    const login = user.login && isValidLogin(PLATFORM_ALTSTREAM, user.login) ? user.login : null;
    if (!user.id || !login) {
        logger.warn({ channel: channelName, redemptionId }, '[CheckinHandler] AltStream check-in redemption names no usable viewer; refunding');
        return (await settle('refund')) ? 'refunded' : 'failed';
    }

    try {
        await _recordAndRespond({
            channelLogin: channelName,
            config,
            userId: withPlatform(PLATFORM_ALTSTREAM, user.id),
            userName: user.displayName || login,
            userLogin: stripPlatform(login),
            requireRecorded: true,
        });
    } catch (err) {
        logger.error({ err, channel: channelName, redemptionId }, '[CheckinHandler] AltStream check-in failed; refunding');
        return (await settle('refund')) ? 'refunded' : 'failed';
    }
    return (await settle('fulfill')) ? 'fulfilled' : 'failed';
}
