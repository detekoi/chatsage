// tests/unit/components/altstream/altstreamClient.test.js
jest.mock('axios', () => ({ __esModule: true, default: { request: jest.fn() } }));
jest.mock('../../../../src/lib/logger.js');
jest.mock('../../../../src/config/index.js', () => ({
    __esModule: true,
    default: { altstream: { apiBaseUrl: 'https://altstream.test' } },
}));
jest.mock('../../../../src/components/altstream/credentials.js', () => ({
    getBotCredential: jest.fn(),
    getAnyBotCredential: jest.fn(),
    invalidateBotCredential: jest.fn(),
}));

import axios from 'axios';
import logger from '../../../../src/lib/logger.js';
import { getAnyBotCredential, getBotCredential, invalidateBotCredential } from '../../../../src/components/altstream/credentials.js';
import {
    MAX_MESSAGE_LENGTH,
    REQUEST_TIMEOUT_MS,
    _resetAltstreamClient,
    _setSleep,
    getChannel,
    getUser,
    parseRetryAfter,
    sendChatMessage,
    sendShoutout,
    updateRedemption,
} from '../../../../src/components/altstream/altstreamClient.js';

const TOKEN = 'as_bot_secret_token_value';
const sleeps = [];

function allLoggedText() {
    return JSON.stringify(['debug', 'info', 'warn', 'error'].flatMap(level => logger[level].mock.calls));
}

beforeEach(() => {
    _resetAltstreamClient();
    sleeps.length = 0;
    // The fake sleep moves the fake clock, so a wait ends as it does in real time.
    jest.useFakeTimers();
    _setSleep(async (ms) => { sleeps.push(ms); jest.advanceTimersByTime(ms); });
    getBotCredential.mockResolvedValue({ botToken: TOKEN, botName: 'SageBot' });
    getAnyBotCredential.mockResolvedValue({ channelName: 'as:otherchannel', botToken: TOKEN });
});

afterEach(() => {
    jest.useRealTimers();
});

describe('sendChatMessage', () => {
    it('posts to /api/v2/chat with the bot token, the bare login and a reply ID', async () => {
        axios.request.mockResolvedValue({ status: 201, data: { id: 9001 } });
        const result = await sendChatMessage('as:parfaitfair', 'hello', { replyToId: '347728344' });

        expect(result).toEqual({ ok: true, status: 201, id: '9001' });
        const call = axios.request.mock.calls[0][0];
        expect(call).toMatchObject({
            method: 'POST',
            url: 'https://altstream.test/api/v2/chat',
            data: { channel: 'parfaitfair', message: 'hello', replyToId: '347728344' },
            timeout: REQUEST_TIMEOUT_MS,
        });
        expect(call.headers.Authorization).toBe(`Bearer ${TOKEN}`);
        expect(getBotCredential).toHaveBeenCalledWith('as:parfaitfair');
    });

    it('caps a message at 500 characters and omits an empty reply ID', async () => {
        axios.request.mockResolvedValue({ status: 201, data: {} });
        await sendChatMessage('as:parfaitfair', 'x'.repeat(700));
        const body = axios.request.mock.calls[0][0].data;
        expect(body.message).toHaveLength(MAX_MESSAGE_LENGTH);
        expect(body).not.toHaveProperty('replyToId');
    });

    it('does not call AltStream when the channel has no token', async () => {
        getBotCredential.mockResolvedValue(null);
        expect(await sendChatMessage('as:parfaitfair', 'hello')).toEqual({ ok: false, reason: 'no_token' });
        expect(axios.request).not.toHaveBeenCalled();
    });

    it('forgets a refused token so the next send reads it again', async () => {
        axios.request.mockResolvedValue({ status: 401, data: {} });
        const result = await sendChatMessage('as:parfaitfair', 'hello');
        expect(result).toMatchObject({ ok: false, status: 401 });
        expect(invalidateBotCredential).toHaveBeenCalledWith('as:parfaitfair');
    });

    it('waits out a 429 with Retry-After and retries', async () => {
        axios.request
            .mockResolvedValueOnce({ status: 429, headers: { 'retry-after': '2' }, data: {} })
            .mockResolvedValueOnce({ status: 201, data: { id: 'm1' } });

        const result = await sendChatMessage('as:parfaitfair', 'hello');

        expect(result.ok).toBe(true);
        expect(axios.request).toHaveBeenCalledTimes(2);
        expect(sleeps.some(ms => ms > 1000 && ms <= 2000)).toBe(true);
    });

    it('gives up after repeated 429s with a rate_limited error', async () => {
        axios.request.mockResolvedValue({ status: 429, headers: { 'retry-after': '1' }, data: {} });
        await expect(sendChatMessage('as:parfaitfair', 'hello')).rejects.toMatchObject({ kind: 'rate_limited', status: 429 });
        expect(axios.request).toHaveBeenCalledTimes(3);
    });

    it('reports a network failure as unreachable and never logs the token', async () => {
        const err = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET', config: { headers: { Authorization: `Bearer ${TOKEN}` } } });
        axios.request.mockRejectedValue(err);
        await expect(sendChatMessage('as:parfaitfair', 'hello')).rejects.toMatchObject({ kind: 'unreachable' });
        expect(allLoggedText()).not.toContain(TOKEN);
    });
});

