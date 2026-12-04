// src/components/altstream/credentials.js
// The AltStream bot token for each channel. The dashboard stores it at
// users/{as:<id>}/private/altstream = { botToken, botName, tokenId, tokenPrefix, verifiedAt }
// (chatsage-web-ui/functions/src/altstream/credentials.ts). The bot only reads it.
//
// The token is a secret: it is never logged, and it never leaves this module
// except to go into an Authorization header in altstreamClient.js.

import { getFirestore } from '../../lib/firestore.js';
import logger from '../../lib/logger.js';
import { channelDocKey } from '../../lib/channelKey.js';
import { getActiveChannels } from '../../lib/allowList.js';
import { PLATFORM_ALTSTREAM, platformOf } from '../../lib/platform.js';

const USERS_COLLECTION = 'users';
const PRIVATE_SUBCOLLECTION = 'private';
const ALTSTREAM_DOC_ID = 'altstream';

// A found token is trusted for a few minutes; a missing one is asked again sooner,
// so a streamer who just connected the bot does not wait long.
export const CREDENTIAL_TTL_MS = 5 * 60 * 1000;
export const MISSING_CREDENTIAL_TTL_MS = 60 * 1000;

// channelName ('as:<login>') -> { credential: {botToken, botName}|null, loadedAt }
const cache = new Map();
// channelName -> Promise, so a burst of sends loads the document once
const pending = new Map();
// Channels already warned about, so a channel with no token logs once, not per message.
const warnedMissing = new Set();

function _channelKey(channelName) {
    return String(channelName || '').trim().toLowerCase().replace(/^#/, '');
}

/**
 * The stored bot credential for an AltStream channel.
 * @param {string} channelName - 'as:<login>', with or without '#'.
 * @returns {Promise<{botToken: string, botName: string|null}|null>} Null when the
 *   channel has no token, is not an AltStream channel, or Firestore fails.
 */
export async function getBotCredential(channelName) {
    const key = _channelKey(channelName);
    if (!key || platformOf(key) !== PLATFORM_ALTSTREAM) return null;

    const cached = cache.get(key);
    const now = Date.now();
    if (cached) {
        const ttl = cached.credential ? CREDENTIAL_TTL_MS : MISSING_CREDENTIAL_TTL_MS;
        if (now - cached.loadedAt < ttl) return cached.credential;
    }
    if (pending.has(key)) return pending.get(key);

    const load = (async () => {
        let credential = null;
        try {
            const docKey = channelDocKey(key);
            const snap = await getFirestore()
                .collection(USERS_COLLECTION).doc(docKey)
                .collection(PRIVATE_SUBCOLLECTION).doc(ALTSTREAM_DOC_ID)
                .get();
            const data = snap.exists ? snap.data() : null;
            if (data && typeof data.botToken === 'string' && data.botToken.trim()) {
                credential = {
                    botToken: data.botToken.trim(),
                    botName: typeof data.botName === 'string' && data.botName.trim() ? data.botName.trim() : null,
                };
            }
        } catch (err) {
            // The error never carries the token: the token is in the document, not the query.
            logger.warn({ err, channel: key }, '[AltStream] Could not load the bot credential');
            // Keep a credential that was good a moment ago rather than going silent on a blip.
            if (cached?.credential) return cached.credential;
        }

        if (credential) {
            warnedMissing.delete(key);
        } else if (!warnedMissing.has(key)) {
            warnedMissing.add(key);
            logger.warn({ channel: key }, '[AltStream] Channel has no bot token; the bot cannot post there until the streamer connects one in the dashboard');
        }
        cache.set(key, { credential, loadedAt: Date.now() });
        return credential;
    })();

    pending.set(key, load);
    try {
        return await load;
    } finally {
        pending.delete(key);
    }
}

/**
 * The bot's AltStream name for a channel, from the cached credential only.
 * Synchronous so botIdentity can answer without I/O; getBotCredential fills the cache.
 * @param {string} channelName
 * @returns {string} Lowercase bot name, or '' when not loaded or not stored.
 */
export function getCachedBotName(channelName) {
    const entry = cache.get(_channelKey(channelName));
    return entry?.credential?.botName ? entry.credential.botName.toLowerCase() : '';
}

/**
 * Forgets the cached credential, for when the token was refused or the channel changed.
 * @param {string} channelName
 */
export function invalidateBotCredential(channelName) {
    cache.delete(_channelKey(channelName));
}

/**
 * Some channel's bot token, for API calls that are not about one channel (user lookups),
 * with the channel that owns it, so a refused token is forgotten for the right channel.
 * @returns {Promise<{channelName: string, botToken: string}|null>}
 */
export async function getAnyBotCredential() {
    for (const { channelName } of getActiveChannels({ platform: PLATFORM_ALTSTREAM })) {
        const credential = await getBotCredential(channelName);
        if (credential) return { channelName, botToken: credential.botToken };
    }
    return null;
}

/**
 * Some channel's bot token. See getAnyBotCredential.
 * @returns {Promise<string|null>}
 */
export async function getAnyBotToken() {
    return (await getAnyBotCredential())?.botToken ?? null;
}

/** Test seam. */
export function _resetCredentials() {
    cache.clear();
    pending.clear();
    warnedMissing.clear();
}
