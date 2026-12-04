import logger from '../../lib/logger.js';
import { getUsersByLogin } from '../twitch/helixClient.js'; // Import both functions
import { triggerSummarizationIfNeeded } from './summarizer.js'; // To trigger summaries
import { saveChannelLanguage, loadAllChannelLanguages } from './languageStorage.js';
import { nameFromCode } from '../../lib/i18n.js';
import { saveUserTranslation, removeUserTranslation, loadAllUserTranslations } from './translationStorage.js';
import { getEmoteContextString } from '../../lib/geminiEmoteDescriber.js';
import { captureMemories } from '../memory/memoryExtractor.js';
import { PLATFORM_TWITCH, platformOf } from '../../lib/platform.js';

// --- Interfaces (for clarity, not strictly enforced in JS) ---
/*
interface Message {
    timestamp: Date;
    username: string;
    message: string;
    tags: object; // tmi.js message tags
}

interface StreamContext {
    game: string | null;
    gameId: string | null;
    title: string | null;
    tags: string[] | null; // Store as array from API
    language: string | null;
    lastUpdated: Date | null;
    fetchErrorCount: number;
    viewerCount: number | null;
    startedAt: string | null;
    offlineMissCount: number; // consecutive polls reporting offline
    isLive: boolean | null; // explicit live flag from a platform that reports one; null = infer from game (Twitch)
}

interface UserState {
    userId: string; // Immutable Twitch user ID; the userStates map key
    username: string; // Current login (lowercase), for display and logs only
    isTranslating: boolean;
    targetLanguage: string | null;
}

interface ChannelState {
    channelName: string; // e.g., 'xqc'
    broadcasterId: string | null;
    chatHistory: Message[];
    chatSummary: string;
    isSummarizing: boolean; // <-- Lock flag to prevent concurrent summarization
    streamContext: StreamContext;
    userStates: Map<string, UserState>; // Map: Twitch user ID -> UserState
    botLanguage: string | null | undefined; // undefined = never configured (auto-detect from Twitch); null = explicitly English
}
*/

// --- Constants ---
const MAX_CHAT_HISTORY_LENGTH = 40; // Max messages to keep before summarizing
const KEEP_RAW = 15; // Messages kept verbatim after prune — same count the prompt reads
// INVARIANT: MAX_CHAT_HISTORY_LENGTH - KEEP_RAW must be >= 10.
// summarizer.js bails when the segment is < 10 messages. If the gap is too small,
// evicted batches fall below 10 → summarizer returns null → messages are pruned
// without ever being summarized (silent data loss).
const HARD_CAP = MAX_CHAT_HISTORY_LENGTH * 2; // Safety valve: force-prune even on failure
// to prevent unbounded growth during extended LLM outages.

// --- State ---
/** @type {Map<string, ChannelState>} */
const channelStates = new Map();

// --- Helpers ---
/**
 * The one non-English language every participating stream shares, or null.
 * Null when they disagree or any is English: a mixed-language shared session is exactly where the
 * bot should mirror each speaker rather than be nudged toward one language.
 * @param {Array<{language: string|null}>} streamInfos Per-channel stream info.
 * @returns {string|null}
 */
function _sharedStreamLanguage(streamInfos) {
    const names = new Set(streamInfos.map(info => _nonEnglishStreamLanguage(info.language)));
    return names.size === 1 ? [...names][0] : null;
}

/**
 * The stream's language as a readable name, or null when it is English or unknown.
 * English is the implicit default, so naming it would add a line to every prompt for no gain;
 * the line exists to help the bot settle on the right language on a non-English stream.
 * @param {string|null} code Twitch broadcaster_language.
 * @returns {string|null}
 */
function _nonEnglishStreamLanguage(code) {
    const name = nameFromCode(code);
    return name && name !== 'english' ? name : null;
}

function _normalizeStringOrNull(value) {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed.length === 0 ? null : trimmed;
}

// --- Initialization ---
/**
 * Initializes the Context Manager by creating initial state entries
 * for all configured channels.
 * @param {Array<string|{name: string, twitchUserId?: string}>} configuredChannels - Array of channel names or objects with optional twitchUserId.
 */
