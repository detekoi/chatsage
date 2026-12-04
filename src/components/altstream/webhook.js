// src/components/altstream/webhook.js
// POST /altstream/event: AltStream chat and channel events, pushed by the event
// proxy. The proxy holds each channel's AltStream connection and signs every
// delivery:
//
//   body    {"id":"as:<channel>:<type>:<eventId>","platform":"altstream","type":"<type>",
//            "channel":{"login":"<channel>"},"event":<raw AltStream event>,"sentAt":"<RFC3339>"}
//   headers X-Wildcat-Event-Id, X-Wildcat-Timestamp (RFC3339, new per attempt),
//           X-Wildcat-Signature: sha256=<hex HMAC-SHA256(secret, id + timestamp + rawBody)>
//
// The proxy retries on a network error, a timeout (10 s), 429 and 5xx, and never
// on another 4xx. So a valid delivery gets 200 at once and is processed after,
// as the EventSub handler does, and the same id can arrive twice.
//
// Routing follows EventSub: a channel another instance owns gets the event
// through its inbox (channelInbox.js). The raw body already names the platform,
// which is how the owner's inbox handler (eventsub.handleForwardedNotification)
// sends it back here.

import crypto from 'crypto';
import config from '../../config/index.js';
import logger from '../../lib/logger.js';
import { getBroadcasterIdForChannel, isChannelActive } from '../../lib/allowList.js';
import { PLATFORM_ALTSTREAM, isValidLogin, withPlatform } from '../../lib/platform.js';
import { noteUser } from '../../lib/userIdentity.js';
import { pronounService } from '../../lib/pronounService.js';
import { getBotCredential } from './credentials.js';
import { altstreamEventToTags, eventText, isFirstMessage } from './eventToTags.js';

export const MAX_EVENT_AGE_MS = 10 * 60 * 1000;
const CHAT_TYPES = new Set(['message', 'reply']);
const STREAM_TYPES = new Set(['stream.online', 'stream.update', 'stream.offline']);
// Known types the bot has nothing to do for.
const IGNORED_TYPES = new Set(['delete', 'clear', 'shoutout', 'unknown']);
const HANDLED_TYPES = new Set([...CHAT_TYPES, ...STREAM_TYPES, 'tip', 'subscription', 'shop', 'redemption', 'raid_received']);

// In-memory dedup for chat, as for EventSub chat: a Firestore round trip per message
// is too slow, and a duplicate chat reply is a nuisance, not harm.
const processedChatIds = new Map(); // id -> receivedAt
// Types whose shape was not as expected, logged once each.
const loggedShapes = new Set();

function _pruneChatIds(now) {
    for (const [id, ts] of processedChatIds) {
        if (now - ts > MAX_EVENT_AGE_MS) processedChatIds.delete(id);
    }
}

/**
 * True when this chat event ID was seen in the last ten minutes; records it otherwise.
 * @param {string} id
 * @returns {boolean}
 */
function _seenChat(id) {
    if (processedChatIds.has(id)) return true;
    const now = Date.now();
    processedChatIds.set(id, now);
    if (processedChatIds.size > 1000) _pruneChatIds(now);
    return false;
}

function _logShapeOnce(type, detail) {
    if (loggedShapes.has(type)) return;
    loggedShapes.add(type);
    logger.debug({ type, detail }, '[AltStream] Event shape not recognized; using what is there');
}

function _header(req, name) {
    const value = req.headers?.[name];
    return Array.isArray(value) ? value[0] : value;
}

/**
 * Checks the proxy's signature and timestamp.
 * @param {object} req
 * @param {Buffer} rawBody
 * @param {string} secret
 * @returns {{ok: true}|{ok: false, status: number, reason: string}}
 */
