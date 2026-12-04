// tests/unit/components/altstream/webhook.test.js
import crypto from 'crypto';

jest.mock('../../../../src/lib/logger.js');
jest.mock('../../../../src/config/index.js', () => ({
    __esModule: true,
    default: { altstream: { webhookSecret: 'test-webhook-secret' } },
}));
jest.mock('../../../../src/lib/allowList.js', () => ({
    isChannelActive: jest.fn(),
    getBroadcasterIdForChannel: jest.fn(),
}));
jest.mock('../../../../src/lib/userIdentity.js', () => ({ noteUser: jest.fn() }));
jest.mock('../../../../src/lib/pronounService.js', () => ({ pronounService: { noteEventPronouns: jest.fn() } }));
jest.mock('../../../../src/components/altstream/credentials.js', () => ({ getBotCredential: jest.fn() }));
jest.mock('../../../../src/components/twitch/eventsub.js', () => ({
    waitForInit: jest.fn(),
    forwardIfNotOwner: jest.fn(),
}));
jest.mock('../../../../src/lib/distributedCache.js', () => ({ isDuplicateEvent: jest.fn() }));
jest.mock('../../../../src/handlers/chatMessageHandler.js', () => ({ handleChatMessage: jest.fn() }));
jest.mock('../../../../src/components/autoChat/autoChatManager.js', () => ({
    notifyStreamOnline: jest.fn(),
    notifyStreamOffline: jest.fn(),
    notifyStreamSeenLive: jest.fn(),
    notifySubscription: jest.fn(),
    notifyRaid: jest.fn(),
    notifyTip: jest.fn(),
    notifyShopPurchase: jest.fn(),
    notifyFirstChatter: jest.fn(),
}));
jest.mock('../../../../src/components/context/contextManager.js', () => ({ getContextManager: jest.fn() }));
jest.mock('../../../../src/services/LifecycleManager.js', () => ({ __esModule: true, default: { get: jest.fn() } }));
jest.mock('../../../../src/components/memory/memoryExtractor.js', () => ({ captureMemories: jest.fn() }));
jest.mock('../../../../src/handlers/checkinHandler.js', () => ({ handleAltstreamCheckinRedemption: jest.fn() }));
jest.mock('../../../../src/components/commands/handlers/so.js', () => ({ shoutOutAltstreamRaider: jest.fn() }));
jest.mock('../../../../src/components/llm/llmRequestLog.js', () => ({ withLlmCaller: jest.fn((_name, fn) => fn()) }));

import events from '../../../fixtures/altstream/events.json';
import { getBroadcasterIdForChannel, isChannelActive } from '../../../../src/lib/allowList.js';
import { noteUser } from '../../../../src/lib/userIdentity.js';
import { pronounService } from '../../../../src/lib/pronounService.js';
import { getBotCredential } from '../../../../src/components/altstream/credentials.js';
import { forwardIfNotOwner, waitForInit } from '../../../../src/components/twitch/eventsub.js';
import { isDuplicateEvent } from '../../../../src/lib/distributedCache.js';
import { handleChatMessage } from '../../../../src/handlers/chatMessageHandler.js';
import * as autoChat from '../../../../src/components/autoChat/autoChatManager.js';
import { getContextManager } from '../../../../src/components/context/contextManager.js';
import LifecycleManager from '../../../../src/services/LifecycleManager.js';
import { captureMemories } from '../../../../src/components/memory/memoryExtractor.js';
import { handleAltstreamCheckinRedemption } from '../../../../src/handlers/checkinHandler.js';
import { shoutOutAltstreamRaider } from '../../../../src/components/commands/handlers/so.js';
import config from '../../../../src/config/index.js';
import {
    _resetAltstreamWebhook,
    altstreamEventHandler,
    handleForwardedAltstreamEvent,
    verifyAltstreamRequest,
} from '../../../../src/components/altstream/webhook.js';

const SECRET = 'test-webhook-secret';
const CHANNEL = 'as:parfaitfair';
const BROADCASTER_ID = 'as:0a9b8c7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d';

let eventCounter = 0;

function envelope(type, event, { login = 'parfaitfair', id } = {}) {
    eventCounter += 1;
    return {
        id: id || `as:${login}:${type}:${eventCounter}`,
        platform: 'altstream',
        type,
        channel: { login },
        event,
        sentAt: '2026-12-03T20:00:00Z',
    };
}