async function initializeContextManager(configuredChannels = []) {
    if (channelStates.size > 0) {
        logger.warn('Context Manager already initialized or has existing state.');
        // Optionally clear or handle existing state if re-initializing
    } else {
        logger.info('Initializing Context Manager...');
        if (configuredChannels.length === 0) {
            logger.warn('No configured channels provided to Context Manager on initialization.');
        }
        // Pre-populate state for each configured channel
        const channelNames = [];
        for (const channel of configuredChannels) {
            // Support both plain strings and { name, twitchUserId } objects
            const channelName = typeof channel === 'string' ? channel : channel.name;
            const twitchUserId = typeof channel === 'object' ? channel.twitchUserId : null;
            const state = _getOrCreateChannelState(channelName);
            // Pre-seed broadcaster ID from Firestore to avoid Helix login-name lookups
            if (twitchUserId && !state.broadcasterId) {
                state.broadcasterId = String(twitchUserId);
                logger.debug(`[${channelName}] Pre-seeded broadcaster ID from Firestore: ${state.broadcasterId}`);
            }
            channelNames.push(channelName);
        }
        logger.info(`Context Manager initialized for channels: ${channelNames.join(', ')}`);
    }
    // Load language settings from Firestore
    try {
        const languageSettings = await loadAllChannelLanguages();
        // Apply stored settings to memory state
        languageSettings.forEach((language, channelName) => {
            if (channelStates.has(channelName)) {
                channelStates.get(channelName).botLanguage = language;
                logger.debug(`Applied stored language setting for ${channelName}: ${language || 'default'}`);
            }
        });
    } catch (error) {
        logger.error({ err: error }, 'Failed to load stored language settings');
    }

    // Load user translation states from Firestore
    try {
        const translations = await loadAllUserTranslations();
        for (const { channelName, userId, login, targetLanguage } of translations) {
            // Only restore if the channel is configured
            if (channelStates.has(channelName)) {
                const userState = _getOrCreateUserState(channelName, userId, login);
                userState.isTranslating = true;
                userState.targetLanguage = targetLanguage;
                logger.debug(`Restored translation for ${login || userId} in ${channelName}: ${targetLanguage}`);
            }
        }
        if (translations.length > 0) {
            logger.info(`Restored ${translations.length} user translation(s) from Firestore`);
        }
    } catch (error) {
        logger.error({ err: error }, 'Failed to load stored user translations');
    }
}

/**
 * Gets or creates the state object for a given channel.
 * @param {string} channelName - The name of the channel (without '#').
 * @returns {ChannelState} The state object for the channel.
 */
function _getOrCreateChannelState(channelName) {
    if (!channelStates.has(channelName)) {
        // Log level changed to DEBUG as this is now expected during init
        logger.debug(`Creating new state entry for channel: ${channelName}`);
        channelStates.set(channelName, {
            channelName: channelName,
            broadcasterId: null,
            broadcasterBio: null,
            chatHistory: [],
            chatSummary: '',
            isSummarizing: false,
            streamContext: {
                game: null,
                gameId: null,
                title: null,
                tags: null,
                language: null,
                lastUpdated: null,
                fetchErrorCount: 0,
                viewerCount: 0,
                startedAt: null,
                offlineMissCount: 0,
                isLive: null,
            },
            userStates: new Map(), // <-- Initialize the userStates Map here
            botLanguage: undefined, // undefined = never configured; a stored doc (even language:null) makes it explicit
            moderators: [], // <-- Cached moderator display names for LLM context
            summaryGeneration: 0, // <-- Monotonic counter; incremented by clearThematicContext
        });
    }
    return channelStates.get(channelName);
}

/**
 * Gets or creates the state object for a given user within a channel.
 * Keyed by the immutable Twitch user ID so a rename keeps the user's settings.
 * @param {string} channelName - Channel name (without '#').
 * @param {string} userId - Twitch user ID.
 * @param {string|null} [login] - Current login; refreshes the stored display name when given.
 * @returns {UserState} The state object for the user in that channel.
 */
function _getOrCreateUserState(channelName, userId, login = null) {
    const channelState = _getOrCreateChannelState(channelName);
    const key = String(userId);
    const lowerLogin = login ? String(login).toLowerCase() : null;
    if (!channelState.userStates.has(key)) {
        logger.debug(`[${channelName}] Creating new state for user: ${lowerLogin || key} (${key})`);
        channelState.userStates.set(key, {
            userId: key,
            username: lowerLogin || key,
            isTranslating: false,
            targetLanguage: null,
        });
    } else if (lowerLogin) {
        channelState.userStates.get(key).username = lowerLogin;
    }
    return channelState.userStates.get(key);
}

/**
 * Adds a chat message to the specified channel's history and triggers summarization if needed.
 * @param {string} channelName - Channel name (without '#').
 * @param {string} username - User who sent the message.
 * @param {string} message - Message content.
 * @param {object} tags - tmi.js message tags.
 */
