import logger from '../../lib/logger.js';
import { enqueueMessage, enqueueAnnouncement } from '../../lib/ircSender.js';
import { getContextManager } from '../context/contextManager.js';
import { buildContextPrompt, generateSearchResponse, generateStandardResponse } from '../llm/llmClient.js';
import { getChannelAutoChatConfig } from '../context/autoChatStorage.js';
import { removeMarkdownAsterisks } from '../llm/llmUtils.js';
import { applyDeslop } from '../../lib/deslop.js';
import { withLlmCaller } from '../llm/llmRequestLog.js';
import { fetchStreamThumbnail } from '../twitch/streamImageCapture.js';
import { analyzeImage } from '../llm/geminiImageClient.js';
import {
    getChannelInformation,
    getUsersById
} from '../twitch/helixClient.js';
import { pronounService } from '../../lib/pronounService.js';
import { recordChatMessage, getLastMessageAt, seedLastMessageAt } from '../context/channelActivity.js';
import { isStreamLive } from '../context/liveStatus.js';
import { isOwnershipEnabled, ownsChannel } from '../../lib/channelOwnership.js';
import { qualifyFor } from '../../lib/platform.js';
import { sendLocalized } from '../../lib/localizedMessage.js';

/**
 * Strip characters commonly used for prompt injection from user-supplied strings
 * before embedding them in LLM prompts. Keeps alphanumerics, spaces, hyphens,
 * and underscores — which is all a Twitch username can legitimately contain.
 */
