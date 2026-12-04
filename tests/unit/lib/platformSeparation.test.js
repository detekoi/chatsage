// tests/unit/lib/platformSeparation.test.js
//
// A Twitch channel 'foo' and an AltStream channel 'as:foo' (and a Twitch chatter and an
// AltStream chatter with the same login) must never share an identity: not in the
// allow-list, not in Firestore keys, not in the login <-> ID cache.

jest.mock('../../../src/lib/logger.js');
jest.mock('../../../src/components/twitch/helixClient.js', () => ({
    getUsersByLogin: jest.fn(),
}));

import { getUsersByLogin } from '../../../src/components/twitch/helixClient.js';
import {
    updateAllowedChannels,
    isChannelAllowed,
    isChannelActive,
    setChannelActive,
    removeAllowedChannel,
    getActiveChannels,
    getBroadcasterIdForChannel,
    getChannelNameForBroadcasterId,
} from '../../../src/lib/allowList.js';
import {
    channelDocKey,
    channelNameForDocKey,
    isBroadcasterIdKey,
    UnresolvedChannelError,
} from '../../../src/lib/channelKey.js';
import {
    noteUser,
    currentLogin,
    cachedUserId,
    normalizeLogin,
    resolveUserIds,
    _clearUserIdentityCache,
} from '../../../src/lib/userIdentity.js';

const TWITCH = { name: 'foo', twitchUserId: '111', isActive: true };
const ALTSTREAM = { name: 'as:foo', channelId: 'as:usr_111', isActive: true };

describe('allow-list across platforms', () => {
    beforeEach(() => updateAllowedChannels([TWITCH, ALTSTREAM]));

    it('keeps the same login on two platforms as two channels', () => {
        expect(getBroadcasterIdForChannel('foo')).toBe('111');
        expect(getBroadcasterIdForChannel('as:foo')).toBe('as:usr_111');
        expect(getBroadcasterIdForChannel('#as:foo')).toBe('as:usr_111');
        expect(getChannelNameForBroadcasterId('111')).toBe('foo');
        expect(getChannelNameForBroadcasterId('as:usr_111')).toBe('as:foo');
    });

    it('switching one off leaves the other on', () => {
        setChannelActive('as:foo', 'as:usr_111', false);
        expect(isChannelActive('as:foo')).toBe(false);
        expect(isChannelActive('as:usr_111')).toBe(false);
        expect(isChannelAllowed('as:foo')).toBe(true);
        expect(isChannelActive('foo')).toBe(true);
        expect(isChannelActive('111')).toBe(true);
    });

    it('removing one keeps the other approved', () => {
        removeAllowedChannel('foo', '111');
        expect(isChannelAllowed('foo')).toBe(false);
        expect(isChannelAllowed('111')).toBe(false);
        expect(isChannelAllowed('as:foo')).toBe(true);
        expect(isChannelAllowed('as:usr_111')).toBe(true);
    });

    it('does not let a bare AltStream ID match anything', () => {
        expect(isChannelAllowed('usr_111')).toBe(false);
    });

    it('lists active channels per platform', () => {
        expect(getActiveChannels()).toEqual(expect.arrayContaining([
            { broadcasterId: '111', channelName: 'foo' },
            { broadcasterId: 'as:usr_111', channelName: 'as:foo' },
        ]));
        expect(getActiveChannels({ platform: 'twitch' })).toEqual([{ broadcasterId: '111', channelName: 'foo' }]);
        expect(getActiveChannels({ platform: 'altstream' })).toEqual([{ broadcasterId: 'as:usr_111', channelName: 'as:foo' }]);
    });

    it('refuses a name and ID from different platforms', () => {
        updateAllowedChannels([{ name: 'bar', channelId: 'as:usr_9', isActive: true }]);
        expect(isChannelAllowed('bar')).toBe(false);
        expect(isChannelAllowed('as:usr_9')).toBe(false);
        expect(getBroadcasterIdForChannel('bar')).toBeNull();
    });
});

describe('channel doc keys across platforms', () => {
    beforeEach(() => updateAllowedChannels([TWITCH, ALTSTREAM]));

    it('gives the two channels different keys', () => {
        expect(channelDocKey('foo')).toBe('111');
        expect(channelDocKey('as:foo')).toBe('as:usr_111');
        expect(channelDocKey('#as:foo')).toBe('as:usr_111');
    });

    it('still throws for an unknown channel on either platform', () => {
        expect(() => channelDocKey('as:nobody')).toThrow(UnresolvedChannelError);
        expect(() => channelDocKey('nobody')).toThrow(UnresolvedChannelError);
    });

    it('accepts AltStream keys and maps them back to the prefixed name', () => {
        expect(isBroadcasterIdKey('as:usr_111')).toBe(true);
        expect(isBroadcasterIdKey('111')).toBe(true);
        expect(isBroadcasterIdKey('as:')).toBe(false);
        expect(isBroadcasterIdKey('foo')).toBe(false);
        expect(channelNameForDocKey('as:usr_111')).toBe('as:foo');
        expect(channelNameForDocKey('111')).toBe('foo');
    });

    it('qualifies a stored bare login with the key platform when the channel is unknown', () => {
        expect(channelNameForDocKey('as:usr_gone', { channelName: 'Bar' })).toBe('as:bar');
        expect(channelNameForDocKey('as:usr_gone', { channelName: 'as:bar' })).toBe('as:bar');
        expect(channelNameForDocKey('999', { channelName: 'Bar' })).toBe('bar');
        expect(channelNameForDocKey('as:usr_gone', {})).toBeNull();
    });
});

describe('chatter identity across platforms', () => {
    beforeEach(() => {
        _clearUserIdentityCache();
        getUsersByLogin.mockReset().mockResolvedValue([]);
    });

    it('records the same login on two platforms as two users', () => {
        noteUser('500', 'bob');
        noteUser('as:u_500', 'Bob');
        expect(cachedUserId('bob')).toBe('500');
        expect(cachedUserId('as:bob')).toBe('as:u_500');
        expect(currentLogin('500')).toBe('bob');
        expect(currentLogin('as:u_500')).toBe('bob');
    });

    it('ignores IDs that are not platform-qualified', () => {
        noteUser('u_500', 'bob');
        noteUser('as:', 'bob');
        expect(cachedUserId('bob')).toBeNull();
        expect(cachedUserId('as:bob')).toBeNull();
    });

    it('normalizes qualified logins with the AltStream rules', () => {
        expect(normalizeLogin('@as:Bob')).toBe('as:bob');
        expect(normalizeLogin('as:' + 'a'.repeat(40))).toBe('as:' + 'a'.repeat(40));
        expect(normalizeLogin('a'.repeat(30))).toBeNull();
        expect(normalizeLogin('as:b')).toBeNull();
    });

    it('resolves AltStream logins from chat only, never through Helix', async () => {
        noteUser('as:u_7', 'carol');
        const ids = await resolveUserIds(['as:carol', 'as:dave']);
        expect(ids.get('as:carol')).toBe('as:u_7');
        expect(ids.has('as:dave')).toBe(false);
        expect(getUsersByLogin).not.toHaveBeenCalled();
    });

    it('does not answer a Twitch lookup with an AltStream user', async () => {
        noteUser('as:u_7', 'carol');
        getUsersByLogin.mockResolvedValue([{ id: '70', login: 'carol' }]);
        const ids = await resolveUserIds(['carol']);
        expect(ids.get('carol')).toBe('70');
        expect(getUsersByLogin).toHaveBeenCalledWith(['carol'], 'User ID resolution');
    });
});