async function addMessage(channelName, username, message, tags) {
    const state = _getOrCreateChannelState(channelName);

    // Compute emote context as a separate field (does not modify the original message)
    let emoteContext = null;
    try {
        emoteContext = await getEmoteContextString(tags, message);
    } catch (err) {
        logger.debug({ err: err.message, channel: channelName }, 'Emote context generation failed');
    }

    const newMessage = {
        timestamp: new Date(),
        username,
        message,
        emoteContext,
        tags,
    };

    state.chatHistory.push(newMessage);

    // Check if history is too long AND if a summary isn't already running
    if (state.chatHistory.length > MAX_CHAT_HISTORY_LENGTH && !state.isSummarizing) {
        state.isSummarizing = true; // Set lock
        // Snapshot the boundary *before* the async gap so messages arriving
        // mid-summarization don't fall between evicted and kept windows.
        const boundaryLength = state.chatHistory.length;
        // Capture generation counter to detect clearThematicContext() during the await.
        // If a game change clears the summary mid-summarization, we must NOT overwrite
        // the reset with a stale folded summary that re-injects old-game themes.
        const genBefore = state.summaryGeneration;
        try {
            // Only pass the messages being evicted — NOT the tail we keep.
            // This avoids the "Echo Chamber" bug where kept messages appear
            // in both the summary and the raw window.
            const toEvict = state.chatHistory.slice(0, boundaryLength - KEEP_RAW);
            // These lines are about to be reduced to a summary, so long-term memory gets its
            // look first. Fire-and-forget: it never throws and must not hold up the summarizer.
            captureMemories(channelName, toEvict);
            const summary = await triggerSummarizationIfNeeded(
                channelName,
                toEvict,
                state.chatSummary // previous summary for rolling fold
            );
            if (summary) {
                // Guard: if clearThematicContext ran during the await, discard
                // the stale folded summary — it carries old-game context.
                if (state.summaryGeneration !== genBefore) {
                    logger.info(`[${channelName}] Thematic context was cleared during summarization — discarding stale folded summary.`);
                } else {
                    state.chatSummary = summary;
                }
                // Prune history after successful summarization, keeping everything
                // from the snapshotted boundary onward (plus anything pushed during await)
                state.chatHistory = state.chatHistory.slice(boundaryLength - KEEP_RAW);
                logger.debug(`Summarized and pruned history for ${channelName}. New length: ${state.chatHistory.length}`);
            } else {
                // Summarization failed (transient LLM error). Retain the messages so
                // the next addMessage that exceeds MAX will retry. Only force-prune
                // if we hit the hard cap — the LLM is likely persistently down.
                if (state.chatHistory.length >= HARD_CAP) {
                    logger.warn(`[${channelName}] Summarization failed and history hit hard cap (${HARD_CAP}). Force-pruning to prevent unbounded growth.`);
                    state.chatHistory = state.chatHistory.slice(-KEEP_RAW);
                } else {
                    logger.warn(`[${channelName}] Summarization failed. Retaining messages for retry on next trigger (${state.chatHistory.length}/${HARD_CAP}).`);
                }
            }
        } catch (error) {
            logger.error({ err: error, channel: channelName }, "Error during summarization trigger/pruning.");
            // Retain messages for retry — only force-prune at the hard cap
            if (state.chatHistory.length >= HARD_CAP) {
                logger.warn(`[${channelName}] Summarization threw and history hit hard cap (${HARD_CAP}). Force-pruning.`);
                state.chatHistory = state.chatHistory.slice(-KEEP_RAW);
            } else {
                logger.warn(`[${channelName}] Summarization threw. Retaining messages for retry (${state.chatHistory.length}/${HARD_CAP}).`);
            }
        } finally {
            state.isSummarizing = false; // Release lock
        }
    }
}

/**
 * Updates the stream context information for a channel.
 * @param {string} channelName - Channel name (without '#').
 * @param {object} streamInfo - Object containing game, title, tags, language.
 * @param {string | null} streamInfo.game - Game name.
 * @param {string | null} streamInfo.title - Stream title.
 * @param {string[] | null} streamInfo.tags - Array of tags.
 * @param {string | null} streamInfo.language - Broadcaster language.
 */
function updateStreamContext(channelName, streamInfo) {
    const state = _getOrCreateChannelState(channelName);
    // A platform that reports live state explicitly (a live AltStream channel can have no game)
    // passes isLive; once set, the channel stays on that flag. Twitch never passes it, so its
    // liveness keeps being inferred from the game as before.
    if (typeof streamInfo.isLive === 'boolean') state.streamContext.isLive = streamInfo.isLive;
    state.streamContext.game = _normalizeStringOrNull(streamInfo.game) ?? null;
    state.streamContext.gameId = _normalizeStringOrNull(streamInfo.gameId) ?? state.streamContext.gameId ?? null;
    state.streamContext.title = _normalizeStringOrNull(streamInfo.title) ?? null;
    state.streamContext.tags = streamInfo.tags ?? null;
    state.streamContext.language = _normalizeStringOrNull(streamInfo.language) ?? null;
    state.streamContext.viewerCount = typeof streamInfo.viewerCount === 'number' ? streamInfo.viewerCount : state.streamContext.viewerCount ?? 0;
    state.streamContext.startedAt = _normalizeStringOrNull(streamInfo.startedAt) ?? state.streamContext.startedAt ?? null;
    state.streamContext.lastUpdated = new Date();
    state.streamContext.fetchErrorCount = 0; // Reset errors on successful update
    state.streamContext.offlineMissCount = 0; // Reset offline miss counter on successful live update
    logger.debug({ channel: channelName, context: state.streamContext }, 'Updated stream context.');
}

/**
 * Records a failure to fetch stream context for a channel.
 * @param {string} channelName - Channel name (without '#').
 */
function recordStreamContextFetchError(channelName) {
    const state = _getOrCreateChannelState(channelName);
    state.streamContext.fetchErrorCount += 1;
    logger.warn({ channel: channelName, errorCount: state.streamContext.fetchErrorCount }, 'Recorded stream context fetch error.');
    // Add logic here if needed: e.g., stop polling after X errors
}

/**
 * Records an offline miss (a poll cycle that didn't see the stream live).
 * Clears the context only after a small threshold of consecutive misses to avoid flapping.
 * @param {string} channelName - Channel name (without '#').
 * @param {number} threshold - Number of consecutive misses before clearing.
 */
function recordOfflineMiss(channelName, threshold = 2) {
    const state = _getOrCreateChannelState(channelName);
    state.streamContext.offlineMissCount = (state.streamContext.offlineMissCount || 0) + 1;
    logger.debug({ channel: channelName, misses: state.streamContext.offlineMissCount, threshold }, 'Recorded offline miss.');
    if (state.streamContext.offlineMissCount >= threshold) {
        // Only clear if not already cleared (avoid repeated clearing for offline streams)
        if (state.streamContext.game !== 'N/A') {
            clearStreamContext(channelName);
        }
    }
}

