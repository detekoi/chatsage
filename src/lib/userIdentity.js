// src/lib/userIdentity.js
//
// Login <-> Twitch user ID resolution for chatters.
//
// Chatter-scoped data (memories, opt-outs, game stats, translation settings) is identified by the
// immutable Twitch user ID, never by login: a login changes on rename and can later be claimed by
// someone else. Every chat message carries both, so the pairs are learned for free as chat flows;
// a login typed into chat ("!hug @bob") is resolved from what was seen, then from Helix.
//
// IDs and logins are platform-qualified (src/lib/platform.js). A bare value is Twitch; an
// AltStream chatter is 'as:<author id>' and their login is looked up as 'as:<login>', so the
// Twitch user 'bob' and the AltStream user 'bob' are two different people here. Callers in a
// channel qualify a typed login for that channel with qualifyFor(channelName, login).
import logger from './logger.js';
import { getUsersByLogin } from '../components/twitch/helixClient.js';
import { getUser as getAltstreamUser } from '../components/altstream/altstreamClient.js';
import {
    PLATFORM_ALTSTREAM,
    PLATFORM_TWITCH,
    isQualifiedUserId,
    isValidLogin,
    platformOf,
    stripPlatform,
    withPlatform,
} from './platform.js';

const MAX_ENTRIES = 10000;
const HELIX_BATCH_SIZE = 100;
// Pairs seen in chat are refreshed on every message; ones fetched from Helix age out so a
// released-and-reclaimed login can't stay pinned to its previous owner.
const HELIX_RESULT_TTL_MS = 60 * 60 * 1000;
// A single character typed in chat is far more often a stray word than a handle.
const MIN_LOGIN_LENGTH = 2;
// AltStream has no batch lookup and allows 60 requests a minute for everything the bot
// does, so one resolveUserIds call asks about a few logins at most, and a login AltStream
// does not know is not asked about again for a while.
const ALTSTREAM_LOOKUPS_PER_CALL = 5;
const ALTSTREAM_MISS_TTL_MS = 5 * 60 * 1000;
/** @type {Map<string, number>} qualified login -> time until which it is not asked about again */
const altstreamMisses = new Map();

/** @type {Map<string, {id: string, expiresAt: number}>} qualified login -> id, insertion order = LRU order */
const idsByLogin = new Map();
/** @type {Map<string, string>} id -> qualified login */
const loginsById = new Map();

/**
 * Normalizes a login as typed in chat: trims, drops a leading '@', lowercases. A login
 * qualified for another platform ('as:Bob') keeps its prefix and is checked against that
 * platform's login rules.
 * @param {string} raw
 * @returns {string|null} The (qualified) login, or null when it isn't login-shaped.
 */
export function normalizeLogin(raw) {
    if (typeof raw !== 'string') return null;
    const handle = raw.trim().replace(/^@/, '').toLowerCase();
    if (handle.startsWith('#')) return null;
    const platform = platformOf(handle);
    const login = platform === PLATFORM_TWITCH ? handle : stripPlatform(handle).replace(/^@/, '');
    if (login.length < MIN_LOGIN_LENGTH || !isValidLogin(platform, login)) return null;
    return withPlatform(platform, login);
}

function _touch(map, key, value) {
    map.delete(key);
    map.set(key, value);
    if (map.size > MAX_ENTRIES) map.delete(map.keys().next().value);
}

function _remember(userId, login, ttlMs) {
    const previousLogin = loginsById.get(userId);
    if (previousLogin && previousLogin !== login && idsByLogin.get(previousLogin)?.id === userId) {
        idsByLogin.delete(previousLogin);
    }
    _touch(idsByLogin, login, { id: userId, expiresAt: Date.now() + ttlMs });
    _touch(loginsById, userId, login);
}

/**
 * Records a login/ID pair seen on a chat message or EventSub event. The ID decides the
 * platform: a bare login next to an 'as:' ID is recorded as that AltStream user's login.
 * @param {string} userId - Qualified user ID (numeric for Twitch, 'as:...' for AltStream).
 * @param {string} login
 */
export function noteUser(userId, login) {
    const id = userId ? String(userId) : '';
    if (!isQualifiedUserId(id) || typeof login !== 'string') return;
    const normalized = normalizeLogin(withPlatform(platformOf(id), login.trim().replace(/^@/, '')));
    if (!normalized) return;
    _remember(id, normalized, Infinity);
}

/**
 * The login a user ID was last seen with, from cache only. Always the bare login, the
 * name the user goes by on their own platform.
 * @param {string} userId
 * @returns {string|null}
 */
