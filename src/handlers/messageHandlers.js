import logger from '../lib/logger.js';
import { logInteraction } from '../lib/activityLogger.js';
import { enqueueMessage } from '../lib/ircSender.js';
import { translateText, SAME_LANGUAGE } from '../lib/translationUtils.js';
import { handleStandardLlmQuery, resolveSharedSessionId } from '../components/llm/llmUtils.js';
import { withLlmCaller } from '../components/llm/llmRequestLog.js';
import { STOP_TRANSLATION_TRIGGERS, getMentionStopTriggers } from '../constants/botConstants.js';
import * as sharedChatManager from '../components/twitch/sharedChatManager.js';
import { getEmoteImageParts } from '../lib/geminiEmoteDescriber.js';
import { sendLocalized, sendLocalizedResult } from '../lib/localizedMessage.js';
import { resolveUserIds } from '../lib/userIdentity.js';
import { botLoginFor } from '../lib/botIdentity.js';
import { qualifyFor } from '../lib/platform.js';



/**
 * Handles pending report responses for numeric messages
 * @param {Object} params - Parameters object
 * @returns {Promise<boolean>} True if a report was processed, false otherwise
 */
export async function handlePendingReport({
    message,
    cleanChannel,
    lowerUsername,
    channel,
    tags,
    riddleManager,
    triviaManager,
    geoManager,
    contextManager
}) {
    // Check if message is purely numeric
    if (!/^\d+$/.test(message.trim())) {
        return false;
    }

    logger.debug(`[BotJS] Numeric message "${message.trim()}" from ${lowerUsername} in ${cleanChannel}. Checking for pending report.`);
    const userId = tags?.['user-id'] || null;

    // Try Riddle first
    let reportFinalizationResult = await riddleManager.finalizeReportWithRoundNumber(cleanChannel, lowerUsername, message.trim(), userId);
    if (reportFinalizationResult.message !== null) {
        await sendLocalizedResult(channel, reportFinalizationResult);
        logger.info(`[BotJS] Numeric message from ${lowerUsername} was processed by Riddle finalizeReportWithRoundNumber. Result message: "${reportFinalizationResult.message}"`);
        contextManager.addMessage(cleanChannel, lowerUsername, message, tags).catch(err => {
            logger.error({ err, channel: cleanChannel, user: lowerUsername }, 'Error adding numeric report response to context');
        });
        return true;
    }

    // Try Trivia next
    reportFinalizationResult = await triviaManager.finalizeReportWithRoundNumber(cleanChannel, lowerUsername, message.trim(), userId);
    if (reportFinalizationResult.message !== null) {
        await sendLocalizedResult(channel, reportFinalizationResult);
        logger.info(`[BotJS] Numeric message from ${lowerUsername} was processed by Trivia finalizeReportWithRoundNumber. Result message: "${reportFinalizationResult.message}"`);
        contextManager.addMessage(cleanChannel, lowerUsername, message, tags).catch(err => {
            logger.error({ err, channel: cleanChannel, user: lowerUsername }, 'Error adding numeric report response to context');
        });
        return true;
    }

    // Try Geo last
    reportFinalizationResult = await geoManager.finalizeReportWithRoundNumber(cleanChannel, lowerUsername, message.trim(), userId);
    if (reportFinalizationResult.message !== null) {
        await sendLocalizedResult(channel, reportFinalizationResult);
        logger.info(`[BotJS] Numeric message from ${lowerUsername} was processed by Geo finalizeReportWithRoundNumber. Result message: "${reportFinalizationResult.message}"`);
        contextManager.addMessage(cleanChannel, lowerUsername, message, tags).catch(err => {
            logger.error({ err, channel: cleanChannel, user: lowerUsername }, 'Error adding numeric report response to context');
        });
        return true;
    }

    // No pending report found
    logger.debug(`[BotJS] Numeric message "${message.trim()}" from ${lowerUsername}: no pending report found. Continuing to game answer processing.`);
    return false;
}

/**
 * Handles stop translation requests
 * @param {Object} params - Parameters object
 * @returns {Promise<boolean>} True if a stop request was handled, false otherwise
 */