/**
 * Clears the stream-specific context for a channel, typically after going offline.
 * @param {string} channelName - Channel name (without '#').
 */
function clearStreamContext(channelName) {
    const state = _getOrCreateChannelState(channelName);
    state.streamContext.game = 'N/A';
    state.streamContext.gameId = null;
    state.streamContext.title = 'N/A';
    state.streamContext.tags = [];
    state.streamContext.viewerCount = 0;
    state.streamContext.startedAt = null;
    if (typeof state.streamContext.isLive === 'boolean') state.streamContext.isLive = false;
    state.streamContext.lastUpdated = new Date();
    state.streamContext.fetchErrorCount = 0; // Reset error count
    state.streamContext.offlineMissCount = 0; // Reset after clearing
    logger.info(`[${channelName}] Stream context has been cleared.`);
}

/**
 * Clears the thematic context (chatSummary) when a significant context shift
 * occurs, like a game change. This prevents old themes from contaminating
 * new game prompts while preserving recent chat history.
 * @param {string} channelName - Channel name (without '#').
 */
function clearThematicContext(channelName) {
    const state = _getOrCreateChannelState(channelName);
    if (state.chatSummary) {
        logger.info(`[${channelName}] Clearing thematic context (old summary: "${state.chatSummary.substring(0, 50)}...").`);
        state.chatSummary = '';
    }
    // Bump generation so any in-flight summarization knows NOT to overwrite
    // the cleared summary with a stale fold that carries old-game themes.
    state.summaryGeneration = (state.summaryGeneration || 0) + 1;
    // Keep chatHistory intact - it will naturally cycle out old messages
    // and provides useful recent context even across game changes
}

/**
 * Formats recent chat history into a simple string.
 * @param {Message[]} history - Array of message objects.
 * @returns {string} Formatted string (e.g., "User1: msg1\nUser2: msg2").
 */
function _formatRecentHistory(history) {
    return history.map(msg => {
        const base = `${msg.username}: ${msg.message}`;
        return msg.emoteContext ? `${base} ${msg.emoteContext}` : base;
    }).join('\n');
}


/**
 * Retrieves the combined context needed for an LLM prompt.
 * @param {string} channelName - Channel name (without '#').
 * @param {string} currentUsername - The user whose message triggered the request.
 * @param {string} currentMessage - The message content that triggered the request.
 * @param {object|null} userPronouns - The user's pronoun display string and grammatical forms (optional).
 * @returns {object | null} Context object for buildPrompt, or null if state doesn't exist.
 */
function getContextForLLM(channelName, currentUsername, currentMessage, userPronouns = null) {
    if (!channelStates.has(channelName)) {
        logger.warn(`No state found for channel ${channelName} when requesting LLM context.`);
        return null;
    }
    const state = channelStates.get(channelName);
    const recentHistory = state.chatHistory.slice(-KEEP_RAW); // Get last messages for immediate context

    return {
        channelName: state.channelName,
        broadcasterBio: state.broadcasterBio || null,
        streamGame: state.streamContext.game,
        streamGameId: state.streamContext.gameId,
        streamTitle: state.streamContext.title,
        streamTags: state.streamContext.tags?.join(', ') || null, // Join tags array
        // Twitch's broadcaster_language, as a readable name. Supplied to the prompt as context so
        // the bot can fall back to the stream's own language rather than English when the user's
        // language is ambiguous. Never used to force a language.
        streamLanguage: _nonEnglishStreamLanguage(state.streamContext.language),
        viewerCount: state.streamContext.viewerCount ?? 0,
        streamStartedAt: state.streamContext.startedAt ?? null,
        // Explicit live flag (true/false) from a platform that reports one; null means infer from
        // streamGame. See liveStatus.isStreamLive.
        streamIsLive: typeof state.streamContext.isLive === 'boolean' ? state.streamContext.isLive : null,
        chatSummary: state.chatSummary || "No conversation summary available yet.", // Provide default
        recentChatHistory: _formatRecentHistory(recentHistory),
        username: currentUsername, // Pass these through
        currentMessage: currentMessage, // Pass these through
        userPronouns: userPronouns, // Pass these through
        moderators: state.moderators || [],
    };
}

/**
 * Gets merged context from multiple channels in a shared chat session.
 * Combines chat history and stream contexts from all participating channels.
 * @param {string[]} channelNames - Array of channel names participating in the shared session.
 * @param {string} currentUsername - The user currently messaging.
 * @param {string} currentMessage - The current message from the user.
 * @param {object|null} userPronouns - The user's pronouns (optional).
 * @returns {object|null} Merged context for LLM, or null if unable to build.
 */
