// tests/unit/components/memory/memoryPlatform.test.js
//
// An AltStream chatter 'as:<id>' never matches a Twitch chatter with the same digits or login
// in memory opt-outs or subjects, and AltStream subjects never go to Helix.

const mockChannels = new Map();

jest.mock('../../../../src/components/memory/memoryStorage.js', () => ({
    loadChannelMemories: jest.fn(async (channel) => {
        const stored = mockChannels.get(channel) || { memories: [], optedOutIds: [], enabled: true };
        return { memories: stored.memories.map(m => ({ ...m })), optedOutIds: [...stored.optedOutIds], enabled: stored.enabled };
    }),
    addMemory: jest.fn(async (channel, memory) => ({ id: `m${Math.random()}`, mentions: 1, useCount: 0, ...memory })),
    updateMemory: jest.fn().mockResolvedValue(),
    deleteMemories: jest.fn().mockResolvedValue(),
    addOptOut: jest.fn().mockResolvedValue(),
    setChannelMemoryEnabled: jest.fn().mockResolvedValue(),
    bumpUsage: jest.fn(),
    takePendingMessages: jest.fn().mockResolvedValue([]),
}));

jest.mock('../../../../src/components/twitch/helixClient.js', () => ({
    getUsersByLogin: jest.fn(),
}));

jest.mock('../../../../src/lib/logger.js', () => ({
    __esModule: true,
    default: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const storage = require('../../../../src/components/memory/memoryStorage.js');
const { getUsersByLogin } = require('../../../../src/components/twitch/helixClient.js');
const { noteUser, _clearUserIdentityCache } = require('../../../../src/lib/userIdentity.js');
const {
    forgetUser,
    isUserOptedOut,
    resolveSubjects,
    retrieveMemories,
    saveMemory,
    sanitizeSubjects,
    _clearMemoryCache,
} = require('../../../../src/components/memory/memoryManager.js');

beforeEach(() => {
    jest.clearAllMocks();
    mockChannels.clear();
    _clearMemoryCache();
    _clearUserIdentityCache();
    getUsersByLogin.mockResolvedValue([]);
});

describe('memory opt-outs across platforms', () => {
    it('an AltStream opt-out does not opt out the Twitch user with the same digits', async () => {
        await forgetUser('as:foo', 'as:123');
        expect(storage.addOptOut).toHaveBeenCalledWith('as:foo', 'as:123');
        expect(await isUserOptedOut('as:foo', 'as:123')).toBe(true);
        expect(await isUserOptedOut('as:foo', '123')).toBe(false);
        expect(await isUserOptedOut('foo', 'as:123')).toBe(false);
    });

    it('a Twitch opt-out does not cover the AltStream chatter', async () => {
        mockChannels.set('foo', { memories: [], optedOutIds: ['123'], enabled: true });
        expect(await isUserOptedOut('foo', '123')).toBe(true);
        expect(await isUserOptedOut('foo', 'as:123')).toBe(false);
    });

    it('drops only the opted-out platform user from a saved memory', async () => {
        mockChannels.set('as:foo', { memories: [], optedOutIds: ['as:1'], enabled: true });
        const result = await saveMemory('as:foo', {
            text: 'bob and carol run the speedrun bets',
            keys: ['speedrun bets'],
            subjects: ['bob', 'carol'],
            subjectIds: { 'as:1': 'bob', 'as:2': 'carol' },
            source: 'manual',
        });
        expect(result.memory.subjectIds).toEqual({ 'as:2': 'carol' });
        expect(result.memory.subjects).toEqual(['carol']);
    });

    it('drops a subject ID from another platform from a saved memory', async () => {
        const onTwitch = await saveMemory('foo', {
            text: 'bob and carol run the speedrun bets',
            keys: ['speedrun bets'],
            subjects: ['bob', 'carol'],
            subjectIds: { 'as:1': 'bob', '2': 'carol' },
            source: 'manual',
        });
        expect(onTwitch.memory.subjectIds).toEqual({ 2: 'carol' });

        const onAltStream = await saveMemory('as:foo', {
            text: 'dave keeps the parfait count',
            keys: ['parfait count'],
            subjects: ['dave', 'erin'],
            subjectIds: { '1': 'dave', 'as:2': 'erin' },
            source: 'manual',
        });
        expect(onAltStream.memory.subjectIds).toEqual({ 'as:2': 'erin' });
    });
});

describe('memory subjects across platforms', () => {
    it('resolves qualified AltStream logins from chat, stores them bare, and skips Helix', async () => {
        noteUser('as:u_9', 'bob');
        noteUser('9', 'bob');
        const { subjects, subjectIds } = await resolveSubjects(['as:bob', 'as:dave']);
        expect(subjects).toEqual(['bob', 'dave']);
        expect(subjectIds).toEqual({ 'as:u_9': 'bob' });
        expect(getUsersByLogin).not.toHaveBeenCalled();
    });

    it('keeps resolving bare logins as Twitch users', async () => {
        noteUser('as:u_9', 'bob');
        noteUser('9', 'bob');
        const { subjectIds } = await resolveSubjects(['bob']);
        expect(subjectIds).toEqual({ 9: 'bob' });
    });

    it('accepts longer AltStream logins only on AltStream', () => {
        const long = 'a'.repeat(30);
        expect(sanitizeSubjects([long])).toEqual([]);
        expect(sanitizeSubjects([long], 'altstream')).toEqual([long]);
        expect(sanitizeSubjects([`as:${long}`])).toEqual([long]);
    });

    it('matches a memory by the AltStream subject name in an AltStream channel', async () => {
        noteUser('as:u_9', 'bob');
        mockChannels.set('as:foo', {
            memories: [{ id: 'm1', text: 'bob hates pineapple', keys: ['pineapple'], subjects: ['bob'], subjectIds: { 'as:u_9': 'bob' }, source: 'manual', mentions: 1 }],
            optedOutIds: [],
            enabled: true,
        });
        const picked = await retrieveMemories('as:foo', { text: 'what does bob think' }, { trackUsage: false });
        expect(picked.map(m => m.id)).toEqual(['m1']);
    });
});