describe('parseRetryAfter', () => {
    it('reads seconds and HTTP dates, and caps the wait', () => {
        expect(parseRetryAfter('3')).toBe(3000);
        expect(parseRetryAfter('600')).toBe(60000);
        expect(parseRetryAfter(undefined)).toBe(5000);
        const inTwoSeconds = new Date(Date.now() + 2000).toUTCString();
        expect(parseRetryAfter(inTwoSeconds)).toBeGreaterThan(0);
        expect(parseRetryAfter(inTwoSeconds)).toBeLessThanOrEqual(2000);
    });
});

describe('getUser', () => {
    it('returns the user AltStream reports', async () => {
        axios.request.mockResolvedValue({
            status: 200,
            data: { id: 'uuid-1', displayName: 'Bob', channelName: 'Bob', pronouns: 'he/him', roles: {}, currentGame: 'Celeste' },
        });
        const user = await getUser('as:bob', { channelName: 'as:parfaitfair' });
        expect(axios.request.mock.calls[0][0]).toMatchObject({ method: 'GET', url: 'https://altstream.test/api/v2/users/bob' });
        expect(user).toMatchObject({ id: 'uuid-1', displayName: 'Bob', channelName: 'bob', pronouns: 'he/him', currentGame: 'Celeste' });
    });

    it('returns null for an unknown login', async () => {
        axios.request.mockResolvedValue({ status: 404, data: {} });
        expect(await getUser('nobody')).toBeNull();
    });

    it('uses any channel token when none is given, and returns null with none at all', async () => {
        getAnyBotCredential.mockResolvedValue(null);
        expect(await getUser('bob')).toBeNull();
        expect(axios.request).not.toHaveBeenCalled();
    });

    it('forgets the token of the channel that owns it when AltStream refuses a fallback token', async () => {
        axios.request.mockResolvedValue({ status: 401, data: {} });
        expect(await getUser('bob')).toBeNull();
        expect(invalidateBotCredential).toHaveBeenCalledWith('as:otherchannel');

        invalidateBotCredential.mockClear();
        getBotCredential.mockResolvedValue(null);
        expect(await getUser('bob', { channelName: 'as:notoken' })).toBeNull();
        expect(invalidateBotCredential).toHaveBeenCalledWith('as:otherchannel');
        expect(invalidateBotCredential).not.toHaveBeenCalledWith('as:notoken');
    });
});

