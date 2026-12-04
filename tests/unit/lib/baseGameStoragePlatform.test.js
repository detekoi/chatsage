// tests/unit/lib/baseGameStoragePlatform.test.js
//
// Game stats for an AltStream player 'as:<id>' never share a document with the Twitch player
// with the same digits, and an AltStream channel's per-channel entry uses its 'as:' key.

const mockSet = jest.fn();
const mockDoc = jest.fn(() => ({ set: mockSet }));
const mockCollection = jest.fn(() => ({ doc: mockDoc }));

jest.mock('../../../src/lib/firestore.js', () => ({
    getFirestore: jest.fn(() => ({ collection: mockCollection })),
    FieldValue: {
        increment: jest.fn(n => `inc(${n})`),
        serverTimestamp: jest.fn(() => 'ts'),
        delete: jest.fn(() => 'del'),
    },
}));

jest.mock('../../../src/lib/allowList.js', () => ({
    getBroadcasterIdForChannel: jest.fn((name) => ({ foo: '4242', 'as:foo': 'as:usr_4242' })[String(name).toLowerCase().replace(/^#/, '')] || null),
    getChannelNameForBroadcasterId: jest.fn(() => null),
}));

jest.mock('../../../src/lib/logger.js', () => ({
    __esModule: true,
    default: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

import { BaseGameStorage } from '../../../src/lib/baseGameStorage.js';

describe('game stats keys across platforms', () => {
    let storage;

    beforeEach(() => {
        jest.clearAllMocks();
        storage = new BaseGameStorage({
            gameName: 'Test',
            configCollection: 'testConfigs',
            statsCollection: 'testPlayerStats',
            historyCollection: 'testHistory',
        });
    });

    it('writes the Twitch and AltStream players to different docs and channel entries', async () => {
        await storage.updatePlayerScore('123', 'bob', 'foo', 5);
        await storage.updatePlayerScore('as:123', 'bob', 'as:foo', 5);

        expect(mockDoc.mock.calls.map(call => call[0])).toEqual(['123', 'as:123']);
        expect(Object.keys(mockSet.mock.calls[0][0].channels)).toEqual(['4242']);
        expect(Object.keys(mockSet.mock.calls[1][0].channels)).toEqual(['as:usr_4242']);
        expect(mockSet.mock.calls[1][0].login).toBe('bob');
    });
});