export function verifyAltstreamRequest(req, rawBody, secret) {
    const id = _header(req, 'x-wildcat-event-id');
    const timestamp = _header(req, 'x-wildcat-timestamp');
    const signature = _header(req, 'x-wildcat-signature');
    if (!id || !timestamp || !signature) return { ok: false, status: 400, reason: 'missing headers' };

    const expected = 'sha256=' + crypto.createHmac('sha256', secret)
        .update(Buffer.concat([Buffer.from(String(id), 'utf8'), Buffer.from(String(timestamp), 'utf8'), rawBody]))
        .digest('hex');
    // Compare fixed-length digests so a wrong-length signature cannot throw or leak timing.
    const a = crypto.createHash('sha256').update(String(signature), 'utf8').digest();
    const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
    if (!crypto.timingSafeEqual(a, b)) return { ok: false, status: 403, reason: 'bad signature' };

    const sentMs = Date.parse(timestamp);
    if (!Number.isFinite(sentMs)) return { ok: false, status: 400, reason: 'bad timestamp' };
    if (Math.abs(Date.now() - sentMs) > MAX_EVENT_AGE_MS) return { ok: false, status: 403, reason: 'stale timestamp' };
    return { ok: true };
}

/**
 * The in-memory channel name for an envelope, or null when it names none.
 * @param {object} envelope
 * @returns {string|null} 'as:<login>'
 */
function _channelOf(envelope) {
    const login = typeof envelope?.channel?.login === 'string' ? envelope.channel.login.trim().toLowerCase() : '';
    return isValidLogin(PLATFORM_ALTSTREAM, login) ? withPlatform(PLATFORM_ALTSTREAM, login) : null;
}

/**
 * HTTP handler for POST /altstream/event.
 * @param {import('http').IncomingMessage} req
 * @param {import('http').ServerResponse} res
 * @param {Buffer} rawBody - The body exactly as received; the signature covers these bytes.
 */
export async function altstreamEventHandler(req, res, rawBody) {
    const secret = config.altstream?.webhookSecret;
    if (!secret) {
        res.writeHead(503, { 'Content-Type': 'text/plain' });
        res.end('AltStream is not configured');
        return;
    }

    const check = verifyAltstreamRequest(req, rawBody, secret);
    if (!check.ok) {
        logger.warn({ reason: check.reason }, '[AltStream] Rejected webhook delivery');
        res.writeHead(check.status, { 'Content-Type': 'text/plain' });
        res.end(check.status === 400 ? 'Bad Request' : 'Forbidden');
        return;
    }

    let envelope;
    try {
        envelope = JSON.parse(rawBody.toString('utf8'));
    } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('Bad Request');
        return;
    }

    // Answer first: processing can take an LLM call, and the proxy times out at 10 s.
    res.writeHead(200).end();

    const id = String(_header(req, 'x-wildcat-event-id'));
    try {
        await _receive(envelope, id, rawBody);
    } catch (err) {
        logger.error({ err, id, type: envelope?.type }, '[AltStream] Error handling webhook event');
    }
}

async function _receive(envelope, id, rawBody) {
    const type = typeof envelope?.type === 'string' ? envelope.type : '';
    if (envelope?.platform !== PLATFORM_ALTSTREAM || !HANDLED_TYPES.has(type)) {
        if (!IGNORED_TYPES.has(type)) logger.debug({ id, type }, '[AltStream] Ignoring event type');
        return;
    }

    const channelName = _channelOf(envelope);
    if (!channelName) {
        _logShapeOnce('envelope', 'no channel.login');
        return;
    }

    const isChat = CHAT_TYPES.has(type);
    if (isChat) {
        if (_seenChat(id)) {
            logger.debug({ id }, '[AltStream] Dropping duplicate chat event');
            return;
        }
    } else {
        const { isDuplicateEvent } = await import('../../lib/distributedCache.js');
        if (await isDuplicateEvent(id, null)) {
            logger.debug({ id, type }, '[AltStream] Dropping duplicate event');
            return;
        }
    }

    const { waitForInit, forwardIfNotOwner } = await import('../twitch/eventsub.js');
    if (!(await waitForInit())) {
        logger.error({ id, type }, '[AltStream] Timed out waiting for initialization; dropping event');
        return;
    }

    if (!isChannelActive(channelName)) {
        logger.debug({ channelName, type }, '[AltStream] Event for a channel that is not active; dropping');
        return;
    }

    const broadcasterId = getBroadcasterIdForChannel(channelName);
    if (broadcasterId && await forwardIfNotOwner({ broadcasterId, channelName }, id, rawBody, isChat)) {
        return;
    }

    await processAltstreamEvent(envelope);
}

