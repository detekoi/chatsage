// src/components/altstream/proxySubscriptions.js
// Keeps the AltStream event proxy subscribed to every active AltStream channel.
//
//   PUT    {proxyUrl}/altstream/subscriptions/sage/{login}   body {"botToken": "<token>"}
//   DELETE {proxyUrl}/altstream/subscriptions/sage/{login}
//
// Both carry X-Wildcat-Admin-Secret. The dashboard makes the same calls when a
// streamer connects or switches off the bot; the bot repeats them at startup and
// on channel changes so a missed call heals itself. Both calls are idempotent, so
// two instances doing the same work is harmless. Best effort: a failure is logged
// and never stops the bot.
//
// The bot token goes in the body only and is never logged; neither is the admin secret.

import axios from 'axios';
import config from '../../config/index.js';
import logger from '../../lib/logger.js';
import { getActiveChannels } from '../../lib/allowList.js';
import { PLATFORM_ALTSTREAM, platformOf, stripPlatform } from '../../lib/platform.js';
import { getBotCredential, invalidateBotCredential } from './credentials.js';

export const PROXY_TIMEOUT_MS = 10 * 1000;
// One instance reconciles at startup; the others skip while this claim lasts.
const RECONCILE_CLAIM_KEY = 'altstream-proxy-reconcile';
const RECONCILE_CLAIM_MS = 5 * 60 * 1000;

let warnedUnconfigured = false;

function _proxyConfig() {
    const url = config.altstream?.proxyUrl;
    const secret = config.altstream?.proxyAdminSecret;
    if (!url || !secret) {
        if (!warnedUnconfigured) {
            warnedUnconfigured = true;
            logger.warn('[AltStream] ALTSTREAM_PROXY_URL or ALTSTREAM_PROXY_ADMIN_SECRET is not set; skipping proxy subscription calls');
        }
        return null;
    }
    return { url: url.replace(/\/+$/, ''), secret };
}

async function _call(method, login, body) {
    const proxy = _proxyConfig();
    if (!proxy) return { ok: true, skipped: true };
    try {
        const response = await axios.request({
            method,
            url: `${proxy.url}/altstream/subscriptions/sage/${encodeURIComponent(login)}`,
            headers: { 'X-Wildcat-Admin-Secret': proxy.secret, 'Content-Type': 'application/json' },
            ...(body ? { data: body } : {}),
            timeout: PROXY_TIMEOUT_MS,
            validateStatus: () => true,
        });
        // Removing a subscription that is already gone is fine.
        if ((response.status >= 200 && response.status < 300) || (method === 'DELETE' && response.status === 404)) {
            return { ok: true };
        }
        logger.warn({ method, login, status: response.status }, '[AltStream] Proxy refused the subscription call');
        return { ok: false, status: response.status };
    } catch (err) {
        // Never log the error object: it carries the request body and headers.
        logger.warn({ method, login, code: err?.code || null }, '[AltStream] Proxy subscription call failed');
        return { ok: false, error: 'unreachable' };
    }
}

/**
 * Subscribes the proxy to a channel with the channel's bot token.
 * @param {string} channelName - 'as:<login>'.
 * @returns {Promise<{ok: boolean, skipped?: boolean, reason?: string}>}
 */
export async function registerAltstreamChannel(channelName) {
    if (platformOf(channelName) !== PLATFORM_ALTSTREAM) return { ok: false, reason: 'not-altstream' };
    if (!_proxyConfig()) return { ok: true, skipped: true };
    // A channel switched on may have connected its token a moment ago.
    invalidateBotCredential(channelName);
    const credential = await getBotCredential(channelName);
    if (!credential) return { ok: false, reason: 'no-token' };
    return _call('PUT', stripPlatform(channelName), { botToken: credential.botToken });
}

/**
 * Removes the proxy's subscription to a channel.
 * @param {string} channelName - 'as:<login>'.
 * @returns {Promise<{ok: boolean, skipped?: boolean, reason?: string}>}
 */
export async function unregisterAltstreamChannel(channelName) {
    if (platformOf(channelName) !== PLATFORM_ALTSTREAM) return { ok: false, reason: 'not-altstream' };
    return _call('DELETE', stripPlatform(channelName));
}

/**
 * Subscribes the proxy to every active AltStream channel. Run once at startup; one
 * instance does it while the claim lasts, and a Firestore failure lets this one go ahead.
 * @param {object} [options]
 * @param {boolean} [options.force=false] - Skip the claim.
 * @returns {Promise<{registered: number, failed: number, skipped: boolean}>}
 */
export async function reconcileAltstreamSubscriptions({ force = false } = {}) {
    const channels = getActiveChannels({ platform: PLATFORM_ALTSTREAM });
    if (channels.length === 0 || !_proxyConfig()) return { registered: 0, failed: 0, skipped: true };

    if (!force) {
        const { isDuplicateEvent } = await import('../../lib/distributedCache.js');
        if (await isDuplicateEvent(RECONCILE_CLAIM_KEY, null, RECONCILE_CLAIM_MS, true)) {
            logger.info('[AltStream] Another instance reconciled proxy subscriptions recently; skipping');
            return { registered: 0, failed: 0, skipped: true };
        }
    }

    let registered = 0;
    let failed = 0;
    for (const { channelName } of channels) {
        const result = await registerAltstreamChannel(channelName);
        if (result.ok) registered++;
        else failed++;
    }
    logger.info({ registered, failed, total: channels.length }, '[AltStream] Proxy subscriptions reconciled');
    return { registered, failed, skipped: false };
}

/**
 * Follows a managedChannels change: subscribe when the channel is active, remove otherwise.
 * @param {string} channelName - 'as:<login>'.
 * @param {boolean} shouldBeSubscribed
 */
export async function syncAltstreamChannel(channelName, shouldBeSubscribed) {
    const result = shouldBeSubscribed
        ? await registerAltstreamChannel(channelName)
        : await unregisterAltstreamChannel(channelName);
    if (!result.ok && !result.skipped) {
        logger.warn({ channelName, shouldBeSubscribed, reason: result.reason ?? null, status: result.status ?? null },
            '[AltStream] Could not update the proxy subscription');
    }
    return result;
}

/** Test seam. */
export function _resetProxySubscriptions() {
    warnedUnconfigured = false;
}