function signedRequest(body, { timestamp = new Date().toISOString(), secret = SECRET, id = body.id, tamper } = {}) {
    const rawBody = Buffer.from(JSON.stringify(body), 'utf8');
    const signature = 'sha256=' + crypto.createHmac('sha256', secret).update(`${id}${timestamp}`).update(rawBody).digest('hex');
    const req = {
        headers: {
            'x-wildcat-event-id': id,
            'x-wildcat-timestamp': timestamp,
            'x-wildcat-signature': signature,
        },
    };
    return { req, rawBody: tamper ? Buffer.from(tamper, 'utf8') : rawBody };
}

function mockRes() {
    const res = { headersSent: false };
    res.writeHead = jest.fn(() => { res.headersSent = true; return res; });
    res.end = jest.fn(() => res);
    return res;
}

async function deliver(body, options) {
    const { req, rawBody } = signedRequest(body, options);
    const res = mockRes();
    await altstreamEventHandler(req, res, rawBody);
    return res;
}

let streamState;
let contextManager;
let lifecycle;

beforeEach(() => {
    _resetAltstreamWebhook();
    config.altstream.webhookSecret = SECRET;
    isChannelActive.mockImplementation(name => name === CHANNEL);
    getBroadcasterIdForChannel.mockImplementation(name => (name === CHANNEL ? BROADCASTER_ID : null));
    getBotCredential.mockResolvedValue({ botToken: 't', botName: 'wildcatsage' });
    waitForInit.mockResolvedValue(true);
    forwardIfNotOwner.mockResolvedValue(false);
    isDuplicateEvent.mockResolvedValue(false);

    streamState = new Map();
    contextManager = {
        getStreamContextSnapshot: jest.fn(name => (streamState.has(name) ? { ...streamState.get(name) } : null)),
        updateStreamContext: jest.fn((name, info) => {
            const prev = streamState.get(name) || {};
            streamState.set(name, { ...prev, ...info, startedAt: info.startedAt ?? prev.startedAt ?? null });
        }),
        clearStreamContext: jest.fn((name) => {
            const prev = streamState.get(name) || {};
            streamState.set(name, { ...prev, isLive: typeof prev.isLive === 'boolean' ? false : prev.isLive, startedAt: null });
        }),
        getAllChannelStates: jest.fn(() => new Map([[CHANNEL, { chatHistory: [{ username: 'viewerone' }] }]])),
    };
    getContextManager.mockReturnValue(contextManager);
    lifecycle = { onStreamStatusChange: jest.fn() };
    LifecycleManager.get.mockReturnValue(lifecycle);
});

describe('verification', () => {
    it('accepts a correctly signed, fresh delivery and answers 200 before processing', async () => {
        const order = [];
        handleChatMessage.mockImplementation(async () => { order.push('processed'); });
        const { req, rawBody } = signedRequest(envelope('message', events.message));
        const res = mockRes();
        res.writeHead.mockImplementation((status) => { order.push(`answered ${status}`); res.headersSent = true; return res; });

        await altstreamEventHandler(req, res, rawBody);

        expect(order).toEqual(['answered 200', 'processed']);
    });

    it('rejects a wrong signature with 403 and does nothing', async () => {
        const res = await deliver(envelope('message', events.message), { secret: 'not-the-secret' });
        expect(res.writeHead).toHaveBeenCalledWith(403, expect.any(Object));
        expect(handleChatMessage).not.toHaveBeenCalled();
    });

    it('rejects a body changed after signing', async () => {
        const body = envelope('message', events.message);
        const res = await deliver(body, { tamper: JSON.stringify({ ...body, type: 'redemption' }) });
        expect(res.writeHead).toHaveBeenCalledWith(403, expect.any(Object));
    });

    it('rejects a timestamp older than ten minutes', async () => {
        const old = new Date(Date.now() - 11 * 60 * 1000).toISOString();
        const res = await deliver(envelope('message', events.message), { timestamp: old });
        expect(res.writeHead).toHaveBeenCalledWith(403, expect.any(Object));
        expect(handleChatMessage).not.toHaveBeenCalled();
    });

    it('rejects a delivery with missing headers with 400', () => {
        expect(verifyAltstreamRequest({ headers: {} }, Buffer.from('{}'), SECRET)).toMatchObject({ ok: false, status: 400 });
    });

    it('answers 503 when the webhook secret is not configured', async () => {
        config.altstream.webhookSecret = null;
        const res = await deliver(envelope('message', events.message));
        expect(res.writeHead).toHaveBeenCalledWith(503, expect.any(Object));
        expect(handleChatMessage).not.toHaveBeenCalled();
    });
});