export async function handleStopTranslation({
    message,
    lowerMessage,
    cleanChannel,
    lowerUsername,
    channel,
    tags,
    isModOrBroadcaster,
    contextManager
}) {
    const botLogin = botLoginFor(cleanChannel);
    const mentionStopTriggers = botLogin ? getMentionStopTriggers(botLogin) : [];

    let isStopRequest = false;
    let targetUserForStop = lowerUsername; // Default to self
    let stopGlobally = false;

    // Check for command "!translate stop [user|all]"
    if (lowerMessage.startsWith('!translate stop')) {
        isStopRequest = true;
        const parts = message.trim().split(/ +/); // Split by spaces
        if (parts.length > 2) {
            const target = parts[2].toLowerCase().replace(/^@/, '');
            if (target === 'all') {
                if (isModOrBroadcaster) {
                    stopGlobally = true;
                }
                // else: command handler will reject permission
            } else {
                if (isModOrBroadcaster) {
                    targetUserForStop = target;
                }
                // else: command handler will reject permission
            }
        }
        // If just "!translate stop", targetUserForStop remains self
    }
    // Check for natural language stop phrases
    else if (STOP_TRANSLATION_TRIGGERS.some(phrase => lowerMessage === phrase)) {
        isStopRequest = true; // Stop for self
    }
    // Check for mention stop phrases
    else if (mentionStopTriggers.some(phrase => lowerMessage === phrase)) {
        isStopRequest = true; // Stop for self
    }

    if (!isStopRequest) {
        return false;
    }

    logger.info(`[${cleanChannel}] User ${lowerUsername} initiated stop request (target: ${stopGlobally ? 'all' : targetUserForStop}, global: ${stopGlobally}).`);

    // Add message to context before processing stop
    contextManager.addMessage(cleanChannel, lowerUsername, message, tags).catch(err => {
        logger.error({ err, channel: cleanChannel, user: lowerUsername }, 'Error adding stop request to context');
    });

    // Execute stop logic (permission check happens in command/here)
    if (stopGlobally) { // Already checked permission above
        const count = contextManager.disableAllTranslationsInChannel(cleanChannel);
        const replyToId = tags?.id || tags?.['message-id'] || null;
        await sendLocalized(channel, 'cmd.messageHandlers.OkayStoppedTranslationsGlobally', { count }, `Okay, stopped translations globally for ${count} user(s).`, { replyToId });
    } else {
        // Check permission if target is not self
        if (targetUserForStop !== lowerUsername && !isModOrBroadcaster) {
            await sendLocalized(channel, 'cmd.messageHandlers.OnlyModsBroadcasterCan', {}, `Only mods/broadcaster can stop translation for others.`, { replyToId: tags?.id || tags?.['message-id'] || null });
        } else {
            const replyToId = tags?.id || tags?.['message-id'] || null;
            // Translation settings are keyed by Twitch user ID; a mod's target is typed as a login.
            let targetUserId = tags?.['user-id'] ? String(tags['user-id']) : null;
            if (targetUserForStop !== lowerUsername) {
                const lookupLogin = qualifyFor(cleanChannel, targetUserForStop);
                const resolved = await resolveUserIds([lookupLogin]);
                targetUserId = resolved.get(lookupLogin) || null;
                if (!targetUserId) {
                    await sendLocalized(channel, 'cmd.translate.UserNotFound', { targetUsername: targetUserForStop }, `User "${targetUserForStop}" not found.`, { replyToId });
                    return true;
                }
            }
            const wasStopped = contextManager.disableUserTranslation(cleanChannel, targetUserId);
            if (targetUserForStop === lowerUsername) { // Message for self stop
                await sendLocalized(channel,
                    wasStopped ? 'cmd.messageHandlers.TranslationStopped' : 'cmd.messageHandlers.TranslationAlreadyOff',
                    {},
                    wasStopped ? `Translation stopped.` : `Translation was already off.`,
                    { replyToId });
            } else { // Message for mod stopping someone else
                await sendLocalized(channel,
                    wasStopped ? 'cmd.messageHandlers.StoppedTranslationFor' : 'cmd.messageHandlers.TranslationAlreadyOffFor',
                    { user: targetUserForStop },
                    wasStopped ? `Stopped translation for ${targetUserForStop}.` : `Translation was already off for ${targetUserForStop}.`,
                    { replyToId });
            }
        }
    }

    return true;
}

