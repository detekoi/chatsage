// tests/unit/components/context/translationPlatform.test.js
//
// Translation settings for a Twitch channel 'foo' and an AltStream channel 'as:foo', and for a
// Twitch chatter and an AltStream chatter with the same digits, land in different documents.

const mockDocIds = [];
const mockStoredDocs = [];

jest.mock('../../../../src/lib/firestore.js', () => {
    const doc = jest.fn((id) => {
        mockDocIds.push(id);
        return { set: jest.fn().mockResolvedValue(), delete: jest.fn().mockResolvedValue() };
    });
    const get = jest.fn(async () => ({ forEach: (fn) => mockStoredDocs.forEach(fn) }));
    return {
        getFirestore: jest.fn(() => ({ collection: jest.fn(() => ({ doc, get })) })),
        FieldValue: {},
    };
});

jest.mock('../../../../src/lib/allowList.js', () => ({
    getBroadcasterIdForChannel: jest.fn((name) => ({ foo: '4242', 'as:foo': 'as:usr_4242' })[String(name).toLowerCase().replace(/^#/, '')] || null),
    getChannelNameForBroadcasterId: jest.fn((id) => ({ 4242: 'foo', 'as:usr_4242': 'as:foo' })[id] || null),
}));

jest.mock('../../../../src/lib/logger.js', () => ({
    __esModule: true,
    default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import {
    saveUserTranslation,
    removeUserTranslation,
    loadAllUserTranslations,
} from '../../../../src/components/context/translationStorage.js';

function storedDoc(id, data) {
    return { id, data: () => data };
}

beforeEach(() => {
    mockDocIds.length = 0;
    mockStoredDocs.length = 0;
});

describe('translation doc IDs across platforms', () => {
    it('keys the same digits on two platforms differently', async () => {
        expect(await saveUserTranslation('foo', '9001', 'bob', 'german')).toBe(true);
        expect(await saveUserTranslation('as:foo', 'as:9001', 'bob', 'german')).toBe(true);
        expect(await removeUserTranslation('as:foo', 'as:9001')).toBe(true);
        expect(mockDocIds).toEqual(['4242:9001', 'as:usr_4242:as:9001', 'as:usr_4242:as:9001']);
    });

    it('refuses to mix a chatter and a channel from different platforms', async () => {
        expect(await saveUserTranslation('foo', 'as:9001', 'bob', 'german')).toBe(false);
        expect(await saveUserTranslation('as:foo', '9001', 'bob', 'german')).toBe(false);
        expect(await saveUserTranslation('as:foo', 'u_9001', 'bob', 'german')).toBe(false);
        expect(mockDocIds).toEqual([]);
    });

    it('loads both kinds of documents back to the right channel and chatter', async () => {
        mockStoredDocs.push(
            storedDoc('4242:9001', { targetLanguage: 'german', login: 'bob' }),
            storedDoc('as:usr_4242:as:9001', { targetLanguage: 'french', login: 'bob' }),
            storedDoc('as:usr_4242:9001', { targetLanguage: 'spanish' }),
            storedDoc('foo:bob', { targetLanguage: 'italian' }),
        );
        const loaded = await loadAllUserTranslations();
        expect(loaded).toEqual([
            { channelName: 'foo', userId: '9001', login: 'bob', targetLanguage: 'german' },
            { channelName: 'as:foo', userId: 'as:9001', login: 'bob', targetLanguage: 'french' },
        ]);
    });
});
