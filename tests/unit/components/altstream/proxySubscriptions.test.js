// tests/unit/components/altstream/proxySubscriptions.test.js
jest.mock('axios', () => ({ __esModule: true, default: { request: jest.fn() } }));
jest.mock('../../../../src/lib/logger.js');
jest.mock('../../../../src/config/index.js', () => ({
    __esModule: true,
    default: { altstream: { proxyUrl: 'https://proxy.test/', proxyAdminSecret: 'admin-secret' } },
}));
jest.mock('../../../../src/lib/allowList.js', () => ({ getActiveChannels: jest.fn() }));
jest.mock('../../../../src/components/altstream/credentials.js', () => ({
    getBotCredential: jest.fn(),
    invalidateBotCredential: jest.fn(),
}));
jest.mock('../../../../src/lib/distributedCache.js', () => ({ isDuplicateEvent: jest.fn() }));

import axios from 'axios';
import logger from '../../../../src/lib/logger.js';
import config from '../../../../src/config/index.js';
import { getActiveChannels } from '../../../../src/lib/allowList.js';
import { getBotCredential } from '../../../../src/components/altstream/credentials.js';
import { isDuplicateEvent } from '../../../../src/lib/distributedCache.js';
import {
    _resetProxySubscriptions,
    reconcileAltstreamSubscriptions,
    registerAltstreamChannel,
    syncAltstreamChannel,
    unregisterAltstreamChannel,
} from '../../../../src/components/altstream/proxySubscriptions.js';

const TOKEN = 'bot-token-value';

beforeEach(() => {
    _resetProxySubscriptions();
    config.altstream.proxyUrl = 'https://proxy.test/';
    config.altstream.proxyAdminSecret = 'admin-secret';
    axios.request.mockResolvedValue({ status: 204 });
    getBotCredential.mockResolvedValue({ botToken: TOKEN, botName: 'sagebot' });
    getActiveChannels.mockReturnValue([
        { broadcasterId: 'as:id-1', channelName: 'as:parfaitfair' },
        { broadcasterId: 'as:id-2', channelName: 'as:otherchan' },
    ]);
    isDuplicateEvent.mockResolvedValue(false);
});

describe('AltStream proxy subscriptions', () => {
    it('PUTs a channel with the admin secret and the bot token in the body', async () => {
        expect(await registerAltstreamChannel('as:parfaitfair')).toEqual({ ok: true });
        expect(axios.request).toHaveBeenCalledWith(expect.objectContaining({
            method: 'PUT',
            url: 'https://proxy.test/altstream/subscriptions/sage/parfaitfair',
            headers: expect.objectContaining({ 'X-Wildcat-Admin-Secret': 'admin-secret' }),
            data: { botToken: TOKEN },
        }));
    });

    it('DELETEs a channel and treats an already-missing subscription as done', async () => {
        axios.request.mockResolvedValue({ status: 404 });
        expect(await unregisterAltstreamChannel('as:parfaitfair')).toEqual({ ok: true });
        expect(axios.request.mock.calls[0][0]).toMatchObject({
            method: 'DELETE',
            url: 'https://proxy.test/altstream/subscriptions/sage/parfaitfair',
        });
        expect(axios.request.mock.calls[0][0]).not.toHaveProperty('data');
    });

    it('does not register a channel without a bot token', async () => {
        getBotCredential.mockResolvedValue(null);
        expect(await registerAltstreamChannel('as:parfaitfair')).toEqual({ ok: false, reason: 'no-token' });
        expect(axios.request).not.toHaveBeenCalled();
    });

    it('skips every call with one warning when the proxy is not configured', async () => {
        config.altstream.proxyUrl = null;
        expect(await registerAltstreamChannel('as:parfaitfair')).toEqual({ ok: true, skipped: true });
        expect(await unregisterAltstreamChannel('as:parfaitfair')).toEqual({ ok: true, skipped: true });
        expect(await reconcileAltstreamSubscriptions()).toMatchObject({ skipped: true });
        expect(axios.request).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledTimes(1);
    });

    it('reconciles every active AltStream channel once per claim', async () => {
        expect(await reconcileAltstreamSubscriptions()).toEqual({ registered: 2, failed: 0, skipped: false });
        expect(getActiveChannels).toHaveBeenCalledWith({ platform: 'altstream' });
        expect(axios.request.mock.calls.map(c => c[0].url)).toEqual([
            'https://proxy.test/altstream/subscriptions/sage/parfaitfair',
            'https://proxy.test/altstream/subscriptions/sage/otherchan',
        ]);

        isDuplicateEvent.mockResolvedValue(true);
        axios.request.mockClear();
        expect(await reconcileAltstreamSubscriptions()).toMatchObject({ skipped: true });
        expect(axios.request).not.toHaveBeenCalled();
    });

    it('counts failures without throwing and never logs the token or secret', async () => {
        axios.request
            .mockResolvedValueOnce({ status: 500 })
            .mockRejectedValueOnce(Object.assign(new Error('boom'), { code: 'ECONNREFUSED', config: { data: { botToken: TOKEN } } }));
        expect(await reconcileAltstreamSubscriptions({ force: true })).toEqual({ registered: 0, failed: 2, skipped: false });
        const logged = JSON.stringify(['debug', 'info', 'warn', 'error'].flatMap(level => logger[level].mock.calls));
        expect(logged).not.toContain(TOKEN);
        expect(logged).not.toContain('admin-secret');
    });

    it('follows a channel change: subscribe when active, remove otherwise', async () => {
        await syncAltstreamChannel('as:parfaitfair', true);
        await syncAltstreamChannel('as:parfaitfair', false);
        expect(axios.request.mock.calls.map(c => c[0].method)).toEqual(['PUT', 'DELETE']);
    });

    it('ignores Twitch channels', async () => {
        expect(await registerAltstreamChannel('twitchchan')).toMatchObject({ ok: false });
        expect(axios.request).not.toHaveBeenCalled();
    });
});