function getMergedContextForLLM(channelNames, currentUsername, currentMessage, userPronouns = null) {
    if (!Array.isArray(channelNames) || channelNames.length === 0) {
        logger.warn('getMergedContextForLLM called with invalid channelNames');
        return null;
    }

    // Collect all channel states
    const channelContexts = [];
    const allMessages = [];
    const channelSummaries = [];
    const streamInfos = [];
    const channelBios = [];
    const allModeratorsSet = new Set();

    for (const channelName of channelNames) {
        if (!channelStates.has(channelName)) {
            logger.debug(`No state found for channel ${channelName} in merged context`);
            continue;
        }

        const state = channelStates.get(channelName);
        channelContexts.push(state);

        // Collect chat history with channel origin
        const messagesWithOrigin = state.chatHistory.map(msg => ({
            ...msg,
            originChannel: channelName
        }));
        allMessages.push(...messagesWithOrigin);

        // Collect summaries
        if (state.chatSummary && state.chatSummary !== "No conversation summary available yet.") {
            channelSummaries.push(`[${channelName}] ${state.chatSummary}`);
        }

        // Collect stream info
        if (state.streamContext.game && state.streamContext.game !== 'N/A') {
            streamInfos.push({
                channel: channelName,
                game: state.streamContext.game,
                title: state.streamContext.title,
                viewerCount: state.streamContext.viewerCount ?? 0,
                startedAt: state.streamContext.startedAt,
                language: state.streamContext.language
            });
        }

        // Collect broadcaster bios
        if (state.broadcasterBio) {
            channelBios.push(`[${channelName}] ${state.broadcasterBio}`);
        }

        // Collect moderators (deduplicate across channels)
        if (Array.isArray(state.moderators)) {
            for (const mod of state.moderators) {
                allModeratorsSet.add(mod);
            }
        }
    }

    if (allMessages.length === 0) {
        logger.warn('No messages found across any channels in shared session');
        return null;
    }

    // Sort all messages by timestamp to create a unified timeline
    allMessages.sort((a, b) => {
        const timeA = a.timestamp instanceof Date ? a.timestamp : new Date(a.timestamp);
        const timeB = b.timestamp instanceof Date ? b.timestamp : new Date(b.timestamp);
        return timeA - timeB;
    });

    // Take recent messages from the merged timeline
    const recentMergedHistory = allMessages.slice(-KEEP_RAW);

    // Format stream info
    const streamContextText = streamInfos.length > 0
        ? streamInfos.map(info => `${info.channel}: "${info.title}" playing ${info.game} (${info.viewerCount} viewers)`).join('\n')
        : 'No active streams';

    // Format merged summary
    const mergedSummary = channelSummaries.length > 0
        ? channelSummaries.join('\n\n')
        : "No conversation summaries available yet.";

    return {
        channelName: `[Shared: ${channelNames.join(', ')}]`,
        broadcasterBio: channelBios.length > 0 ? channelBios.join('\n') : null,
        isSharedSession: true,
        participatingChannels: channelNames,
        streamGame: streamInfos.map(s => s.game).join(' & ') || 'N/A',
        streamGameId: null, // Not applicable for merged sessions
        streamTitle: `Shared stream: ${channelNames.join(' & ')}`,
        streamTags: null,
        // Only worth stating when every participating channel agrees on one non-English language.
        // Mixed-language raids are exactly the case where the bot should mirror each speaker
        // instead of being nudged toward one language.
        streamLanguage: _sharedStreamLanguage(streamInfos),
        viewerCount: streamInfos.reduce((sum, s) => sum + s.viewerCount, 0),
        streamStartedAt: null,
        streamContextDetails: streamContextText,
        chatSummary: mergedSummary,
        recentChatHistory: _formatRecentHistoryWithOrigin(recentMergedHistory),
        username: currentUsername,
        currentMessage: currentMessage,
        userPronouns: userPronouns,
        moderators: [...allModeratorsSet],
    };
}

/**
 * Formats recent history with channel origin markers.
 * @param {Array} messages - Array of message objects with originChannel property.
 * @returns {string} Formatted chat history.
 */
function _formatRecentHistoryWithOrigin(messages) {
    if (!messages || messages.length === 0) {
        return "No recent messages.";
    }
    return messages.map(msg => {
        const channelMarker = msg.originChannel ? `[${msg.originChannel}] ` : '';
        const base = `${channelMarker}${msg.username}: ${msg.message}`;
        return msg.emoteContext ? `${base} ${msg.emoteContext}` : base;
    }).join('\n');
}

/**
 * Lazily fetches and caches the Twitch broadcaster ID for a channel name. Callers hand the ID to
 * Helix, so a channel on another platform has none here (its Firestore key comes from
 * channelDocKey instead).
 * @param {string} channelName - Channel name (without '#').
 * @returns {Promise<string | null>} Broadcaster user ID, or null if lookup fails or the channel is
 *   not on Twitch.
 */