/**
 * Inbox handler for an AltStream event another instance forwarded here
 * (called from eventsub.handleForwardedNotification).
 * @param {object} envelope - The parsed webhook body.
 * @param {string} messageId - The event id.
 */
export async function handleForwardedAltstreamEvent(envelope, messageId) {
    if (CHAT_TYPES.has(envelope?.type) && _seenChat(String(messageId))) {
        logger.debug({ messageId }, '[AltStream] Dropping duplicate forwarded chat event');
        return;
    }
    await processAltstreamEvent(envelope);
}

/**
 * Acts on a verified, de-duplicated AltStream event.
 * @param {object} envelope - The parsed webhook body.
 */
export async function processAltstreamEvent(envelope) {
    const type = envelope?.type;
    const channelName = _channelOf(envelope);
    if (!channelName) return;
    if (!isChannelActive(channelName)) {
        logger.debug({ channelName, type }, '[AltStream] Channel not active; ignoring event');
        return;
    }
    const event = envelope.event && typeof envelope.event === 'object' ? envelope.event : {};

    // Loads the bot's name with its token, so botIdentity knows the bot in this channel.
    await getBotCredential(channelName);

    try {
        if (CHAT_TYPES.has(type)) {
            await _handleChat(channelName, event);
        } else if (STREAM_TYPES.has(type)) {
            await _handleStream(channelName, type, event, envelope.sentAt);
        } else if (type === 'redemption') {
            const { handleAltstreamCheckinRedemption } = await import('../../handlers/checkinHandler.js');
            await handleAltstreamCheckinRedemption(channelName, event);
        } else if (type === 'raid_received') {
            await _handleRaid(channelName, event);
        } else if (type === 'tip' || type === 'subscription' || type === 'shop') {
            await _handleSupport(channelName, type, event);
        }
    } catch (err) {
        logger.error({ err, channelName, type }, '[AltStream] Error processing event');
    }
}

async function _handleChat(channelName, event) {
    const tags = altstreamEventToTags(event);
    if (!tags) return; // A bot (the channel's own included), a system notice, or no usable author.
    const text = eventText(event);
    if (!text.trim()) return; // A sticker with no text, for example.

    const qualifiedLogin = withPlatform(PLATFORM_ALTSTREAM, tags.username);
    noteUser(tags['user-id'], tags.username);
    // AltStream sends the author's pronouns with each message; nothing else can.
    pronounService.noteEventPronouns(qualifiedLogin, event.author?.pronouns);

    const { handleChatMessage } = await import('../../handlers/chatMessageHandler.js');
    await handleChatMessage(`#${channelName}`, tags, text);

    if (isFirstMessage(event)) {
        const { notifyFirstChatter } = await import('../autoChat/autoChatManager.js');
        await notifyFirstChatter(channelName, tags['display-name']);
    }
}

function _streamInfo(event) {
    const title = typeof event.title === 'string' ? event.title : null;
    const game = typeof event.game === 'string' && event.game ? event.game : null;
    const viewers = Number.isFinite(event.viewers) ? event.viewers : undefined;
    return { title, game, viewers };
}

