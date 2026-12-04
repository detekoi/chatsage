// tests/unit/components/twitch/channelManagerPlatform.test.js
//
// managedChannels documents for AltStream load into the allow-list under their 'as:' name and
// key, and never reach EventSub or Helix.

let mockDocs = [];
let mockSnapshotListener = null;

jest.mock('../../../../src/lib/firestore.js', () => ({
    getFirestore: jest.fn(() => ({
        collection: jest.fn(() => ({
            get: jest.fn(async () => ({ forEach: (fn) => mockDocs.forEach(fn), docs: mockDocs })),
            where: jest.fn((field, op, value) => ({
                get: jest.fn(async () => {
                    const docs = mockDocs.filter(doc => doc.data()[field] === value);
                    return { docs, empty: docs.length === 0 };
                }),
            })),
            onSnapshot: jest.fn((onNext) => {
                mockSnapshotListener = onNext;
                return jest.fn();
            }),
        })),
    })),
}));

jest.mock('../../../../src/lib/logger.js', () => ({
    __esModule: true,
    default: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../../src/components/twitch/helixClient.js', () => ({
    getUsersByLogin: jest.fn(async () => []),
}));

jest.mock('../../../../src/components/twitch/twitchSubs.js', () => ({
    subscribeChannelChatMessage: jest.fn(async () => ({ success: true })),
    subscribeStreamOnline: jest.fn(async () => ({ success: true })),
    subscribeStreamOffline: jest.fn(async () => ({ success: true })),
    subscribeChannelFollow: jest.fn(async () => ({ success: true })),
    subscribeChannelSubscribe: jest.fn(async () => ({ success: true })),
    subscribeChannelSubscriptionGift: jest.fn(async () => ({ success: true })),
    subscribeChannelRaid: jest.fn(async () => ({ success: true })),
    getEventSubSubscriptions: jest.fn(async () => ({ success: true, data: { data: [] } })),
    deleteEventSubSubscription: jest.fn(async () => ({ success: true })),
}));

jest.mock('../../../../src/components/altstream/proxySubscriptions.js', () => ({
    syncAltstreamChannel: jest.fn(async () => ({ ok: true })),
}));

import { syncAltstreamChannel } from '../../../../src/components/altstream/proxySubscriptions.js';
import {
    getActiveManagedChannels,
    getChannelInfo,
    listenForChannelChanges,
    syncChannelWithEventSub,
} from '../../../../src/components/twitch/channelManager.js';
import { isChannelActive, isChannelAllowed, getBroadcasterIdForChannel } from '../../../../src/lib/allowList.js';
import { channelDocKey } from '../../../../src/lib/channelKey.js';
import { getUsersByLogin } from '../../../../src/components/twitch/helixClient.js';
import { subscribeChannelChatMessage } from '../../../../src/components/twitch/twitchSubs.js';

function doc(id, data) {
    return { id, data: () => data };
}

const TWITCH_DOC = doc('111', { channelName: 'foo', twitchUserId: '111', isActive: true });
const ALTSTREAM_DOC = doc('as:usr_111', { channelName: 'foo', platform: 'altstream', platformUserId: 'usr_111', isActive: true });

beforeEach(() => {
    jest.clearAllMocks();
    mockDocs = [TWITCH_DOC, ALTSTREAM_DOC];
});

describe('getActiveManagedChannels', () => {
    it('returns Twitch channels by default but approves both platforms', async () => {
        const channels = await getActiveManagedChannels();
        expect(channels.map(ch => ch.name)).toEqual(['foo']);
        expect(channels[0]).toEqual(expect.objectContaining({ name: 'foo', twitchUserId: '111', platform: 'twitch' }));

        expect(isChannelActive('as:foo')).toBe(true);
        expect(isChannelActive('foo')).toBe(true);
        expect(channelDocKey('as:foo')).toBe('as:usr_111');
        expect(channelDocKey('foo')).toBe('111');
    });

    it('lists AltStream channels on request, with no Twitch ID', async () => {
        const channels = await getActiveManagedChannels({ platform: 'altstream' });
        expect(channels).toEqual([
            { name: 'as:foo', platform: 'altstream', channelId: 'as:usr_111', twitchUserId: null, isActive: true },
        ]);
        expect((await getActiveManagedChannels({ platform: null })).map(ch => ch.name)).toEqual(['foo', 'as:foo']);
    });

    it('takes the AltStream ID from platformUserId when the doc key is not an as: key', async () => {
        mockDocs = [doc('other', { channelName: 'bar', platform: 'altstream', platformUserId: 'as:usr_5', isActive: true })];
        await getActiveManagedChannels();
        expect(getBroadcasterIdForChannel('as:bar')).toBe('as:usr_5');
    });

    it('skips a document with an unknown platform', async () => {
        mockDocs = [doc('x', { channelName: 'baz', platform: 'elsewhere', isActive: true })];
        await getActiveManagedChannels({ platform: null });
        expect(isChannelAllowed('baz')).toBe(false);
    });
});

