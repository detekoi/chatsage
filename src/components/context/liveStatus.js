// src/components/context/liveStatus.js
// Shared stream checks used by auto-chat, timers and the chat games.

import { getContextManager } from './contextManager.js';

/**
 * Whether a channel's stream is currently live, based on the context
 * manager's stream state. A platform that reports live state explicitly
 * (streamIsLive true/false) is taken at its word, since a live AltStream
 * channel can have no game. Otherwise (Twitch) live means a real game is set,
 * not the 'N/A' placeholder.
 * @param {string} channelName - Channel name (without #).
 * @returns {boolean}
 */
export function isStreamLive(channelName) {
    const ctx = getContextManager().getContextForLLM(channelName, 'system', 'live-check');
    if (!ctx) return false;
    if (typeof ctx.streamIsLive === 'boolean') return ctx.streamIsLive;
    return !!(ctx.streamGame && ctx.streamGame !== 'N/A');
}

/**
 * The game a channel is streaming, from the same stream state that
 * isStreamLive reads.
 * @param {string} channelName - Channel name (without #).
 * @returns {string|null} The game name, or null when no game is known.
 */
export function getStreamGame(channelName) {
    try {
        const ctx = getContextManager().getContextForLLM(channelName, 'system', 'stream-game');
        return ctx && ctx.streamGame && ctx.streamGame !== 'N/A' ? ctx.streamGame : null;
    } catch {
        return null;
    }
}
