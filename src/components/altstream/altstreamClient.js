// src/components/altstream/altstreamClient.js
// Every call to the AltStream REST API goes through this module, as every Twitch
// call goes through helixClient.js.
//
// AltStream allows 60 requests per minute per IP across all endpoints. The
// client keeps under that with a sliding window, and a 429 pauses every call
// until its Retry-After has passed.
//
// Tokens go into the Authorization header and nowhere else. Errors are logged by
// status and code only: an axios error object carries the request headers.
//
// Endpoints used: POST /api/v2/chat, GET /api/v2/users/{login}, POST /api/shoutout,
// PATCH /api/v2/rewards/redemptions, and the public GET /api/v1/channels/{login}.

import axios from 'axios';
import config from '../../config/index.js';
import logger from '../../lib/logger.js';
import { getAnyBotCredential, getBotCredential, invalidateBotCredential } from './credentials.js';
import { stripPlatform } from '../../lib/platform.js';

export const REQUEST_TIMEOUT_MS = 10 * 1000;
// AltStream accepted 600 characters in a test; the real limit is unknown, so cap as on Twitch.
export const MAX_MESSAGE_LENGTH = 500;
// 60 per minute is AltStream's limit; keep a few requests of headroom.
export const REQUESTS_PER_MINUTE = 55;
const WINDOW_MS = 60 * 1000;
const MAX_RETRY_AFTER_MS = 60 * 1000;
const DEFAULT_RETRY_AFTER_MS = 5 * 1000;
const MAX_RATE_LIMIT_RETRIES = 2;

export class AltstreamApiError extends Error {
    /**
     * @param {string} message
     * @param {object} details
     * @param {'unreachable'|'rate_limited'|'no_token'} details.kind
     * @param {number} [details.status]
     */
    constructor(message, { kind, status } = {}) {
        super(message);
        this.name = 'AltstreamApiError';
        this.kind = kind;
        this.status = status ?? null;
    }
}

// Start times of recent requests, oldest first.
const recentRequests = [];
// No request goes out before this time (set from a 429's Retry-After).
let blockedUntil = 0;
let sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function _baseUrl() {
    return config.altstream?.apiBaseUrl || 'https://altstream.online';
}

/**
 * Milliseconds to wait from a Retry-After header: seconds or an HTTP date.
 * @param {string|undefined} header
 * @returns {number}
 */
export function parseRetryAfter(header) {
    if (header === undefined || header === null || header === '') return DEFAULT_RETRY_AFTER_MS;
    const seconds = Number(header);
    let ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
    if (!Number.isFinite(ms)) ms = DEFAULT_RETRY_AFTER_MS;
    return Math.min(Math.max(ms, 0), MAX_RETRY_AFTER_MS);
}

// Callers take a slot one at a time. Without this, callers that wait together each
// drop a timestamp that is still in the window, and a burst passes the limit.
let slotQueue = Promise.resolve();

async function _takeSlot() {
    for (;;) {
        const now = Date.now();
        // Checked on each pass: a 429 can set it while this caller sleeps.
        const blockedMs = blockedUntil - now;
        if (blockedMs > 0) {
            await sleep(blockedMs);
            continue;
        }
        while (recentRequests.length && now - recentRequests[0] >= WINDOW_MS) recentRequests.shift();
        if (recentRequests.length < REQUESTS_PER_MINUTE) {
            recentRequests.push(now);
            return;
        }
        // Wait for the oldest request to leave the window.
        await sleep(Math.max(WINDOW_MS - (now - recentRequests[0]), 1));
    }
}

function _waitForSlot() {
    const turn = slotQueue.then(_takeSlot);
    slotQueue = turn.catch(() => {});
    return turn;
}

/**
 * Sends one request, waiting for the rate limit and retrying a 429.
 * @returns {Promise<{status: number, data: any}>}
 * @throws {AltstreamApiError} When AltStream cannot be reached or keeps answering 429.
 */