describe('getChannelInfo', () => {
    it('finds the document for the right platform when both share a login', async () => {
        expect(await getChannelInfo('foo')).toEqual(expect.objectContaining({ channelName: 'foo', platform: 'twitch', twitchUserId: '111' }));
        expect(await getChannelInfo('as:foo')).toEqual(expect.objectContaining({ channelName: 'as:foo', platform: 'altstream', twitchUserId: null }));
    });
});

describe('EventSub sync', () => {
    it('never subscribes an AltStream channel', async () => {
        expect(await syncChannelWithEventSub('as:foo', true, 'as:usr_111')).toBe(false);
        expect(subscribeChannelChatMessage).not.toHaveBeenCalled();
        expect(getUsersByLogin).not.toHaveBeenCalled();
    });

    it('updates the allow-list from the listener without syncing AltStream channels', async () => {
        await getActiveManagedChannels();
        listenForChannelChanges();
        mockSnapshotListener({ docChanges: () => [] }); // initial snapshot

        const added = doc('as:usr_222', { channelName: 'newchan', platform: 'altstream', isActive: true });
        mockSnapshotListener({ docChanges: () => [{ type: 'added', doc: added }] });
        await new Promise(resolve => setImmediate(resolve));

        expect(isChannelActive('as:newchan')).toBe(true);
        expect(isChannelActive('newchan')).toBe(false);
        expect(getBroadcasterIdForChannel('as:newchan')).toBe('as:usr_222');
        expect(subscribeChannelChatMessage).not.toHaveBeenCalled();
        expect(getUsersByLogin).not.toHaveBeenCalled();
    });

    it('follows AltStream channel changes on the event proxy, after the initial snapshot', async () => {
        await getActiveManagedChannels();
        listenForChannelChanges();
        mockSnapshotListener({ docChanges: () => [{ type: 'added', doc: ALTSTREAM_DOC }] }); // initial snapshot
        await new Promise(resolve => setImmediate(resolve));
        expect(syncAltstreamChannel).not.toHaveBeenCalled();

        const added = doc('as:usr_444', { channelName: 'proxychan', platform: 'altstream', isActive: true });
        mockSnapshotListener({ docChanges: () => [{ type: 'added', doc: added }] });
        const switchedOff = doc('as:usr_444', { channelName: 'proxychan', platform: 'altstream', isActive: false });
        mockSnapshotListener({ docChanges: () => [{ type: 'modified', doc: switchedOff }] });
        mockSnapshotListener({ docChanges: () => [{ type: 'removed', doc: added }] });
        await new Promise(resolve => setImmediate(resolve));

        expect(syncAltstreamChannel.mock.calls).toEqual([
            ['as:proxychan', true],
            ['as:proxychan', false],
            ['as:proxychan', false],
        ]);
    });

    it('still syncs a Twitch channel from the listener', async () => {
        await getActiveManagedChannels();
        listenForChannelChanges();
        mockSnapshotListener({ docChanges: () => [] });

        const added = doc('333', { channelName: 'twitchnew', twitchUserId: '333', isActive: true });
        mockSnapshotListener({ docChanges: () => [{ type: 'added', doc: added }] });
        await new Promise(resolve => setImmediate(resolve));

        expect(subscribeChannelChatMessage).toHaveBeenCalledWith('333');
    });
});