function sanitizeForPrompt(str) {
    if (!str || typeof str !== 'string') return str;
    return str.replace(/[\n\r`"'{}[\]()\\]/g, '').trim().slice(0, 50);
}

// AutoChatManager periodically scans channel state and emits context-aware messages

let intervalId = null;
const TICK_MS = 60 * 1000; // 1 minute cadence
const IMAGE_REFRESH_MS = 3 * 60 * 1000; // Refresh thumbnail analysis every 3 minutes

// Internal per-channel runtime state (not persisted).
// Chat activity (last message time) lives in the shared channelActivity tracker.
const runtime = new Map(); // channelName -> { lastAutoAtMs, lastGame, lastSummaryHash, greetedOnStart, lastQuestion, lastAutoKind, lastImageContext, lastImageFetchAtMs }

function now() { return Date.now(); }

function getAggressivenessMinGapMinutes(mode) {
    switch ((mode || 'off').toLowerCase()) {
        case 'low': return 30;
        case 'medium': return 15;
        case 'high': return 7;
        default: return Infinity;
    }
}

function getLullThresholdMinutes(mode) {
    switch ((mode || 'off').toLowerCase()) {
        case 'high': return 3;
        case 'medium': return 5;
        case 'low': return 8;
        default: return Infinity;
    }
}

function getState(channelName) {
    if (!runtime.has(channelName)) runtime.set(channelName, {});
    return runtime.get(channelName);
}

function hashString(s) {
    let h = 0; if (!s) return 0; for (let i = 0; i < s.length; i++) { h = ((h << 5) - h) + s.charCodeAt(i); h |= 0; }
    return h;
}

function choose(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
}

function recordAutoText(state, text) {
    if (!state) return;
    if (typeof text === 'string' && /\?\s*$/.test(text)) {
        state.lastQuestion = text;
        state.lastAutoKind = 'question';
    } else {
        state.lastAutoKind = 'statement';
    }
}

function randomChance(probability) {
    return Math.random() < probability;
}

function endsWithQuestion(text) {
    return typeof text === 'string' && /\?\s*$/.test(text);
}

/**
 * Fetches and analyzes the stream thumbnail to build a visual context string.
 * Throttled to run at most once every IMAGE_REFRESH_MS per channel.
 * On failure, preserves the previous (stale) context rather than clearing it.
 * @param {string} channelName - Channel name without #
 */
async function refreshImageContext(channelName) {
    const state = getState(channelName);
    // Throttle: skip if we fetched recently
    if (state.lastImageFetchAtMs && (now() - state.lastImageFetchAtMs) < IMAGE_REFRESH_MS) return;

    try {
        const thumbnailBuffer = await fetchStreamThumbnail(channelName);
        if (!thumbnailBuffer) {
            logger.debug(`[AutoChatManager] No thumbnail for ${channelName}, keeping previous image context`);
            return;
        }

        const prompt = 'Describe the on-screen gameplay in 1–2 sentences, ≤120 chars. Focus on the game scene only; ignore overlays and webcam. Plain text.';
        const description = await analyzeImage(thumbnailBuffer, prompt);

        if (description && description.trim().length > 0) {
            state.lastImageContext = description.trim();
            logger.info(`[AutoChatManager] Refreshed image context for ${channelName}: "${state.lastImageContext.substring(0, 80)}..."`);
        } else {
            logger.debug(`[AutoChatManager] Image analysis returned empty for ${channelName}, keeping previous context`);
        }
    } catch (err) {
        logger.warn({ err }, `[AutoChatManager] Failed to refresh image context for ${channelName}`);
    } finally {
        state.lastImageFetchAtMs = now();
    }
}

function buildImageContextLine(channelName) {
    const state = getState(channelName);
    return state.lastImageContext ? ` Stream screenshot context: "${state.lastImageContext}"` : '';
}

async function maybeSendGreeting(channelName) {
    // Greet once per stream start
    const cfg = await getChannelAutoChatConfig(channelName);
    if (cfg.categories.greetings !== true) return;
    const state = getState(channelName);
    if (state.greetedOnStart) return;
    const context = getContextManager().getContextForLLM(channelName, 'system', 'stream-online');
    if (!context) return;

    // Skip greeting if the stream has been live for more than 5 minutes
    // (prevents re-greeting after bot restart / Cloud Run cold start)
    const GREETING_WINDOW_MS = 5 * 60 * 1000;
    if (context.streamStartedAt) {
        const streamAgeMs = Date.now() - new Date(context.streamStartedAt).getTime();
        if (streamAgeMs > GREETING_WINDOW_MS) {
            state.greetedOnStart = true;
            return;
        }
    }

    // greetedOnStart is per process. When a channel changes hands inside the
    // greeting window the new owner starts with it unset, so the greeting is
    // also claimed once per stream in Firestore.
    if (isOwnershipEnabled()) {
        const { isDuplicateEvent } = await import('../../lib/distributedCache.js');
        const streamKey = context.streamStartedAt || 'unknown-start';
        if (await isDuplicateEvent(`greeting:${channelName}:${streamKey}`, null, 2 * GREETING_WINDOW_MS, true)) {
            state.greetedOnStart = true;
            return;
        }
    }

    const contextPrompt = buildContextPrompt(context);
    const prompt = `The stream just went live. Write one warm, concise greeting for chat. ≤25 words.`;
    const text = await generateStandardResponse(contextPrompt, prompt, { serviceTier: 'flex', channelName }) || await generateSearchResponse(contextPrompt, prompt, { channelName });
    if (text) {
        // Plain chat message, not an announcement: during a Stream Together session
        // announcements show in every participant's chat, not only this channel's.
        await enqueueMessage(`#${channelName}`, applyDeslop(channelName, removeMarkdownAsterisks(text)));
        recordAutoText(state, text);
        state.greetedOnStart = true;
        state.lastAutoAtMs = now();
    }
}

async function maybeHandleGameChange(channelName, prevGame, newGame) {
    const cfg = await getChannelAutoChatConfig(channelName);
    if (cfg.mode === 'off' || cfg.categories.facts !== true) return;
    const minGapMin = getAggressivenessMinGapMinutes(cfg.mode);
    const state = getState(channelName);
    if (now() - (state.lastAutoAtMs || 0) < minGapMin * 60 * 1000) return;
    // Suppress if chat is currently active (users are already engaging)
    const quietMin = getLullThresholdMinutes(cfg.mode);
    if (now() - getLastMessageAt(channelName) < quietMin * 60 * 1000) return;

    // Clear stale chat summary so old game themes don't contaminate new prompts
    getContextManager().clearThematicContext(channelName);

    // JIT: only fetch/analyze thumbnail when we're actually going to compose a message
    await refreshImageContext(channelName);

    const context = getContextManager().getContextForLLM(channelName, 'system', 'game-change');
    const contextPrompt = buildContextPrompt(context);
    const styles = [
        'make a sharp comparison between the two games (mechanics, pacing, vibe)',
        'offer a bold, friendly prediction about the first session in the new game',
        'share a concise, surprising fact about the new game (no trivia tone)',
        'ask an open-ended question that invites a story or opinion'
    ];
    const style = choose(styles);
    const imageCtx = buildImageContextLine(channelName);
    const baseConstraints = `One sentence. ≤28 words. Relaxed, confident, witty. No trivia phrasing ("did you know"/"fun fact"). No emojis. Don’t repeat: "${state.lastQuestion}" or cliches like "OMG, PS2 nostalgia!". Do not attribute quotes to specific users.`;
    const requireQuestion = state.lastAutoKind === 'statement' || randomChance(0.6);
    let prompt = requireQuestion
        ? `Streamer switched from "${prevGame || 'Unknown'}" to "${newGame}".${imageCtx} ${baseConstraints} Ask ONE open-ended question that makes a specific connection or invites a story about "${newGame}". Must end with a question mark. Avoid generic questions.`
        : `Streamer switched from "${prevGame || 'Unknown'}" to "${newGame}".${imageCtx} ${baseConstraints} ${style}. Make it specific to "${newGame}" and, if relevant, connect it to "${prevGame}". Avoid generic hype or fact-dumps.`;
    // Prefer creative riff first; fall back to grounded if needed
    let text = await generateStandardResponse(contextPrompt, prompt, { serviceTier: 'flex', channelName })
        || await generateSearchResponse(contextPrompt, prompt, { channelName });
    // Constraint guard: if failed question constraint, try alternate once
    if (text && (requireQuestion && !endsWithQuestion(text))) {
        prompt = requireQuestion
            ? `Streamer switched from "${prevGame || 'Unknown'}" to "${newGame}". ${baseConstraints} Ask ONE playful, open question specific to "${newGame}". ≤26 words. Must end with a question mark. No trivia phrasing.`
            : `Streamer switched from "${prevGame || 'Unknown'}" to "${newGame}". ${baseConstraints} Add ONE witty, conversational riff (no facts lecture) about "${newGame}". ≤26 words. No "did you know".`;
        text = await generateStandardResponse(contextPrompt, prompt, { serviceTier: 'flex', channelName })
            || await generateSearchResponse(contextPrompt, prompt, { channelName });
    }
    if (text) {
        // Re-check: suppress if a user message arrived during LLM generation
        if (now() - getLastMessageAt(channelName) < quietMin * 60 * 1000) return;
        await enqueueMessage(`#${channelName}`, applyDeslop(channelName, removeMarkdownAsterisks(text)));
        recordAutoText(state, text);
        state.lastAutoAtMs = now();
    }
}

async function maybeHandleLull(channelName) {
    const cfg = await getChannelAutoChatConfig(channelName);
    if (cfg.mode === 'off' || cfg.categories.questions !== true) return;
    const state = getState(channelName);
    const minGapMin = getAggressivenessMinGapMinutes(cfg.mode);
    // Detect lull: no message for X minutes depending on mode
    const lullThresholdMin = getLullThresholdMinutes(cfg.mode);
    const lastMessageAtMs = getLastMessageAt(channelName);
    if (now() - lastMessageAtMs < lullThresholdMin * 60 * 1000) return;
    if (now() - (state.lastAutoAtMs || 0) < minGapMin * 60 * 1000) return;

    // JIT: only fetch/analyze thumbnail when we're actually going to compose a message
    await refreshImageContext(channelName);

    const context = getContextManager().getContextForLLM(channelName, 'system', 'lull');
    if (!context) return;
    const contextPrompt = buildContextPrompt(context);
    const topic = context.chatSummary || context.streamGame || 'the stream';
    const styles = [
        'introduce a fresh but related angle on the current topic',
        'offer a thought-provoking, non-obvious observation',
        'share a light personal (bot) opinion with a wink',
        'set up a small prompt that encourages storytelling'
    ];
    const style = choose(styles);
    const imageCtx = buildImageContextLine(channelName);
    const baseConstraints = `One sentence. ≤25 words. Relaxed, confident, not anxious. No meta about the lull. No emojis. Don’t repeat: "${state.lastQuestion}". Do not attribute to specific users.`;
    // Prefer statement nudge over question to avoid anxious vibe, unless last auto was statement
    const requireQuestion = state.lastAutoKind === 'statement' || randomChance(0.45);
    let prompt = requireQuestion
        ? `Chat is quiet. Based on "${topic}",${imageCtx} ${baseConstraints} Ask ONE open-ended question that invites a short story or opinion (not yes/no, not trivia). Must end with a question mark.`
        : `Chat is quiet. Based on "${topic}",${imageCtx} ${baseConstraints} ${style}. Make it feel like a natural nudge, not a forced icebreaker. No trivia tone or filler.`;
    let text = await generateStandardResponse(contextPrompt, prompt, { serviceTier: 'flex', channelName })
        || await generateSearchResponse(contextPrompt, prompt, { channelName });
    if (text && (requireQuestion && !endsWithQuestion(text))) {
        prompt = `Chat is quiet. On "${topic}", ${baseConstraints} Ask ONE playful, open question (≤22 words). Must end with a question mark. No trivia phrasing.`;
        text = await generateStandardResponse(contextPrompt, prompt, { serviceTier: 'flex', channelName })
            || await generateSearchResponse(contextPrompt, prompt, { channelName });
    }
    if (text) {
        // Re-check: suppress if a user message arrived during LLM generation
        if (now() - getLastMessageAt(channelName) < lullThresholdMin * 60 * 1000) return;
        await enqueueMessage(`#${channelName}`, applyDeslop(channelName, removeMarkdownAsterisks(text)));
        recordAutoText(state, text);
        state.lastAutoAtMs = now();
    }
}

async function maybeHandleTopicShift(channelName) {
    const cfg = await getChannelAutoChatConfig(channelName);
    if (cfg.mode === 'off' || cfg.categories.facts !== true) return;
    const state = getState(channelName);
    const context = getContextManager().getContextForLLM(channelName, 'system', 'topic-shift');
    if (!context) return;
    const summary = context.chatSummary || '';
    const currentHash = hashString(summary);
    if (state.lastSummaryHash === undefined) { state.lastSummaryHash = currentHash; return; }
    if (currentHash === state.lastSummaryHash) return; // no shift

    const minGapMin = getAggressivenessMinGapMinutes(cfg.mode);
    if (now() - (state.lastAutoAtMs || 0) < minGapMin * 60 * 1000) { state.lastSummaryHash = currentHash; return; }
    // Suppress if chat is currently active
    const quietMin = getLullThresholdMinutes(cfg.mode);
    if (now() - getLastMessageAt(channelName) < quietMin * 60 * 1000) { state.lastSummaryHash = currentHash; return; }

    // JIT: only fetch/analyze thumbnail when we're actually going to compose a message
    await refreshImageContext(channelName);

    const contextPrompt = buildContextPrompt(context);
    const styles = [
        'acknowledge the shift with a witty aside that links old and new',
        'share a concise, relevant piece of context about the new topic (no trivia tone)',
        'offer a playful opinion or hot take on the new topic',
        'ask an open-ended question that builds on what was just said'
    ];
    const style = choose(styles);
    const imageCtx = buildImageContextLine(channelName);
    const baseConstraints = `One sentence. ≤28 words. Natural, conversational, and specific. No trivia phrasing. No emojis. Don’t repeat: "${state.lastQuestion}". Do not invent usernames or attribute quotes unless explicitly provided.`;
    const requireQuestion = state.lastAutoKind === 'statement' || randomChance(0.55);
    let prompt = requireQuestion
        ? `Topic shifted.${imageCtx} ${baseConstraints} Ask ONE open-ended question that shows you noticed the pivot and, if relevant, connects the new topic to the prior one. Must end with a question mark.`
        : `Topic shifted.${imageCtx} ${baseConstraints} ${style}. If possible, connect the new topic to the prior one to show you followed the thread. Avoid generic hype or fact-dumps.`;
    let text = await generateStandardResponse(contextPrompt, prompt, { serviceTier: 'flex', channelName })
        || await generateSearchResponse(contextPrompt, prompt, { channelName });
    if (text && (requireQuestion && !endsWithQuestion(text))) {
        prompt = requireQuestion
            ? `New topic. ${baseConstraints} Ask ONE playful, open question that builds on what was just said. ≤26 words. Must end with a question mark. No trivia phrasing.`
            : `New topic. ${baseConstraints} Add ONE light, witty remark (no facts lecture). ≤26 words. No "did you know".`;
        text = await generateStandardResponse(contextPrompt, prompt, { serviceTier: 'flex', channelName })
            || await generateSearchResponse(contextPrompt, prompt, { channelName });
    }
    if (text) {
        // Re-check: suppress if a user message arrived during LLM generation
        if (now() - getLastMessageAt(channelName) < quietMin * 60 * 1000) { state.lastSummaryHash = currentHash; return; }
        await enqueueMessage(`#${channelName}`, applyDeslop(channelName, removeMarkdownAsterisks(text)));
        recordAutoText(state, text);
        state.lastAutoAtMs = now();
    }
    state.lastSummaryHash = currentHash;
}

// Back-compat wrapper: activity tracking now lives in channelActivity.js
export function notifyUserMessage(channelName, timestampMs) {
    recordChatMessage(channelName, timestampMs || now());
}

export function notifyStreamOnline(channelName) {
    const state = getState(channelName);
    state.greetedOnStart = false;
}

async function maybeSendFarewell(channelName) {
    const cfg = await getChannelAutoChatConfig(channelName);
    if (cfg.categories.greetings !== true) return null;
    const context = getContextManager().getContextForLLM(channelName, 'system', 'stream-offline');
    const contextPrompt = buildContextPrompt(context);
    const prompt = `The stream just ended. Write one warm, concise farewell message for chat. ≤25 words. No emojis.`;
    const text = await generateStandardResponse(contextPrompt, prompt, { serviceTier: 'flex', channelName }) || await generateSearchResponse(contextPrompt, prompt, { channelName });
    if (text) {
        await enqueueAnnouncement(`#${channelName}`, applyDeslop(channelName, removeMarkdownAsterisks(text)), 'primary');
        const state = getState(channelName);
        recordAutoText(state, text);
    }
    return text;
}

export async function notifyStreamOffline(channelName) {
    try {
        return await withLlmCaller('autochat.farewell', () => maybeSendFarewell(channelName));
    } catch (e) {
        logger.warn({ err: e, channelName }, '[AutoChatManager] Error sending farewell');
        return null;
    }
}

// --- Celebration Handlers (follows, subscriptions, raids) ---
async function maybeSendFollowCelebration(channelName) {
    const cfg = await getChannelAutoChatConfig(channelName);
    if (cfg.categories.follows !== true) return;
    const context = getContextManager().getContextForLLM(channelName, 'system', 'event-follow');
    const contextPrompt = buildContextPrompt(context);
    const prompt = `A new follower joined the channel. Write ONE warm, concise celebration message using current stream/game and chat vibe. Do NOT reveal or guess the username. ≤22 words.`;
    const text = await generateStandardResponse(contextPrompt, prompt, { channelName })
        || await generateSearchResponse(contextPrompt, prompt, { channelName });
    if (text) {
        await enqueueAnnouncement(`#${channelName}`, applyDeslop(channelName, removeMarkdownAsterisks(text)), 'blue');
        const state = getState(channelName);
        recordAutoText(state, text);
    }
}

async function maybeSendSubscriptionCelebration(channelName) {
    const cfg = await getChannelAutoChatConfig(channelName);
    if (cfg.categories.subscriptions !== true) return;
    const context = getContextManager().getContextForLLM(channelName, 'system', 'event-subscription');
    const contextPrompt = buildContextPrompt(context);
    const prompt = `A new subscription just happened. Write ONE short, hype thank-you that references current stream context. Do NOT reveal or guess the subscriber's username. ≤22 words.`;
    const text = await generateStandardResponse(contextPrompt, prompt, { channelName })
        || await generateSearchResponse(contextPrompt, prompt, { channelName });
    if (text) {
        await enqueueAnnouncement(`#${channelName}`, applyDeslop(channelName, removeMarkdownAsterisks(text)), 'blue');
        const state = getState(channelName);
        recordAutoText(state, text);
    }
}

async function maybeSendGiftSubCelebration(channelName, total, gifterName, cumulativeTotal) {
    const cfg = await getChannelAutoChatConfig(channelName);
    if (cfg.categories.subscriptions !== true) return;
    const context = getContextManager().getContextForLLM(channelName, 'system', 'event-subscription');
    const contextPrompt = buildContextPrompt(context);
    
    // Fetch pronouns for the gifter if known
    let gifterPronouns = null;
    if (gifterName) {
        const gifterLogin = gifterName.toLowerCase();
        gifterPronouns = await pronounService.getUserPronouns(qualifyFor(channelName, gifterLogin));
    }
    let subjectPhrase = 'They have';
    if (gifterPronouns) {
        const hasVerb = gifterPronouns.Subject === 'They' ? 'have' : 'has';
        subjectPhrase = `${gifterPronouns.Subject} ${hasVerb}`;
    }
    const gifterPhrase = gifterName ? sanitizeForPrompt(gifterName) : 'An anonymous gifter';
    const cumulativePhrase = cumulativeTotal ? ` ${subjectPhrase} gifted ${cumulativeTotal} total in this channel.` : '';
    const prompt = `${gifterPhrase} just gifted ${total} sub${total > 1 ? 's' : ''} to the channel!${cumulativePhrase} Write ONE energetic thank-you that references current stream context and the gift count. Do NOT list individual recipients. ≤28 words.`;
    const text = await generateStandardResponse(contextPrompt, prompt, { channelName })
        || await generateSearchResponse(contextPrompt, prompt, { channelName });
    if (text) {
        await enqueueAnnouncement(`#${channelName}`, applyDeslop(channelName, removeMarkdownAsterisks(text)), 'green');
        const state = getState(channelName);
        recordAutoText(state, text);
    }
}

async function maybeSendRaidCelebration(channelName, raiderUserName, viewerCount, raiderUserId) {
    const cfg = await getChannelAutoChatConfig(channelName);
    if (cfg.categories.raids !== true) return;
    const context = getContextManager().getContextForLLM(channelName, 'system', 'event-raid');
    const contextPrompt = buildContextPrompt(context);
    const viewersPhrase = typeof viewerCount === 'number' && viewerCount > 0 ? `${viewerCount} viewers` : 'raiders';
    const safeRaider = sanitizeForPrompt(raiderUserName) || 'the raiding streamer';

    // Fetch raider info from Twitch Helix API (parallel, best-effort)
    let raiderContext = '';
    if (raiderUserId) {
        try {
            const [channelInfo, userInfo] = await Promise.all([
                getChannelInformation([raiderUserId], 'raid-celebration-channel'),
                getUsersById([raiderUserId], 'raid-celebration-user'),
            ]);
            const ch = channelInfo?.[0];
            const usr = userInfo?.[0];
            const raiderPronouns = await pronounService.getUserPronouns(qualifyFor(channelName, raiderUserName.toLowerCase()));
            const subject = raiderPronouns ? raiderPronouns.Subject : 'They';
            const wasVerb = subject === 'They' ? 'were' : 'was';

            const parts = [];
            if (ch?.game_name) parts.push(`${subject} ${wasVerb} streaming: ${ch.game_name}${ch.title ? ` — "${ch.title}"` : ''}`);
            if (ch?.tags?.length) parts.push(`Tags: ${ch.tags.join(', ')}`);
            if (usr?.description) parts.push(`Bio: ${usr.description}`);
            if (usr?.broadcaster_type) parts.push(`Status: ${usr.broadcaster_type}`);
            if (parts.length) {
                raiderContext = `\nAbout the raider:\n- ${parts.join('\n- ')}`;
            }
            logger.info({ channelName, raiderUserId, hasChannelInfo: !!ch, hasUserInfo: !!usr }, '[AutoChat] Fetched raider info for raid celebration');
        } catch (err) {
            logger.warn({ err: err.message, raiderUserId }, '[AutoChat] Failed to fetch raider info, using generic prompt');
        }
    }

    const prompt = raiderContext
        ? `A raid just arrived from ${safeRaider} with ${viewersPhrase}.${raiderContext}\n\nWrite ONE energetic welcome that naturally references what they were doing and finds a connection to our current stream. Invite raiders to hang out, but assure the streamer it's okay to "raid and run" or go rest. ≤35 words.`
        : `A raid just arrived from ${safeRaider} with ${viewersPhrase}. Write ONE energetic welcome that fits the current game/topic. Invite raiders to hang out, but assure the streamer it's okay to "raid and run" or go rest. ≤30 words.`;
    const text = await generateStandardResponse(contextPrompt, prompt, { channelName })
        || await generateSearchResponse(contextPrompt, prompt, { channelName });
    if (text) {
        await enqueueAnnouncement(`#${channelName}`, applyDeslop(channelName, removeMarkdownAsterisks(text)), 'orange');
        const state = getState(channelName);
        recordAutoText(state, text);
    }
}

// --- AltStream support events (tips, shop purchases) ---
// AltStream has no follow or gift-sub events, but it has tips and shop purchases.
// They share the subscriptions switch: all three are viewers paying the channel.

async function maybeSendTipCelebration(channelName, supporterName, amount, currency) {
    const cfg = await getChannelAutoChatConfig(channelName);
    if (cfg.categories.subscriptions !== true) return;
    // A tip or a purchase can be the first event after a cold start, before the channel has context.
    const context = getContextManager().getContextForLLM(channelName, 'system', 'event-tip') || { channelName };
    const contextPrompt = buildContextPrompt(context);
    const who = sanitizeForPrompt(supporterName) || 'A viewer';
    const safeCurrency = sanitizeForPrompt(currency || '').replace(/[^A-Za-z$€£¥]/g, '').slice(0, 5);
    const amountPhrase = typeof amount === 'number' && amount > 0 ? ` ${amount}${safeCurrency ? ` ${safeCurrency}` : ''}` : '';
    const prompt = `${who} just sent a tip${amountPhrase ? ` of${amountPhrase}` : ''}. Write ONE warm, energetic thank-you that references current stream context. Do not quote or invent a tip message. ≤25 words.`;
    const text = await generateStandardResponse(contextPrompt, prompt, { channelName })
        || await generateSearchResponse(contextPrompt, prompt, { channelName });
    if (text) {
        await enqueueAnnouncement(`#${channelName}`, applyDeslop(channelName, removeMarkdownAsterisks(text)), 'green');
        recordAutoText(getState(channelName), text);
    }
}

async function maybeSendShopCelebration(channelName, itemName) {
    const cfg = await getChannelAutoChatConfig(channelName);
    if (cfg.categories.subscriptions !== true) return;
    // A tip or a purchase can be the first event after a cold start, before the channel has context.
    const context = getContextManager().getContextForLLM(channelName, 'system', 'event-shop') || { channelName };
    const contextPrompt = buildContextPrompt(context);
    const item = sanitizeForPrompt(itemName);
    const prompt = `Someone just bought ${item ? `"${item}"` : 'something'} from the channel shop. Write ONE short, warm thank-you that references current stream context. Do NOT reveal or guess the buyer's username. ≤22 words.`;
    const text = await generateStandardResponse(contextPrompt, prompt, { channelName })
        || await generateSearchResponse(contextPrompt, prompt, { channelName });
    if (text) {
        await enqueueAnnouncement(`#${channelName}`, applyDeslop(channelName, removeMarkdownAsterisks(text)), 'green');
        recordAutoText(getState(channelName), text);
    }
}

/**
 * A tip on AltStream. Shares the subscriptions celebration switch.
 * @param {string} channelName
 * @param {string|null} supporterName - Display name, or null when anonymous or unknown.
 * @param {number|null} amount
 * @param {string|null} currency
 */
export async function notifyTip(channelName, supporterName, amount, currency) {
    try {
        await withLlmCaller('autochat.tip', () => maybeSendTipCelebration(channelName, supporterName, amount, currency));
    } catch (e) { /* ignore */ }
}

/**
 * A shop purchase on AltStream. Shares the subscriptions celebration switch.
 * @param {string} channelName
 * @param {string|null} itemName
 */
export async function notifyShopPurchase(channelName, itemName) {
    try {
        await withLlmCaller('autochat.shop', () => maybeSendShopCelebration(channelName, itemName));
    } catch (e) { /* ignore */ }
}

/**
 * The stream is live but this process did not see it start (a cold start mid-stream on
 * a platform that reports no start time). Marks the greeting as done so the bot does
 * not greet a stream that started long ago.
 * @param {string} channelName
 */
export function notifyStreamSeenLive(channelName) {
    getState(channelName).greetedOnStart = true;
}

/**
 * Welcomes a chatter's first message in the channel, when the platform flags it
 * (AltStream may; Twitch EventSub does not). Behind the greetings switch, and only
 * while auto-chat is on, as for the stream-start greeting.
 * @param {string} channelName
 * @param {string} displayName
 */
export async function notifyFirstChatter(channelName, displayName) {
    try {
        const cfg = await getChannelAutoChatConfig(channelName);
        // Same gate as the stream-start greeting, which only runs while auto-chat is on.
        if ((cfg.mode || 'off') === 'off' || cfg.categories.greetings !== true || !displayName) return;
        await sendLocalized(`#${channelName}`, 'autoChat.FirstChatterWelcome', { displayName },
            `Welcome to chat, @${displayName}! Glad you're here.`);
    } catch (e) {
        logger.debug({ err: e, channelName }, '[AutoChatManager] First-chatter welcome skipped');
    }
}

export async function notifyFollow(channelName) {
    try {
        await withLlmCaller('autochat.follow', () => maybeSendFollowCelebration(channelName));
    } catch (e) { /* ignore */ }
}

export async function notifySubscription(channelName) {
    try {
        await withLlmCaller('autochat.sub', () => maybeSendSubscriptionCelebration(channelName));
    } catch (e) { /* ignore */ }
}

export async function notifyGiftSubs(channelName, total, gifterName, cumulativeTotal) {
    try {
        await withLlmCaller('autochat.giftsub', () => maybeSendGiftSubCelebration(channelName, total, gifterName, cumulativeTotal));
    } catch (e) { /* ignore */ }
}

export async function notifyRaid(channelName, raiderUserName, viewerCount, raiderUserId) {
    try {
        await withLlmCaller('autochat.raid', () => maybeSendRaidCelebration(channelName, raiderUserName, viewerCount, raiderUserId));
    } catch (e) { /* ignore */ }
}

export async function startAutoChatManager() {
    if (intervalId) {
        logger.warn('[AutoChatManager] Already running');
        return intervalId;
    }
    logger.info('[AutoChatManager] Starting...');
    const contextManager = getContextManager();
    // Prime lastMessageAt for known channels
    for (const [channelName, state] of contextManager.getAllChannelStates()) {
        const s = getState(channelName);
        const last = state.chatHistory?.[state.chatHistory.length - 1]?.timestamp;
        if (last) seedLastMessageAt(channelName, new Date(last).getTime());
        s.lastAutoAtMs = 0;
        s.greetedOnStart = false;
        s.lastGame = state.streamContext?.game || null;
        s.lastSummaryHash = hashString(state.chatSummary || '');
    }

    intervalId = setInterval(async () => {
        try {
            for (const [channelName, state] of contextManager.getAllChannelStates()) {
                // Another instance auto-chats in channels it owns.
                if (!ownsChannel(channelName)) continue;
                const cfg = await getChannelAutoChatConfig(channelName);
                if ((cfg.mode || 'off') === 'off') continue;

                // Stream must be live to auto-chat
                if (!isStreamLive(channelName)) continue;

                // Detect game change
                const currentGame = state.streamContext?.game || null;
                const prevGame = getState(channelName).lastGame;
                if (currentGame && prevGame && currentGame !== prevGame) {
                    await withLlmCaller('autochat.game-change', () => maybeHandleGameChange(channelName, prevGame, currentGame));
                }
                getState(channelName).lastGame = currentGame;

                // Greet on start (first tick while live)
                await withLlmCaller('autochat.greeting', () => maybeSendGreeting(channelName));

                // Topic shift detection
                await withLlmCaller('autochat.topic-shift', () => maybeHandleTopicShift(channelName));

                // Lull detection
                await withLlmCaller('autochat.lull', () => maybeHandleLull(channelName));
            }
        } catch (err) {
            logger.error({ err }, '[AutoChatManager] Error during tick');
        }
    }, TICK_MS);

    return intervalId;
}

export function stopAutoChatManager() {
    if (intervalId) {
        clearInterval(intervalId);
        intervalId = null;
        logger.info('[AutoChatManager] Stopped');
    }
}

// --- Ad Notification (unified handler) ---
/**
 * Generates an ad notification message WITHOUT sending it. Used for prefetching.
 * @param {string} channelName - Channel name
 * @param {'warning'|'starting'} type - Notification type
 * @param {number} seconds - Seconds until ad or ad duration
 * @returns {Promise<string|null>} Generated message text, or null if generation failed
 */
export async function generateAdNotification(channelName, type, seconds) {
    try {
        const cfg = await getChannelAutoChatConfig(channelName);
        if (!cfg || cfg.categories?.ads !== true) return null;

        const context = getContextManager().getContextForLLM(channelName, 'system', `event-ad-${type}`);
        if (!context) return null;

        const contextPrompt = buildContextPrompt(context);
        const gameName = context.streamGame || 'the stream';
        const secs = Math.max(5, Math.round(seconds || 60));

        const prompt = type === 'warning'
            ? `An ad is scheduled to start in about ${secs} seconds while they are playing ${gameName}. Write ONE friendly, concise pre-alert to chat. ≤22 words. No spam.`
            : `An ad break of ${secs} seconds is starting while they are playing ${gameName}. Write ONE short, funny and friendly heads-up to chat. ≤28 words. No commands or emojis spam.`;

        const text = await withLlmCaller('ad-notification', async () =>
            await generateStandardResponse(contextPrompt, prompt, { serviceTier: 'flex', channelName })
            || await generateSearchResponse(contextPrompt, prompt, { channelName }));
        return text ? applyDeslop(channelName, removeMarkdownAsterisks(text)) : null;
    } catch (error) {
        logger.error({ err: error, channelName, type }, '[AutoChatManager] Error generating ad notification');
        return null;
    }
}

/**
 * Sends an ad notification to chat. Single source of truth for all ad-related notifications.
 * @param {string} channelName - Channel name
 * @param {'warning'|'starting'} type - Notification type: 'warning' for pre-ad alert, 'starting' for ad start
 * @param {number} seconds - For 'warning': seconds until ad. For 'starting': ad duration in seconds.
 * @param {string} [prefetchedText] - Optional pre-generated message text to send directly
 * @param {string|number} [occurrenceId] - Identifies the specific ad break, so the
 *   distributed dedup lock is scoped to it rather than to the whole channel.
 *   Omit when the caller has no stable identifier for the occurrence.
 */
async function sendAdNotification(channelName, type, seconds, prefetchedText, occurrenceId) {
    try {
        const cfg = await getChannelAutoChatConfig(channelName);
        // Ad notifications are independent of auto-chat mode - only check ads category
        if (!cfg || cfg.categories?.ads !== true) return;

        // Distributed dedup: prevent duplicate sends when multiple Cloud Run instances
        // are polling the same ad schedule. The key is scoped to the specific ad break
        // where the caller knows it, because a snooze moves the ad only five minutes —
        // a channel-wide key would let a stale warning latch the lock and suppress the
        // corrected one that follows inside the TTL.
        const { isDuplicateEvent } = await import('../../lib/distributedCache.js');
        const dedupKey = occurrenceId
            ? `ad-notify:${channelName}:${type}:${occurrenceId}`
            : `ad-notify:${channelName}:${type}`;
        if (await isDuplicateEvent(dedupKey, null, 5 * 60 * 1000, true)) {
            logger.info({ channelName, type }, '[AutoChatManager] Ad notification already sent by another instance — skipping');
            return;
        }

        let text = prefetchedText;
        if (!text) {
            // No prefetched text — generate on the fly as fallback
            text = await generateAdNotification(channelName, type, seconds);
        }
        if (!text) return;

        await enqueueMessage(`#${channelName}`, text);
        const state = getState(channelName);
        recordAutoText(state, text);
    } catch (error) {
        logger.error({ err: error, channelName, type }, '[AutoChatManager] Error during ad notification');
    }
}

// Public API - backwards compatible wrappers
export async function notifyAdSoon(channelName, secondsUntil, prefetchedText, adAtMs) {
    await sendAdNotification(channelName, 'warning', secondsUntil, prefetchedText, adAtMs);
}

export async function notifyAdBreak(channelName, adEvent) {
    const duration = adEvent?.duration_seconds || adEvent?.duration || 60;
    await sendAdNotification(channelName, 'starting', duration);
}

// Exported for testing only
export { refreshImageContext, buildImageContextLine, maybeSendGreeting, maybeSendFarewell };
export function _getRuntime() { return runtime; }