async function getBroadcasterId(channelName) {
    if (platformOf(channelName) !== PLATFORM_TWITCH) {
        logger.debug({ channel: channelName }, 'No Twitch broadcaster ID for a channel on another platform.');
        return null;
    }
    const state = _getOrCreateChannelState(channelName);
    if (state.broadcasterId) {
        logger.debug(`[${channelName}] Using cached broadcaster ID: ${state.broadcasterId}`);
        return state.broadcasterId;
    }

    logger.info(`[${channelName}] Broadcaster ID not cached. Attempting fetch via Helix...`);

    try {
        // Call getUsersByLogin directly - it handles the Helix client internally
        const users = await getUsersByLogin([channelName]);

        logger.debug({ channel: channelName, userCount: users?.length, usersData: users }, `[${channelName}] Received response from getUsersByLogin.`);

        if (users && users.length > 0 && users[0].id) {
            state.broadcasterId = users[0].id;
            // Always cache bio (even empty string) to prevent re-fetch loops
            state.broadcasterBio = users[0].description || '';
            logger.debug(`[${channelName}] Cached broadcaster bio from login lookup`);
            logger.info(`[${channelName}] Successfully fetched and cached broadcaster ID: ${state.broadcasterId}`);
            return state.broadcasterId;
        } else {
            logger.error(`[${channelName}] Could not find broadcaster ID in Helix response for login name.`);
            return null;
        }
    } catch (error) {
        logger.error({ err: { message: error.message, code: error.code }, channel: channelName }, `[${channelName}] Error during getUsersByLogin call.`);
        return null;
    }
}

/**
 * Gets a list of Twitch channels and their broadcaster IDs currently managed, for the Helix
 * stream poller. Channels on other platforms are left out: their stream state arrives by webhook.
 * Will attempt to fetch missing IDs.
 * @returns {Promise<Array<{channelName: string, broadcasterId: string}>>} List of channels ready for polling.
 */
async function getChannelsForPolling() {
    const channelsToPoll = [];
    const idFetchPromises = [];

    // Use a Set to avoid duplicate fetches if channelStates has duplicates (shouldn't happen with Map)
    const channelsNeedingId = new Set();

    for (const channelName of channelStates.keys()) {
        if (platformOf(channelName) !== PLATFORM_TWITCH) continue;
        const state = channelStates.get(channelName);
        if (state.broadcasterId) {
            channelsToPoll.push({ channelName: state.channelName, broadcasterId: state.broadcasterId });
        } else {
            // Only add if not already trying to fetch
            if (!channelsNeedingId.has(channelName)) {
                channelsNeedingId.add(channelName);
                // --- Added Debugging ---
                logger.debug(`[${channelName}] Adding promise to fetch missing broadcaster ID.`);
                // --- End Added Debugging ---
                idFetchPromises.push(
                    getBroadcasterId(channelName).then(id => {
                        if (id) {
                            // Add to list *after* successful fetch
                            channelsToPoll.push({ channelName: channelName, broadcasterId: id });
                        }
                        // Remove from set regardless of success/failure to prevent retries *within this cycle*
                        channelsNeedingId.delete(channelName);
                    }).catch(err => {
                        // Log errors from the getBroadcasterId promise itself
                        logger.error({ err, channel: channelName }, `[${channelName}] Error resolving getBroadcasterId promise in getChannelsForPolling.`);
                        channelsNeedingId.delete(channelName);
                    })
                );
            }
        }
    }

    // Wait for all fetches initiated in *this cycle* to complete
    if (idFetchPromises.length > 0) {
        logger.debug(`Waiting for ${idFetchPromises.length} broadcaster ID fetches to complete...`);
        await Promise.all(idFetchPromises);
        logger.debug(`Broadcaster ID fetches completed for this cycle.`);
    }

    // Return the list which now includes any IDs fetched successfully during this call
    return channelsToPoll;
}

/**
 * Enables translation mode for a user in a channel.
 * @param {string} channelName - Channel name (without '#').
 * @param {string} userId - Twitch user ID.
 * @param {string|null} login - Current login, for display and the stored document.
 * @param {string} language - Target language.
 */
function enableUserTranslation(channelName, userId, login, language) {
    if (!userId) {
        logger.warn(`[${channelName}] Ignoring translation enable without a user ID (login: ${login})`);
        return;
    }
    const userState = _getOrCreateUserState(channelName, userId, login);
    userState.isTranslating = true;
    userState.targetLanguage = language;
    logger.info(`[${channelName}] Enabled translation to ${language} for user ${userState.username} (${userState.userId})`);
    // Persist to Firestore (fire-and-forget)
    saveUserTranslation(channelName, userState.userId, userState.username, language).catch(err =>
        logger.error({ err }, `[${channelName}] Failed to persist translation for ${userState.username}`)
    );
}

/**
 * Disables translation mode for a user in a channel.
 * @param {string} channelName - Channel name (without '#').
 * @param {string} userId - Twitch user ID.
 * @returns {boolean} True if translation was on and is now off.
 */
function disableUserTranslation(channelName, userId) {
    if (!userId) return false;
    const channelState = channelStates.get(channelName);
    const userState = channelState?.userStates.get(String(userId));
    if (userState && userState.isTranslating) {
        userState.isTranslating = false;
        userState.targetLanguage = null;
        logger.info(`[${channelName}] Disabled translation for user ${userState.username} (${userState.userId})`);
        // Remove from Firestore (fire-and-forget)
        removeUserTranslation(channelName, userState.userId).catch(err =>
            logger.error({ err }, `[${channelName}] Failed to remove translation for ${userState.username}`)
        );
        return true; // Indicate that translation was disabled
    }
    return false; // Indicate translation was already off
}

/**
 * Gets the current translation state for a user.
 * @param {string} channelName - Channel name (without '#').
 * @param {string} userId - Twitch user ID.
 * @returns {UserState | null} The user's state, or null if none exists.
 */
function getUserTranslationState(channelName, userId) {
    if (!userId) return null;
    const channelState = channelStates.get(channelName); // Only check existing channels
    if (!channelState) return null;
    return channelState.userStates.get(String(userId)) || null;
}