/**
 * Removes Twitch emotes from a message using its EventSub fragments, so the
 * translator doesn't echo emote codes back as text. Falls back to the raw
 * message when no fragments are available.
 * @param {string} message - Raw chat message
 * @param {Array|null} fragments - EventSub message fragments
 * @returns {string} Message text without emotes
 */
export function stripEmotesFromMessage(message, fragments) {
    if (!Array.isArray(fragments) || fragments.length === 0) {
        return typeof message === 'string' ? message.trim() : '';
    }
    return fragments
        .filter(frag => frag.type !== 'emote')
        .map(frag => frag.text || '')
        .join('')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Collects surrounding chat that helps the translator tell which language a
 * message is in: the chatter's recent messages and the message being replied to.
 * @returns {{priorMessages: string[], replyParent: {displayName: string, text: string}|null}}
 */
export function buildTranslationContext({ contextManager, cleanChannel, lowerUsername, tags }) {
    const currentId = tags?.id || tags?.['message-id'] || null;
    const recent = contextManager?.getRecentUserMessages?.(cleanChannel, lowerUsername, { excludeMessageId: currentId }) || [];
    const priorMessages = recent
        // Commands say nothing about the language the chatter speaks
        .filter(entry => typeof entry.message === 'string' && !entry.message.trim().startsWith('!'))
        .map(entry => stripEmotesFromMessage(entry.message, entry.tags?.fragments))
        .filter(Boolean);

    const parentText = tags?.['reply-parent-msg-body'];
    const replyParent = typeof parentText === 'string' && parentText.trim()
        ? { displayName: tags['reply-parent-display-name'] || tags['reply-parent-user-login'] || null, text: parentText }
        : null;

    return { priorMessages, replyParent };
}

/**
 * Handles automatic translation for messages
 * @param {Object} params - Parameters object
 * @returns {Promise<boolean>} True if translation was performed, false otherwise
 */
export async function handleAutoTranslation({
    message,
    cleanChannel,
    lowerUsername,
    channel,
    tags,
    userState,
    wasTranslateCommand,
    contextManager
}) {
    // Only translate if enabled and NOT the translate command itself
    if (!userState?.isTranslating || !userState.targetLanguage || wasTranslateCommand) {
        return false;
    }

    const textToTranslate = stripEmotesFromMessage(message, tags?.fragments);
    if (!textToTranslate) {
        logger.debug(`[${cleanChannel}] Message from ${lowerUsername} is only emotes, skipping translation`);
        return false;
    }

    logger.debug(`[${cleanChannel}] Translating message from ${lowerUsername} to ${userState.targetLanguage}`);
    try {
        const translationContext = buildTranslationContext({ contextManager, cleanChannel, lowerUsername, tags });
        const translatedText = await translateText(textToTranslate, userState.targetLanguage, translationContext);
        if (translatedText && translatedText !== SAME_LANGUAGE) {
            const reply = `🌐💬 ${translatedText}`;
            const replyToId = tags?.id || tags?.['message-id'] || null;
            // Already in the user's requested language; don't re-translate into the channel's bot language
            await enqueueMessage(channel, reply, { replyToId, skipTranslation: true });
            return true;
        } else if (translatedText === SAME_LANGUAGE) {
            logger.debug(`[${cleanChannel}] Message from ${lowerUsername} already in ${userState.targetLanguage}, skipping translation`);
            return false;
        } else {
            logger.warn(`[${cleanChannel}] Failed to translate message for ${lowerUsername}`);
            return false;
        }
    } catch (err) {
        logger.error({ err, channel: cleanChannel, user: lowerUsername }, 'Error during automatic translation.');
        return false;
    }
}

/**
 * Handles bot mentions and replies
 * @param {Object} params - Parameters object
 */
export async function handleBotMention({
    message,
    cleanChannel,
    lowerUsername,
    displayName,
    channel,
    tags
}) {
    const botLower = botLoginFor(cleanChannel);
    // No known bot login on this platform yet: an empty one would match every '@'.
    if (!botLower) return;
    const mentionPrefix = `@${botLower}`;
    const lowerMsg = message.toLowerCase();
    const isMention = lowerMsg.includes(mentionPrefix);
    const isReplyToBot = (tags && tags['reply-parent-user-login'] && tags['reply-parent-user-login'].toLowerCase() === botLower) || false;

    if (!isMention && !isReplyToBot) {
        return;
    }

    if (message.startsWith('!')) {
        return; // Skip commands
    }

    let userMessageContent = message;
    if (isMention) {
        // Remove the @mention from wherever it appears (case-insensitive)
        userMessageContent = message.replace(new RegExp(`@${botLower}`, 'i'), '').replace(/  +/g, ' ').trim();
    }

    if (!userMessageContent) {
        logger.debug(`Ignoring empty mention/reply from ${displayName} in ${cleanChannel}`);
        return;
    }

    // Fetch emote images for direct multimodal LLM input
    const emoteImageParts = await getEmoteImageParts(tags);

    const triggerType = isReplyToBot ? 'reply' : 'mention';
    logInteraction(cleanChannel, triggerType);
    const replyToId = tags?.id || tags?.['message-id'] || null;

    // The message being replied to. For a reply to the bot this is usually a one-shot
    // command answer (!game, !ask, !search) that never went through the chat session,
    // so without it "how do I connect it" has nothing to resolve against.
    const parentBody = typeof tags?.['reply-parent-msg-body'] === 'string' ? tags['reply-parent-msg-body'].trim() : '';
    const replyParent = parentBody
        ? {
            displayName: tags['reply-parent-display-name'] || tags['reply-parent-user-login'] || null,
            text: parentBody,
            isBot: isReplyToBot
        }
        : null;
    const queryOptions = { replyParent, userId: tags?.['user-id'] || null };

    // Check if channel is in a shared chat session
    const sessionId = await resolveSharedSessionId(cleanChannel);

    if (sessionId) {
        // Channel is in a shared chat session
        const channelLogins = sharedChatManager.getSessionChannelLogins(sessionId);

        logger.info({
            channel: cleanChannel,
            user: lowerUsername,
            trigger: triggerType,
            sessionId,
            sharedWith: channelLogins
        }, `[SharedChat:${sessionId}] Bot interaction detected in shared session with: ${channelLogins.join(', ')}`);

        // Use session ID for context instead of single channel
        withLlmCaller('mention-chat', () => handleStandardLlmQuery(channel, cleanChannel, displayName, lowerUsername, userMessageContent, triggerType, replyToId, sessionId, emoteImageParts, queryOptions))
            .catch(err => logger.error({ err, sessionId }, 'Error in async shared chat interaction handler call'));
    } else {
        // Normal single-channel interaction
        logger.info({ channel: cleanChannel, user: lowerUsername, trigger: triggerType }, 'Bot interaction detected, triggering standard LLM query...');

        withLlmCaller('mention-chat', () => handleStandardLlmQuery(channel, cleanChannel, displayName, lowerUsername, userMessageContent, triggerType, replyToId, null, emoteImageParts, queryOptions))
            .catch(err => logger.error({ err }, 'Error in async interaction handler call'));
    }
}

/**
 * Processes game guesses
 * @param {Object} params - Parameters object
 */
export function processGameGuesses({
    message,
    cleanChannel,
    userId,
    lowerUsername,
    displayName,
    geoManager,
    triviaManager,
    riddleManager
}) {
    if (message.startsWith('!')) {
        return; // Skip commands
    }

    // Pass potential guess to the game managers
    geoManager.processPotentialGuess(cleanChannel, userId, lowerUsername, displayName, message);
    triviaManager.processPotentialAnswer(cleanChannel, userId, lowerUsername, displayName, message);
    riddleManager.processPotentialAnswer(cleanChannel, userId, lowerUsername, displayName, message);
}
