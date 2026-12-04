// src/components/twitch/broadcasterTokenHelper.js
// Retrieves valid broadcaster user access tokens for API calls requiring user-level scopes.
// Reads refresh tokens from Firestore and exchanges them via Twitch OAuth.

import axios from 'axios';
import { getFirestore, FieldValue } from '../../lib/firestore.js';
import logger from '../../lib/logger.js';
import config from '../../config/index.js';
import { getChannelInfo } from './channelManager.js';
import { isTwitch } from '../../lib/platform.js';

const TWITCH_TOKEN_URL = 'https://id.twitch.tv/oauth2/token';
const USERS_COLLECTION = 'users';
const PRIVATE_SUBCOLLECTION = 'private';
const OAUTH_DOC_ID = 'oauth';

// In-memory token cache: { [channelName]: { accessToken, expiresAt } }
const tokenCache = new Map();
const TOKEN_EXPIRY_BUFFER_MS = 60 * 1000; // Treat tokens as expired 60s early

// Tracks channels that have already emitted a warn-level "no token" log this
// instance lifetime.  Subsequent hits for the same channel log at debug to
// avoid filling logs every poll cycle with identical warnings.
const warnedNoToken = new Set();

/** @returns {import('@google-cloud/firestore').Firestore} */
function _getDb() {
    return getFirestore();
}

/**
 * Returns a valid broadcaster user access token for the given channel.
 * Handles caching, refresh, and token rotation.
 *
 * @param {string} channelName - Channel name (without '#').
 * @returns {Promise<{accessToken: string, twitchUserId: string}|null>}
 *   The access token and user ID, or null if unavailable.
 */
export async function getBroadcasterAccessToken(channelName) {
    const lowerChannel = channelName.toLowerCase();

    // Twitch OAuth tokens exist only for Twitch channels.
    if (!isTwitch(lowerChannel)) return null;

    // Check cache first
    const cached = tokenCache.get(lowerChannel);
    if (cached && cached.expiresAt > Date.now()) {
        return { accessToken: cached.accessToken, twitchUserId: cached.twitchUserId };
    }

    // Get the broadcaster's Twitch user ID from channelManager
    let channelInfo;
    try {
        channelInfo = await getChannelInfo(lowerChannel);
    } catch (error) {
        logger.error({ err: error, channel: lowerChannel },
            '[BroadcasterTokenHelper] Failed to get channel info');
        return null;
    }

    if (!channelInfo?.twitchUserId) {
        const logFn = warnedNoToken.has(lowerChannel) ? logger.debug : logger.warn;
        logFn.call(logger, { channel: lowerChannel },
            '[BroadcasterTokenHelper] No twitchUserId found for channel');
        warnedNoToken.add(lowerChannel);
        return null;
    }

    const twitchUserId = channelInfo.twitchUserId;

    // Read refresh token from Firestore
    const firestore = _getDb();
    let refreshToken;
    try {
        const oauthDocRef = firestore
            .collection(USERS_COLLECTION)
            .doc(twitchUserId)
            .collection(PRIVATE_SUBCOLLECTION)
            .doc(OAUTH_DOC_ID);
        const doc = await oauthDocRef.get();
        refreshToken = doc.data()?.twitchRefreshToken;
    } catch (error) {
        logger.error({ err: error, channel: lowerChannel, twitchUserId },
            '[BroadcasterTokenHelper] Failed to read refresh token from Firestore');
        return null;
    }

    if (!refreshToken) {
        const logFn = warnedNoToken.has(lowerChannel) ? logger.debug : logger.warn;
        logFn.call(logger, { channel: lowerChannel, twitchUserId },
            '[BroadcasterTokenHelper] No refresh token found. Broadcaster needs to re-authenticate.');
        warnedNoToken.add(lowerChannel);
        return null;
    }

    // Exchange refresh token for a new access token
    try {
        const body = new URLSearchParams({
            client_id: config.twitch.clientId,
            client_secret: config.twitch.clientSecret,
            grant_type: 'refresh_token',
            refresh_token: refreshToken,
        });

        const response = await axios.post(TWITCH_TOKEN_URL, body.toString(), {
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            timeout: 15000,
        });

        const newAccessToken = response.data.access_token;
        const newRefreshToken = response.data.refresh_token;
        const expiresIn = response.data.expires_in || 3600;

        if (!newAccessToken) {
            logger.error({ channel: lowerChannel },
                '[BroadcasterTokenHelper] Token refresh returned no access token');
            return null;
        }

        // Handle refresh token rotation
        if (newRefreshToken && newRefreshToken !== refreshToken) {
            logger.info({ channel: lowerChannel },
                '[BroadcasterTokenHelper] Refresh token rotated by Twitch, updating Firestore');
            try {
                const oauthDocRef = firestore
                    .collection(USERS_COLLECTION)
                    .doc(twitchUserId)
                    .collection(PRIVATE_SUBCOLLECTION)
                    .doc(OAUTH_DOC_ID);
                await oauthDocRef.set({
                    twitchRefreshToken: newRefreshToken,
                    updatedAt: FieldValue.serverTimestamp(),
                    updateReason: 'bot-token-rotation',
                }, { merge: true });
            } catch (storeError) {
                logger.error({ err: storeError, channel: lowerChannel },
                    '[BroadcasterTokenHelper] CRITICAL: Failed to save rotated refresh token. ' +
                    'Evicting cache to force re-read on next call.');
                // Don't cache the new access token — force a fresh refresh on next call
                // so the failure surfaces immediately rather than after TTL expiry.
                // The old refresh token may still be valid during Twitch's grace period.
                tokenCache.delete(lowerChannel);
                // Still return the valid access token for THIS request
                return { accessToken: newAccessToken, twitchUserId };
            }
        }

        // Cache the new access token
        tokenCache.set(lowerChannel, {
            accessToken: newAccessToken,
            twitchUserId,
            expiresAt: Date.now() + (expiresIn * 1000) - TOKEN_EXPIRY_BUFFER_MS,
        });

        // Clear suppression so a future token loss re-emits a warn
        warnedNoToken.delete(lowerChannel);

        logger.debug({ channel: lowerChannel, expiresIn },
            '[BroadcasterTokenHelper] Successfully obtained broadcaster access token');

        return { accessToken: newAccessToken, twitchUserId };
    } catch (error) {
        const status = error.response?.status;
        const responseData = error.response?.data;
        logger.error({
            err: { message: error.message, status, responseData },
            channel: lowerChannel,
        }, '[BroadcasterTokenHelper] Failed to refresh broadcaster token');

        // If 401/400, the refresh token is likely invalid - broadcaster needs to re-auth
        if (status === 400 || status === 401) {
            logger.warn({ channel: lowerChannel },
                '[BroadcasterTokenHelper] Refresh token appears invalid. Broadcaster must re-authenticate.');
        }

        return null;
    }
}

/**
 * Clears the cached token for a channel.
 * @param {string} channelName - Channel name.
 */
export function clearCachedBroadcasterToken(channelName) {
    tokenCache.delete(channelName.toLowerCase());
}

/**
 * Clears all cached broadcaster tokens.
 * Used by test isolation and full state resets.
 */
export function clearAllCachedBroadcasterTokens() {
    tokenCache.clear();
    warnedNoToken.clear();
}