async function _handleStream(channelName, type, event, sentAt) {
    const { getContextManager } = await import('../context/contextManager.js');
    const { default: LifecycleManager } = await import('../../services/LifecycleManager.js');
    const contextManager = getContextManager();
    const lifecycle = LifecycleManager.get();
    const autoChat = await import('../autoChat/autoChatManager.js');

    const isLive = type === 'stream.offline' ? false : event.isLive !== false;
    if (!isLive) {
        const wasLive = contextManager.getStreamContextSnapshot(channelName)?.isLive === true;
        await lifecycle.onStreamStatusChange(channelName, false);
        if (type !== 'stream.offline' && !wasLive) {
            // An update for a stream that is offline and was not seen live: nothing changes.
            contextManager.clearStreamContext(channelName);
            return;
        }
        logger.info({ channelName }, '[AltStream] Stream went offline');
        const { captureMemories } = await import('../memory/memoryExtractor.js');
        captureMemories(channelName, contextManager.getAllChannelStates().get(channelName)?.chatHistory);
        contextManager.clearStreamContext(channelName);
        try {
            const { isDuplicateEvent } = await import('../../lib/distributedCache.js');
            if (await isDuplicateEvent(`farewell:${channelName}`, null, 30000, false)) {
                logger.warn({ channelName }, '[AltStream] Skipping duplicate farewell; sent too recently');
            } else {
                await autoChat.notifyStreamOffline(channelName);
            }
        } catch (err) {
            logger.debug({ err }, '[AltStream] Farewell skipped or failed');
        }
        return;
    }

    const { title, game, viewers } = _streamInfo(event);
    const before = contextManager.getStreamContextSnapshot(channelName);
    const wasLive = before?.isLive === true;
    const startedAt = type === 'stream.online' && !wasLive
        ? (typeof sentAt === 'string' && Number.isFinite(Date.parse(sentAt)) ? sentAt : new Date().toISOString())
        : undefined;

    contextManager.updateStreamContext(channelName, {
        isLive: true,
        title,
        game,
        ...(viewers !== undefined ? { viewerCount: viewers } : {}),
        ...(startedAt ? { startedAt } : {}),
    });
    await lifecycle.onStreamStatusChange(channelName, true);

    if (type === 'stream.online' && !wasLive) {
        logger.info({ channelName }, '[AltStream] Stream went live');
        autoChat.notifyStreamOnline(channelName);
    } else if (!wasLive) {
        // Live, but the start was not seen (a cold start mid-stream): no start greeting.
        autoChat.notifyStreamSeenLive(channelName);
    }
}

function _firstString(...values) {
    for (const value of values) {
        if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return null;
}

function _firstNumber(...values) {
    for (const value of values) {
        const n = typeof value === 'string' && value.trim() ? Number(value) : value;
        if (typeof n === 'number' && Number.isFinite(n)) return n;
    }
    return null;
}

async function _handleRaid(channelName, event) {
    const raider = event.raider || event.from || event.user || event.author || event;
    const raiderLogin = _firstString(raider.channelName, raider.username, raider.login);
    const raiderName = _firstString(raider.displayName, raider.name, raiderLogin) || 'a streamer';
    const viewers = _firstNumber(event.viewers, event.viewerCount, event.viewer_count, raider.viewers, raider.viewerCount) || 0;
    if (!raiderLogin) _logShapeOnce('raid_received', 'no raider login');

    const { notifyRaid } = await import('../autoChat/autoChatManager.js');
    // No raider ID: the raid celebration looks raiders up on Helix, which only knows Twitch.
    await notifyRaid(channelName, raiderName, viewers, null);
    if (raiderLogin) {
        const { shoutOutAltstreamRaider } = await import('../commands/handlers/so.js');
        const { withLlmCaller } = await import('../llm/llmRequestLog.js');
        await withLlmCaller('so.raid', () => shoutOutAltstreamRaider(channelName, raiderLogin.toLowerCase(), logger));
    }
}

async function _handleSupport(channelName, type, event) {
    const autoChat = await import('../autoChat/autoChatManager.js');
    if (type === 'subscription') {
        // As on Twitch, the subscriber is not named.
        await autoChat.notifySubscription(channelName);
        return;
    }
    const person = event.supporter || event.user || event.author || event.buyer || {};
    const name = event.anonymous === true || event.isAnonymous === true
        ? null
        : _firstString(person.displayName, event.supporterName, event.supporterDisplayName, event.displayName, event.username, person.username, person.name);

    if (type === 'tip') {
        const amount = _firstNumber(event.amount, event.tip?.amount, event.value);
        const currency = _firstString(event.currency, event.tip?.currency);
        if (amount === null) _logShapeOnce('tip', 'no amount');
        await autoChat.notifyTip(channelName, name, amount, currency);
        return;
    }

    const itemName = _firstString(event.item?.name, event.itemName, event.product?.name, event.productName, event.name);
    if (!itemName) _logShapeOnce('shop', 'no item name');
    await autoChat.notifyShopPurchase(channelName, itemName);
}

/** Test seam. */
export function _resetAltstreamWebhook() {
    processedChatIds.clear();
    loggedShapes.clear();
}