describe('routing', () => {
    it('handles chat for an active channel as #as:<login> with converted tags', async () => {
        await deliver(envelope('message', events.message));

        expect(handleChatMessage).toHaveBeenCalledTimes(1);
        const [channel, tags, text] = handleChatMessage.mock.calls[0];
        expect(channel).toBe('#as:parfaitfair');
        expect(tags).toMatchObject({ username: 'viewerone', 'user-id': 'as:6f1c2a9e-3b4d-4c5e-8f70-1a2b3c4d5e6f' });
        expect(text).toBe('hello chat');
        expect(noteUser).toHaveBeenCalledWith('as:6f1c2a9e-3b4d-4c5e-8f70-1a2b3c4d5e6f', 'viewerone');
        expect(pronounService.noteEventPronouns).toHaveBeenCalledWith('as:viewerone', 'they/them');
        expect(getBotCredential).toHaveBeenCalledWith(CHANNEL);
    });

    it('drops the same chat event delivered twice', async () => {
        const body = envelope('message', events.message);
        await deliver(body);
        await deliver(body);
        expect(handleChatMessage).toHaveBeenCalledTimes(1);
    });

    it('dedupes other events through Firestore', async () => {
        isDuplicateEvent.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        const body = envelope('tip', events.tip);
        await deliver(body);
        await deliver(body);
        expect(isDuplicateEvent).toHaveBeenCalledWith(body.id, null);
        expect(autoChat.notifyTip).toHaveBeenCalledTimes(1);
    });

    it('answers 200 and drops events for a channel that is not active', async () => {
        const res = await deliver(envelope('message', events.message, { login: 'strangerchannel' }));
        expect(res.writeHead).toHaveBeenCalledWith(200);
        expect(handleChatMessage).not.toHaveBeenCalled();
        expect(forwardIfNotOwner).not.toHaveBeenCalled();
    });

    it('forwards to the owning instance instead of processing here', async () => {
        forwardIfNotOwner.mockResolvedValue(true);
        const body = envelope('message', events.message);
        const { req, rawBody } = signedRequest(body);
        await altstreamEventHandler(req, mockRes(), rawBody);

        expect(forwardIfNotOwner).toHaveBeenCalledWith({ broadcasterId: BROADCASTER_ID, channelName: CHANNEL }, body.id, rawBody, true);
        expect(handleChatMessage).not.toHaveBeenCalled();
    });

    it('processes a forwarded event on the owner, once', async () => {
        const body = envelope('message', events.message);
        await handleForwardedAltstreamEvent(body, body.id);
        await handleForwardedAltstreamEvent(body, body.id);
        expect(handleChatMessage).toHaveBeenCalledTimes(1);
    });

    it('ignores unknown and no-op types quietly', async () => {
        for (const type of ['shoutout', 'unknown', 'delete', 'clear', 'something_new']) {
            const res = await deliver(envelope(type, { targetId: '1' }));
            expect(res.writeHead).toHaveBeenCalledWith(200);
        }
        expect(handleChatMessage).not.toHaveBeenCalled();
        expect(isDuplicateEvent).not.toHaveBeenCalled();
    });

    it('skips the bot\'s own messages', async () => {
        await deliver(envelope('message', events.botMessage));
        expect(handleChatMessage).not.toHaveBeenCalled();
    });

    it('waits for startup before acting', async () => {
        waitForInit.mockResolvedValue(false);
        await deliver(envelope('message', events.message));
        expect(handleChatMessage).not.toHaveBeenCalled();
    });

    it('welcomes a first message only when the event carries the flag', async () => {
        await deliver(envelope('message', events.message));
        expect(autoChat.notifyFirstChatter).not.toHaveBeenCalled();
        await deliver(envelope('message', { ...events.message, isFirstMessage: true }));
        expect(autoChat.notifyFirstChatter).toHaveBeenCalledWith(CHANNEL, 'ViewerOne');
    });
});