/**
 * Returns a user's most recent chat messages in a channel, oldest first.
 * @param {string} channelName - Channel name (without '#').
 * @param {string} username - Chatter login.
 * @param {object} [options]
 * @param {number} [options.limit=5] - Maximum messages to return.
 * @param {number} [options.maxAgeMs=600000] - Ignore messages older than this.
 * @param {string|null} [options.excludeMessageId] - Message id to leave out (e.g. the message being handled).
 * @returns {Array<{timestamp: Date, message: string, tags: object}>}
 */
function getRecentUserMessages(channelName, username, { limit = 5, maxAgeMs = 10 * 60 * 1000, excludeMessageId = null } = {}) {
    const channelState = channelStates.get(channelName);
    if (!channelState || !username) return [];
    const lowerUsername = username.toLowerCase();
    const cutoff = Date.now() - maxAgeMs;
    const result = [];
    for (let i = channelState.chatHistory.length - 1; i >= 0 && result.length < limit; i--) {
        const entry = channelState.chatHistory[i];
        // History is in time order, so the first stale entry ends the search whoever sent it
        if (entry.timestamp.getTime() < cutoff) break;
        // Bot self-messages are stored with the raw login, so compare case-insensitively
        if (entry.username?.toLowerCase() !== lowerUsername) continue;
        const entryId = entry.tags?.id || entry.tags?.['message-id'] || null;
        if (excludeMessageId && entryId === excludeMessageId) continue;
        result.push({ timestamp: entry.timestamp, message: entry.message, tags: entry.tags });
    }
    return result.reverse();
}

/**
 * Sets the bot's language for responses in a specific channel.
 * @param {string} channelName - Channel name (without '#').
 * @param {string} language - Target language (null to use default English).
 * @returns {Promise<boolean>} True if language was set, false if channel not found.
 */
async function setBotLanguage(channelName, language) {
    const channelState = channelStates.get(channelName);
    if (!channelState) {
        logger.warn(`[${channelName}] Attempted to set bot language, but channel not found.`);
        return false;
    }
    // If language is explicitly null or 'english' or 'default', reset to no translation
    if (language === null || language.toLowerCase() === 'english' || language.toLowerCase() === 'default') {
        channelState.botLanguage = null;
        logger.info(`[${channelName}] Bot language reset to default (English)`);
    } else {
        channelState.botLanguage = language;
        logger.info(`[${channelName}] Bot language set to: ${language}`);
    }
    // Save to Firestore
    try {
        await saveChannelLanguage(channelName, channelState.botLanguage);
    } catch (error) {
        logger.error({ err: error }, `Error saving language setting to Firestore for ${channelName}`);
        // Continue even if saving fails - at least memory state is updated
    }
    return true;
}

/**
 * Applies a language that Firestore already holds, without writing it back.
 *
 * This is the path for a change made outside this process — the dashboard writes the same
 * documents `!botlang` does. `setBotLanguage` is the wrong function for that: it would persist the
 * value a second time and start a write loop with the listener that delivered it.
 *
 * @param {string} channelName - Channel name (without '#').
 * @param {string|null|undefined} language - Stored language; null for explicit English, undefined
 *   to clear the choice and fall back to the Twitch stream language.
 * @returns {boolean} True if the channel is tracked and the value was applied.
 */
function applyStoredBotLanguage(channelName, language) {
    const channelState = channelStates.get(channelName);
    if (!channelState) return false;

    channelState.botLanguage = language === undefined ? undefined : _normalizeStringOrNull(language);
    logger.info(`[${channelName}] Bot language applied from storage: ${channelState.botLanguage ?? (language === undefined ? 'auto-detect' : 'default (English)')}`);
    return true;
}

/**
 * Gets the bot's configured language for a specific channel.
 * @param {string} channelName - Channel name (without '#').
 * @returns {string|null} The configured language or null if none/default.
 */
function getBotLanguage(channelName) {
    const channelState = channelStates.get(channelName);
    if (!channelState) {
        logger.debug(`[${channelName}] Attempted to get bot language, but channel not found.`);
        return null;
    }
    // An explicit choice always wins — including `null`, which means a mod ran `!botlang off`.
    if (channelState.botLanguage !== undefined) {
        return channelState.botLanguage;
    }
    return getInferredBotLanguage(channelName);
}

/**
 * The language implied by the channel's Twitch `broadcaster_language`, used only when nobody has
 * configured one. Deliberately not persisted: it must track the Twitch setting rather than freeze
 * a snapshot of it, and an explicit `!botlang` must always be able to override it.
 * @param {string} channelName - Channel name (without '#').
 * @returns {string|null} English language name (e.g. 'spanish'), or null to use English.
 */
function getInferredBotLanguage(channelName) {
    // Same rule as the prompt's stream-language line, including treating 'en' as no signal:
    // it is Twitch's default for unset channels, so it is not evidence of intent.
    return _nonEnglishStreamLanguage(channelStates.get(channelName)?.streamContext?.language);
}

/**
 * Whether this channel's language came from Twitch rather than from an explicit `!botlang`.
 * @param {string} channelName - Channel name (without '#').
 * @returns {boolean}
 */
