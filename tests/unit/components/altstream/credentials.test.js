// tests/unit/components/altstream/credentials.test.js
const mockDocs = new Map();
const mockGet = jest.fn();

jest.mock('../../../../src/lib/logger.js');
jest.mock('../../../../src/lib/firestore.js', () => ({
    getFirestore: () => ({
        collection: (users) => ({
            doc: (userId) => ({
                collection: (priv) => ({
                    doc: (docId) => ({
                        get: () => mockGet(`${users}/${userId}/${priv}/${docId}`),
                    }),
                }),
            }),
        }),
    }),
}));
jest.mock('../../../../src/lib/channelKey.js', () => ({
    channelDocKey: jest.fn((name) => {
        if (name === 'as:parfaitfair') return 'as:id-1';
        if (name === 'as:notoken') return 'as:id-2';
        throw new Error('unresolved');
    }),
}));
jest.mock('../../../../src/lib/allowList.js', () => ({ getActiveChannels: jest.fn(() => []) }));

import logger from '../../../../src/lib/logger.js';
import { getActiveChannels } from '../../../../src/lib/allowList.js';
import {
    _resetCredentials,
    getAnyBotCredential,
    getAnyBotToken,
    getBotCredential,
    getCachedBotName,
    invalidateBotCredential,
} from '../../../../src/components/altstream/credentials.js';

beforeEach(() => {
    _resetCredentials();
    mockDocs.clear();
    mockDocs.set('users/as:id-1/private/altstream', { botToken: ' tok-1 ', botName: 'SageBot', tokenId: 't', tokenPrefix: 'as_' });
    mockGet.mockImplementation(async (path) => {
        const data = mockDocs.get(path);
        return { exists: !!data, data: () => data };
    });
});

describe('AltStream bot credentials', () => {
    it('reads the token and bot name the dashboard stored, and caches them', async () => {
        expect(await getBotCredential('#as:parfaitfair')).toEqual({ botToken: 'tok-1', botName: 'SageBot' });
        expect(await getBotCredential('as:parfaitfair')).toEqual({ botToken: 'tok-1', botName: 'SageBot' });
        expect(mockGet).toHaveBeenCalledTimes(1);
        expect(mockGet).toHaveBeenCalledWith('users/as:id-1/private/altstream');
        expect(getCachedBotName('#as:parfaitfair')).toBe('sagebot');
    });

    it('returns null for a channel with no token and warns once', async () => {
        expect(await getBotCredential('as:notoken')).toBeNull();
        invalidateBotCredential('as:notoken');
        expect(await getBotCredential('as:notoken')).toBeNull();
        expect(logger.warn).toHaveBeenCalledTimes(1);
        expect(getCachedBotName('as:notoken')).toBe('');
    });

    it('returns null for Twitch channels and unknown AltStream channels without throwing', async () => {
        expect(await getBotCredential('twitchchan')).toBeNull();
        expect(await getBotCredential('as:unknown')).toBeNull();
        expect(mockGet).not.toHaveBeenCalled();
    });

    it('reads the document again after invalidation', async () => {
        await getBotCredential('as:parfaitfair');
        invalidateBotCredential('as:parfaitfair');
        mockDocs.set('users/as:id-1/private/altstream', { botToken: 'tok-2', botName: null });
        expect(await getBotCredential('as:parfaitfair')).toEqual({ botToken: 'tok-2', botName: null });
    });

    it('finds some channel token for lookups that are not about one channel', async () => {
        getActiveChannels.mockReturnValue([
            { broadcasterId: 'as:id-2', channelName: 'as:notoken' },
            { broadcasterId: 'as:id-1', channelName: 'as:parfaitfair' },
        ]);
        expect(await getAnyBotToken()).toBe('tok-1');
        expect(await getAnyBotCredential()).toEqual({ channelName: 'as:parfaitfair', botToken: 'tok-1' });
        expect(getActiveChannels).toHaveBeenCalledWith({ platform: 'altstream' });
    });

    it('never logs the token', async () => {
        mockGet.mockRejectedValueOnce(new Error('firestore down'));
        await getBotCredential('as:parfaitfair');
        await getBotCredential('as:notoken');
        const logged = JSON.stringify(['debug', 'info', 'warn', 'error'].flatMap(level => logger[level].mock.calls));
        expect(logged).not.toContain('tok-1');
    });
});