describe('stream events', () => {
    it('stream.online fills the context, tells the lifecycle and resets the greeting', async () => {
        await deliver(envelope('stream.online', events.streamOnline));

        expect(contextManager.updateStreamContext).toHaveBeenCalledWith(CHANNEL, {
            isLive: true,
            title: 'Cozy games',
            game: 'Stardew Valley',
            viewerCount: 12,
            startedAt: '2026-12-03T20:00:00Z',
        });
        expect(lifecycle.onStreamStatusChange).toHaveBeenCalledWith(CHANNEL, true);
        expect(autoChat.notifyStreamOnline).toHaveBeenCalledWith(CHANNEL);
    });

    it('stream.update keeps the start time and does not greet again', async () => {
        await deliver(envelope('stream.online', events.streamOnline));
        await deliver(envelope('stream.update', events.streamUpdate));

        expect(contextManager.updateStreamContext).toHaveBeenLastCalledWith(CHANNEL, {
            isLive: true, title: 'Cozy games, part 2', game: null, viewerCount: 15,
        });
        expect(streamState.get(CHANNEL).startedAt).toBe('2026-12-03T20:00:00Z');
        expect(autoChat.notifyStreamOnline).toHaveBeenCalledTimes(1);
        expect(autoChat.notifyStreamSeenLive).not.toHaveBeenCalled();
    });

    it('a live update without a seen start marks the greeting done', async () => {
        await deliver(envelope('stream.update', events.streamUpdate));
        expect(lifecycle.onStreamStatusChange).toHaveBeenCalledWith(CHANNEL, true);
        expect(autoChat.notifyStreamSeenLive).toHaveBeenCalledWith(CHANNEL);
        expect(autoChat.notifyStreamOnline).not.toHaveBeenCalled();
    });

    it('stream.offline captures memory, clears the context and says goodbye once', async () => {
        await deliver(envelope('stream.online', events.streamOnline));
        isDuplicateEvent.mockImplementation(async (key) => key === `farewell:${CHANNEL}` && autoChat.notifyStreamOffline.mock.calls.length > 0);
        await deliver(envelope('stream.offline', events.streamOffline));

        expect(lifecycle.onStreamStatusChange).toHaveBeenLastCalledWith(CHANNEL, false);
        expect(captureMemories).toHaveBeenCalledWith(CHANNEL, [{ username: 'viewerone' }]);
        expect(contextManager.clearStreamContext).toHaveBeenCalledWith(CHANNEL);
        expect(autoChat.notifyStreamOffline).toHaveBeenCalledWith(CHANNEL);
    });
});

describe('channel events', () => {
    it('hands a redemption to the check-in handler', async () => {
        await deliver(envelope('redemption', events.redemption));
        expect(handleAltstreamCheckinRedemption).toHaveBeenCalledWith(CHANNEL, events.redemption);
    });

    it('celebrates a raid and shouts the raider out', async () => {
        await deliver(envelope('raid_received', events.raidReceived));
        expect(autoChat.notifyRaid).toHaveBeenCalledWith(CHANNEL, 'RaiderPerson', 23, null);
        expect(shoutOutAltstreamRaider).toHaveBeenCalledWith(CHANNEL, 'raiderperson', expect.anything());
    });

    it('celebrates a raid with an unexpected shape without a shoutout', async () => {
        await deliver(envelope('raid_received', { viewerCount: '7' }));
        expect(autoChat.notifyRaid).toHaveBeenCalledWith(CHANNEL, 'a streamer', 7, null);
        expect(shoutOutAltstreamRaider).not.toHaveBeenCalled();
    });

    it('celebrates tips, subscriptions and shop purchases', async () => {
        await deliver(envelope('tip', events.tip));
        expect(autoChat.notifyTip).toHaveBeenCalledWith(CHANNEL, 'GenerousOne', 5, 'USD');

        await deliver(envelope('subscription', events.subscription));
        expect(autoChat.notifySubscription).toHaveBeenCalledWith(CHANNEL);

        await deliver(envelope('shop', events.shop));
        expect(autoChat.notifyShopPurchase).toHaveBeenCalledWith(CHANNEL, 'Sticker pack');
    });

    it('accepts other tip shapes and never throws on missing fields', async () => {
        await deliver(envelope('tip', { supporterName: 'FlatShape', amount: '2.50', currency: 'EUR' }));
        expect(autoChat.notifyTip).toHaveBeenLastCalledWith(CHANNEL, 'FlatShape', 2.5, 'EUR');

        await deliver(envelope('tip', { anonymous: true, amount: 1, supporter: { displayName: 'Hidden' } }));
        expect(autoChat.notifyTip).toHaveBeenLastCalledWith(CHANNEL, null, 1, null);

        await deliver(envelope('tip', {}));
        expect(autoChat.notifyTip).toHaveBeenLastCalledWith(CHANNEL, null, null, null);

        await deliver(envelope('shop', {}));
        expect(autoChat.notifyShopPurchase).toHaveBeenLastCalledWith(CHANNEL, null);
    });
});