export function currentLogin(userId) {
    const login = loginsById.get(String(userId));
    return login ? stripPlatform(login) : null;
}

/**
 * The user ID a login was last seen with, from cache only.
 * @param {string} login - Bare for Twitch, 'as:<login>' for AltStream.
 * @returns {string|null}
 */
export function cachedUserId(login) {
    const entry = idsByLogin.get(normalizeLogin(login));
    return entry && entry.expiresAt > Date.now() ? entry.id : null;
}

/**
 * Resolves logins (as typed: '@Bob', 'bob') to user IDs. Words that aren't login-shaped are
 * ignored. Never throws; a login the platform doesn't know is simply absent from the result.
 *
 * Bare logins are Twitch logins: cache first, then Helix. 'as:' logins are AltStream logins:
 * cache first, then the AltStream API (see _lookUpAltStreamLogins); they are never sent to Helix.
 * @param {string[]} logins - Qualify AltStream logins with qualifyFor(channelName, login).
 * @returns {Promise<Map<string, string>>} normalized (qualified) login -> user ID
 */
export async function resolveUserIds(logins) {
    const resolved = new Map();
    const misses = [];
    const otherPlatformMisses = [];
    const now = Date.now();
    for (const raw of logins || []) {
        const login = normalizeLogin(raw);
        if (!login || resolved.has(login) || misses.includes(login) || otherPlatformMisses.includes(login)) continue;
        const cached = idsByLogin.get(login);
        if (cached && cached.expiresAt > now) resolved.set(login, cached.id);
        else if (platformOf(login) === PLATFORM_TWITCH) misses.push(login);
        else otherPlatformMisses.push(login);
    }

    if (otherPlatformMisses.length > 0) {
        for (const [login, id] of await _lookUpAltStreamLogins(otherPlatformMisses)) resolved.set(login, id);
    }

    for (let i = 0; i < misses.length; i += HELIX_BATCH_SIZE) {
        const batch = misses.slice(i, i + HELIX_BATCH_SIZE);
        try {
            const users = await getUsersByLogin(batch, 'User ID resolution');
            for (const user of users || []) {
                const login = normalizeLogin(user?.login);
                if (!login || !user.id) continue;
                _remember(String(user.id), login, HELIX_RESULT_TTL_MS);
                resolved.set(login, String(user.id));
            }
        } catch (error) {
            logger.warn({ err: error, count: batch.length }, '[UserIdentity] Login lookup failed');
        }
    }
    return resolved;
}

/**
 * Resolves AltStream logins the chat-learned cache does not know, one API call each
 * (GET /api/v2/users/{username}). Hits are cached like Helix results.
 * @param {string[]} logins - 'as:' qualified logins.
 * @returns {Promise<Map<string, string>>} qualified login -> 'as:' user ID
 */
async function _lookUpAltStreamLogins(logins) {
    const found = new Map();
    const now = Date.now();
    const toAsk = logins.filter(login => {
        const until = altstreamMisses.get(login);
        if (until === undefined) return true;
        if (until > now) return false;
        altstreamMisses.delete(login);
        return true;
    });
    if (toAsk.length > ALTSTREAM_LOOKUPS_PER_CALL) {
        logger.debug({ count: toAsk.length, limit: ALTSTREAM_LOOKUPS_PER_CALL }, '[UserIdentity] Too many AltStream logins to look up; asking about the first few');
    }
    for (const login of toAsk.slice(0, ALTSTREAM_LOOKUPS_PER_CALL)) {
        try {
            const user = await getAltstreamUser(stripPlatform(login));
            const qualifiedLogin = user ? normalizeLogin(withPlatform(PLATFORM_ALTSTREAM, user.channelName)) : null;
            if (!user || !qualifiedLogin) {
                _touch(altstreamMisses, login, now + ALTSTREAM_MISS_TTL_MS);
                continue;
            }
            const id = withPlatform(PLATFORM_ALTSTREAM, user.id);
            _remember(id, qualifiedLogin, HELIX_RESULT_TTL_MS);
            if (qualifiedLogin === login) found.set(login, id);
        } catch (error) {
            // Unreachable or rate limited: the rest would fail the same way.
            logger.warn({ kind: error?.kind ?? null, count: toAsk.length }, '[UserIdentity] AltStream login lookup failed');
            break;
        }
    }
    return found;
}

/** Test seam. */
export function _altstreamMissCount() {
    return altstreamMisses.size;
}

/** Test seam. */
export function _clearUserIdentityCache() {
    idsByLogin.clear();
    loginsById.clear();
    altstreamMisses.clear();
}