describe('getChannel', () => {
    it('reads the public channel profile with no token and no Authorization header', async () => {
        axios.request.mockResolvedValue({
            status: 200,
            data: {
                data: {
                    username: 'bob',
                    bio: '  Speedruns and cozy chats.  ',
                    stream: {
                        isLive: true,
                        title: ' Any% attempts ',
                        startedAt: '2026-12-03T20:00:00.000Z',
                        game: { id: 3, name: 'Celeste', slug: 'celeste' },
                        tags: ['speedrun', { name: 'cozy' }, '', 7],
                    },
                },
            },
        });
        const channel = await getChannel('as:Bob', { channelName: 'as:parfaitfair' });

        const call = axios.request.mock.calls[0][0];
        expect(call).toMatchObject({ method: 'GET', url: 'https://altstream.test/api/v1/channels/bob' });
        expect(call.headers).not.toHaveProperty('Authorization');
        expect(getBotCredential).not.toHaveBeenCalled();
        expect(getAnyBotCredential).not.toHaveBeenCalled();
        expect(channel).toEqual({ bio: 'Speedruns and cozy chats.', isLive: true, title: 'Any% attempts', game: 'Celeste', tags: ['speedrun', 'cozy'] });
    });

    it('handles an offline channel with a null stream, a string game and no data envelope', async () => {
        axios.request.mockResolvedValue({ status: 200, data: { username: 'bob', bio: 'Gay mountain lion', stream: null } });
        expect(await getChannel('bob')).toEqual({ bio: 'Gay mountain lion', isLive: null, title: '', game: '', tags: [] });

        axios.request.mockResolvedValue({ status: 200, data: { data: { bio: '', stream: { isLive: false, startedAt: '2026-12-01T00:00:00.000Z', title: 'Last night', game: 'Hades', tags: [] } } } });
        expect(await getChannel('bob')).toEqual({ bio: '', isLive: false, title: 'Last night', game: 'Hades', tags: [] });
    });

    it('drops the placeholder title of a channel that has never streamed', async () => {
        axios.request.mockResolvedValue({
            status: 200,
            data: { data: { bio: 'Gay mountain lion', stream: { isLive: false, title: 'Live Broadcast', startedAt: null, game: null, tags: [] } } },
        });
        expect(await getChannel('parfaitfair')).toEqual({ bio: 'Gay mountain lion', isLive: false, title: '', game: '', tags: [] });
    });

    it('returns null for an unknown channel, an error status, an empty login or an unreachable AltStream', async () => {
        axios.request.mockResolvedValue({ status: 404, data: { error: 'not found' } });
        expect(await getChannel('nobody')).toBeNull();

        axios.request.mockResolvedValue({ status: 500, data: {} });
        expect(await getChannel('bob')).toBeNull();

        axios.request.mockRejectedValue(Object.assign(new Error('boom'), { code: 'ECONNRESET' }));
        expect(await getChannel('bob')).toBeNull();

        axios.request.mockClear();
        expect(await getChannel('as:')).toBeNull();
        expect(axios.request).not.toHaveBeenCalled();
        expect(allLoggedText()).not.toContain(TOKEN);
    });
});

describe('rate limit', () => {
    it('keeps concurrent callers inside the limit of the window', async () => {
        const starts = [];
        axios.request.mockImplementation(async () => { starts.push(Date.now()); return { status: 200, data: { id: 1 } }; });
        await Promise.all(Array.from({ length: 70 }, () => sendChatMessage('as:parfaitfair', 'hello')));

        expect(starts).toHaveLength(70);
        for (const start of starts) {
            const inWindow = starts.filter(other => other <= start && start - other < 60000).length;
            expect(inWindow).toBeLessThanOrEqual(55);
        }
    });
});

describe('sendShoutout and updateRedemption', () => {
    it('sends the native shoutout', async () => {
        axios.request.mockResolvedValue({ status: 200, data: { success: true } });
        expect(await sendShoutout('as:parfaitfair', 'RaiderPerson')).toEqual({ success: true, status: 200 });
        expect(axios.request.mock.calls[0][0]).toMatchObject({
            method: 'POST',
            url: 'https://altstream.test/api/shoutout',
            data: { channel: 'parfaitfair', target: 'raiderperson' },
        });
    });

    it('reports a cooldown refusal without throwing', async () => {
        axios.request.mockResolvedValue({ status: 400, data: { success: false } });
        expect(await sendShoutout('as:parfaitfair', 'bob')).toEqual({ success: false, status: 400 });
    });

    it('fulfills or refunds a redemption by its numeric ID', async () => {
        axios.request.mockResolvedValue({ status: 200, data: {} });
        expect(await updateRedemption('as:parfaitfair', '42', 'fulfill')).toEqual({ ok: true, status: 200 });
        expect(axios.request.mock.calls[0][0]).toMatchObject({
            method: 'PATCH',
            url: 'https://altstream.test/api/v2/rewards/redemptions',
            data: { channel: 'parfaitfair', id: 42, action: 'fulfill' },
        });
        await updateRedemption('as:parfaitfair', 42, 'refund');
        expect(axios.request.mock.calls[1][0].data.action).toBe('refund');
        await expect(updateRedemption('as:parfaitfair', 42, 'cancel')).rejects.toThrow(TypeError);
    });
});