function isBotLanguageInferred(channelName) {
    const channelState = channelStates.get(channelName);
    if (!channelState || channelState.botLanguage !== undefined) return false;
    return getInferredBotLanguage(channelName) !== null;
}

/**
 * Disables translation for ALL users currently tracked in a specific channel.
 * @param {string} channelName - Channel name (without '#').
 * @returns {number} The number of users whose translation was disabled.
 */
function disableAllTranslationsInChannel(channelName) {
    const channelState = channelStates.get(channelName); // Get existing state
    if (!channelState || !channelState.userStates || channelState.userStates.size === 0) {
        logger.debug(`[${channelName}] No user states found to disable all translations.`);
        return 0; // Nothing to disable
    }

    let disabledCount = 0;
    for (const userState of channelState.userStates.values()) {
        if (userState.isTranslating) {
            userState.isTranslating = false;
            userState.targetLanguage = null;
            disabledCount++;
            logger.debug(`[${channelName}] Disabled translation for user ${userState.username} via global stop.`);
            // Remove from Firestore (fire-and-forget)
            removeUserTranslation(channelName, userState.userId).catch(err =>
                logger.error({ err }, `[${channelName}] Failed to remove translation for ${userState.username}`)
            );
        }
    }

    if (disabledCount > 0) {
        logger.info(`[${channelName}] Disabled translation globally for ${disabledCount} users.`);
    } else {
        logger.info(`[${channelName}] Global translation stop requested, but no users had translation enabled.`);
    }
    return disabledCount;
}

/**
 * Gets all channel states for keep-alive checks.
 * @returns {Map<string, ChannelState>} Map of channel names to their states.
 */
function getAllChannelStates() {
    return new Map(channelStates);
}

/**
 * Returns a shallow snapshot of the current streamContext for a channel.
 * @param {string} channelName
 * @returns {StreamContext | null}
 */
function getStreamContextSnapshot(channelName) {
    const state = channelStates.get(channelName);
    if (!state) return null;
    return { ...state.streamContext };
}

/**
 * Sets the cached moderator list for a channel.
 * @param {string} channelName - Channel name (without '#').
 * @param {string[]} moderatorNames - Array of moderator display names.
 */
function setModerators(channelName, moderatorNames) {
    const state = channelStates.get(channelName);
    if (!state) return;
    state.moderators = Array.isArray(moderatorNames) ? moderatorNames : [];
    logger.debug(`[${channelName}] Cached ${state.moderators.length} moderator(s)`);
}

/**
 * Gets the cached moderator list for a channel.
 * @param {string} channelName - Channel name (without '#').
 * @returns {string[]} Array of moderator display names, or empty array.
 */
function getModerators(channelName) {
    const state = channelStates.get(channelName);
    return state?.moderators || [];
}

/**
 * Gets the cached broadcaster bio for a channel.
 * Uses ?? to preserve empty strings (which mean "fetched but blank").
 * Returns null only when the bio has never been fetched.
 * @param {string} channelName - Channel name (without '#').
 * @returns {string|null} The broadcaster's bio/description, '' if fetched but blank, or null if not yet fetched.
 */
function getBroadcasterBio(channelName) {
    const state = channelStates.get(channelName);
    return state?.broadcasterBio ?? null;
}

/**
 * Sets the broadcaster bio for a channel (used by the stream info poller for pre-seeded channels).
 * Accepts empty strings as a valid sentinel meaning "fetched, but broadcaster has no bio."
 * @param {string} channelName - Channel name (without '#').
 * @param {string} bio - The broadcaster's bio/description (may be empty string).
 */
function setBroadcasterBio(channelName, bio) {
    const state = channelStates.get(channelName);
    if (!state) return;
    state.broadcasterBio = typeof bio === 'string' ? bio : null;
    logger.debug(`[${channelName}] Cached broadcaster bio`);
}

// Define what the "manager" object exposes
const manager = {
    initialize: initializeContextManager,
    addMessage: addMessage,
    updateStreamContext: updateStreamContext,
    recordStreamContextFetchError: recordStreamContextFetchError,
    recordOfflineMiss: recordOfflineMiss,
    getContextForLLM: getContextForLLM,
    getMergedContextForLLM: getMergedContextForLLM,
    getStreamContextSnapshot,
    getBroadcasterBio,
    setBroadcasterBio,
    getBroadcasterId: getBroadcasterId,
    getChannelsForPolling: getChannelsForPolling,
    enableUserTranslation,
    disableUserTranslation,
    getUserTranslationState,
    getRecentUserMessages,
    disableAllTranslationsInChannel,
    setBotLanguage,
    getBotLanguage,
    applyStoredBotLanguage,
    isBotLanguageInferred,
    clearStreamContext,
    clearThematicContext,
    getAllChannelStates,
    setModerators,
    getModerators,
};

/**
 * Gets the singleton Context Manager instance/interface.
 */
function getContextManager() {
    return manager;
}

export {
    initializeContextManager,
    getContextManager,
    getUserTranslationState,
    getRecentUserMessages,
    disableUserTranslation,
    disableAllTranslationsInChannel,
    setBotLanguage,
    getBotLanguage,
    applyStoredBotLanguage,
    isBotLanguageInferred,
    clearStreamContext,
    clearThematicContext,
    setModerators,
    getModerators,
};