async function _request({ method, path, token, data, params, label }) {
    for (let attempt = 0; ; attempt++) {
        await _waitForSlot();
        let response;
        try {
            response = await axios.request({
                method,
                url: `${_baseUrl()}${path}`,
                // A public endpoint passes no token and sends no Authorization header.
                headers: {
                    ...(token ? { Authorization: `Bearer ${token}` } : {}),
                    'Content-Type': 'application/json',
                    Accept: 'application/json',
                },
                data,
                params,
                timeout: REQUEST_TIMEOUT_MS,
                validateStatus: () => true,
            });
        } catch (err) {
            logger.warn({ label, code: err?.code || null }, '[AltStream] Request failed');
            throw new AltstreamApiError('AltStream did not answer', { kind: 'unreachable' });
        }

        if (response.status !== 429) return { status: response.status, data: response.data };

        const waitMs = parseRetryAfter(response.headers?.['retry-after']);
        blockedUntil = Math.max(blockedUntil, Date.now() + waitMs);
        if (attempt >= MAX_RATE_LIMIT_RETRIES) {
            logger.warn({ label, waitMs }, '[AltStream] Still rate limited after retries; giving up');
            throw new AltstreamApiError('AltStream rate limit', { kind: 'rate_limited', status: 429 });
        }
        logger.warn({ label, waitMs, attempt: attempt + 1 }, '[AltStream] Rate limited; waiting before retry');
    }
}

async function _channelToken(channelName) {
    const credential = await getBotCredential(channelName);
    return credential ? credential.botToken : null;
}

function _onUnauthorized(channelName, status, label) {
    if (status !== 401 && status !== 403) return;
    // The streamer may have revoked or replaced the token; read it again next time.
    invalidateBotCredential(channelName);
    logger.warn({ channel: channelName, status, label }, '[AltStream] Bot token refused');
}

/**
 * Posts a chat message as the channel's bot.
 * @param {string} channelName - 'as:<login>'.
 * @param {string} text
 * @param {object} [options]
 * @param {string|null} [options.replyToId] - AltStream message ID to reply to.
 * @returns {Promise<{ok: boolean, id?: string, status?: number, reason?: string}>}
 */
export async function sendChatMessage(channelName, text, { replyToId = null } = {}) {
    const token = await _channelToken(channelName);
    if (!token) return { ok: false, reason: 'no_token' };
    const body = { channel: stripPlatform(channelName), message: String(text).slice(0, MAX_MESSAGE_LENGTH) };
    if (replyToId) body.replyToId = String(replyToId);

    const { status, data } = await _request({ method: 'POST', path: '/api/v2/chat', token, data: body, label: 'chat' });
    if (status >= 200 && status < 300) {
        return { ok: true, status, id: data?.id !== undefined && data?.id !== null ? String(data.id) : undefined };
    }
    _onUnauthorized(channelName, status, 'chat');
    return { ok: false, status, reason: 'refused' };
}

/**
 * Looks up an AltStream user by login.
 * @param {string} login - Bare login.
 * @param {object} [options]
 * @param {string} [options.channelName] - Channel whose bot token to use. Any channel's otherwise.
 * @returns {Promise<{id: string, displayName: string, channelName: string, pronouns: string|null, currentGame: any}|null>}
 *   Null when AltStream does not know the login or no token is available.
 */
export async function getUser(login, { channelName = null } = {}) {
    const bare = stripPlatform(String(login || '')).toLowerCase();
    if (!bare) return null;
    let token = channelName ? await _channelToken(channelName) : null;
    // The channel that owns the token in use. It is not always `channelName`.
    let tokenChannel = token ? channelName : null;
    if (!token) {
        const fallback = await getAnyBotCredential();
        token = fallback?.botToken || null;
        tokenChannel = fallback?.channelName || null;
    }
    if (!token) {
        logger.debug({ login: bare }, '[AltStream] No bot token available for a user lookup');
        return null;
    }
    const { status, data } = await _request({ method: 'GET', path: `/api/v2/users/${encodeURIComponent(bare)}`, token, label: 'users' });
    if (status === 404) return null;
    if (status < 200 || status >= 300 || !data || data.id === undefined || data.id === null) {
        if (tokenChannel) _onUnauthorized(tokenChannel, status, 'users');
        logger.warn({ login: bare, status }, '[AltStream] User lookup failed');
        return null;
    }
    return {
        id: String(data.id),
        displayName: typeof data.displayName === 'string' && data.displayName ? data.displayName : bare,
        channelName: typeof data.channelName === 'string' && data.channelName ? data.channelName.toLowerCase() : bare,
        pronouns: typeof data.pronouns === 'string' && data.pronouns ? data.pronouns : null,
        currentGame: data.currentGame ?? null,
        roles: data.roles && typeof data.roles === 'object' ? data.roles : null,
    };
}

/**
 * The game name from AltStream's stream data: a string or an object with a name.
 * @param {unknown} game
 * @returns {string}
 */
function _gameName(game) {
    if (typeof game === 'string') return game.trim();
    if (game && typeof game === 'object') {
        const name = game.name ?? game.title ?? game.displayName;
        return typeof name === 'string' ? name.trim() : '';
    }
    return '';
}

/**
 * Reads the public channel profile and stream status. The endpoint needs no token,
 * so the call sends none and works for a channel that has no bot token.
 * @param {string} login - Bare login. An 'as:' prefix is removed.
 * @param {object} [options]
 * @param {string} [options.channelName] - The channel that asks, for the log only.
 * @returns {Promise<{bio: string, isLive: boolean|null, title: string, game: string, tags: string[]}|null>}
 *   Null when AltStream does not know the channel or the call fails.
 */
export async function getChannel(login, { channelName = null } = {}) {
    const bare = stripPlatform(String(login || '')).toLowerCase();
    if (!bare) return null;
    try {
        const { status, data } = await _request({ method: 'GET', path: `/api/v1/channels/${encodeURIComponent(bare)}`, label: 'channel' });
        if (status === 404) return null;
        // The documented body wraps the channel in `data`. Accept a bare channel too.
        const channel = data?.data && typeof data.data === 'object' ? data.data : data;
        if (status < 200 || status >= 300 || !channel || typeof channel !== 'object') {
            logger.warn({ channel: channelName, login: bare, status }, '[AltStream] Channel lookup failed');
            return null;
        }
        const stream = channel.stream && typeof channel.stream === 'object' ? channel.stream : {};
        const tags = Array.isArray(stream.tags) ? stream.tags : [];
        const text = (value) => (typeof value === 'string' ? value.trim() : '');
        const live = typeof stream.isLive === 'boolean' ? stream.isLive : null;
        return {
            bio: text(channel.bio),
            isLive: live,
            // An offline channel that never streamed reports a placeholder title ("Live Broadcast").
            title: live === false && !stream.startedAt ? '' : text(stream.title),
            game: _gameName(stream.game),
            tags: tags
                .map(tag => (typeof tag === 'string' ? tag : (tag?.name ?? tag?.title ?? tag?.label)))
                .map(text)
                .filter(Boolean),
        };
    } catch (err) {
        logger.warn({ channel: channelName, login: bare, kind: err?.kind || null }, '[AltStream] Channel lookup failed');
        return null;
    }
}

/**
 * Sends AltStream's native shoutout. AltStream allows one per minute per channel and
 * one per two minutes per target; a refusal is reported, not thrown.
 * @param {string} channelName - 'as:<login>'.
 * @param {string} targetLogin - Bare login of the streamer to shout out.
 * @returns {Promise<{success: boolean, status?: number, reason?: string}>}
 */
export async function sendShoutout(channelName, targetLogin) {
    const token = await _channelToken(channelName);
    if (!token) return { success: false, reason: 'no_token' };
    const { status, data } = await _request({
        method: 'POST',
        path: '/api/shoutout',
        token,
        data: { channel: stripPlatform(channelName), target: stripPlatform(String(targetLogin)).toLowerCase() },
        label: 'shoutout',
    });
    _onUnauthorized(channelName, status, 'shoutout');
    const success = status >= 200 && status < 300 && data?.success !== false;
    return { success, status };
}

/**
 * Marks a channel-point redemption as fulfilled or refunds it.
 * @param {string} channelName - 'as:<login>'.
 * @param {string|number} redemptionId
 * @param {'fulfill'|'refund'} action
 * @returns {Promise<{ok: boolean, status?: number, reason?: string}>}
 */
export async function updateRedemption(channelName, redemptionId, action) {
    if (action !== 'fulfill' && action !== 'refund') throw new TypeError(`Unknown redemption action: ${action}`);
    const token = await _channelToken(channelName);
    if (!token) return { ok: false, reason: 'no_token' };
    // AltStream's redemption IDs are numbers; keep any other shape as sent.
    const id = /^\d+$/.test(String(redemptionId)) ? Number(redemptionId) : redemptionId;
    const { status } = await _request({
        method: 'PATCH',
        path: '/api/v2/rewards/redemptions',
        token,
        data: { channel: stripPlatform(channelName), id, action },
        label: `redemption-${action}`,
    });
    _onUnauthorized(channelName, status, `redemption-${action}`);
    return { ok: status >= 200 && status < 300, status };
}

/** Test seams. */
export function _resetAltstreamClient() {
    recentRequests.length = 0;
    blockedUntil = 0;
    slotQueue = Promise.resolve();
}
export function _setSleep(fn) {
    sleep = fn;
}
