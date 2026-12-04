// tests/unit/lib/platform.test.js

import {
    ALTSTREAM_PREFIX,
    CAPABILITIES,
    PLATFORM_ALTSTREAM,
    PLATFORM_TWITCH,
    PLATFORMS,
    channelSupports,
    isQualifiedUserId,
    isTwitch,
    isValidChannelName,
    isValidLogin,
    isValidUserId,
    platformCapabilities,
    platformDisplayName,
    platformOf,
    qualifyFor,
    stripPlatform,
    withPlatform,
} from '../../../src/lib/platform.js';

describe('platform constants', () => {
    it('names the two platforms and the AltStream prefix', () => {
        expect(PLATFORM_TWITCH).toBe('twitch');
        expect(PLATFORM_ALTSTREAM).toBe('altstream');
        expect(PLATFORMS).toEqual(['twitch', 'altstream']);
        expect(ALTSTREAM_PREFIX).toBe('as:');
    });
});

describe('platformOf', () => {
    it('treats bare values as Twitch', () => {
        expect(platformOf('foo')).toBe(PLATFORM_TWITCH);
        expect(platformOf('#foo')).toBe(PLATFORM_TWITCH);
        expect(platformOf('12345')).toBe(PLATFORM_TWITCH);
        expect(platformOf('')).toBe(PLATFORM_TWITCH);
        expect(platformOf(null)).toBe(PLATFORM_TWITCH);
        expect(platformOf(undefined)).toBe(PLATFORM_TWITCH);
        expect(platformOf(12345)).toBe(PLATFORM_TWITCH);
    });

    it('recognises AltStream channel names, doc keys and user IDs', () => {
        expect(platformOf('as:foo')).toBe(PLATFORM_ALTSTREAM);
        expect(platformOf('#as:foo')).toBe(PLATFORM_ALTSTREAM);
        expect(platformOf('as:usr_10492819')).toBe(PLATFORM_ALTSTREAM);
        expect(platformOf(' as:foo ')).toBe(PLATFORM_ALTSTREAM);
    });

    it('only matches the lowercase prefix at the start', () => {
        expect(platformOf('AS:foo')).toBe(PLATFORM_TWITCH);
        expect(platformOf('foo:as:bar')).toBe(PLATFORM_TWITCH);
    });

    it('isTwitch is the shorthand', () => {
        expect(isTwitch('foo')).toBe(true);
        expect(isTwitch('#as:foo')).toBe(false);
    });
});

describe('stripPlatform / withPlatform', () => {
    it('strips the prefix and keeps a leading #', () => {
        expect(stripPlatform('as:foo')).toBe('foo');
        expect(stripPlatform('#as:foo')).toBe('#foo');
        expect(stripPlatform('foo')).toBe('foo');
        expect(stripPlatform('#foo')).toBe('#foo');
        expect(stripPlatform(null)).toBe('');
    });

    it('qualifies bare values and is idempotent', () => {
        expect(withPlatform(PLATFORM_ALTSTREAM, 'foo')).toBe('as:foo');
        expect(withPlatform(PLATFORM_ALTSTREAM, 'as:foo')).toBe('as:foo');
        expect(withPlatform(PLATFORM_ALTSTREAM, '#foo')).toBe('#as:foo');
        expect(withPlatform(PLATFORM_ALTSTREAM, '#as:foo')).toBe('#as:foo');
        expect(withPlatform(PLATFORM_TWITCH, 'foo')).toBe('foo');
        expect(withPlatform(PLATFORM_TWITCH, 'as:foo')).toBe('foo');
        expect(withPlatform(PLATFORM_ALTSTREAM, '')).toBe('');
        expect(withPlatform(PLATFORM_ALTSTREAM, '#')).toBe('#');
    });

    it('rejects an unknown platform', () => {
        expect(() => withPlatform('youtube', 'foo')).toThrow(TypeError);
    });

    it('round-trips', () => {
        for (const value of ['foo', 'as:foo', '#as:foo', 'as:usr_1']) {
            expect(withPlatform(platformOf(value), stripPlatform(value))).toBe(value.trim());
        }
    });
});

describe('qualifyFor', () => {
    it('returns the value untouched for a Twitch channel', () => {
        expect(qualifyFor('foo', 'Bob')).toBe('Bob');
        expect(qualifyFor('#foo', ' bob ')).toBe(' bob ');
        expect(qualifyFor(undefined, 'bob')).toBe('bob');
        expect(qualifyFor('foo', undefined)).toBeUndefined();
    });

    it('drops a value that carries another platform prefix in a Twitch channel', () => {
        expect(qualifyFor('foo', 'as:alice')).toBe('');
        expect(qualifyFor('#foo', '@as:alice')).toBe('');
        expect(qualifyFor('foo', ' @AS:Alice ')).toBe('');
        expect(qualifyFor('foo', '@bob')).toBe('@bob');
    });

    it('qualifies for an AltStream channel', () => {
        expect(qualifyFor('as:foo', 'bob')).toBe('as:bob');
        expect(qualifyFor('#as:foo', 'as:bob')).toBe('as:bob');
        expect(qualifyFor('as:foo', null)).toBeNull();
    });
});

describe('platformDisplayName', () => {
    it('gives the user-facing names', () => {
        expect(platformDisplayName(PLATFORM_TWITCH)).toBe('Twitch');
        expect(platformDisplayName(PLATFORM_ALTSTREAM)).toBe('AltStream');
        expect(platformDisplayName('other')).toBe('other');
    });
});

describe('validators', () => {
    it('checks logins per platform', () => {
        expect(isValidLogin(PLATFORM_TWITCH, 'some_user1')).toBe(true);
        expect(isValidLogin(PLATFORM_TWITCH, 'a'.repeat(25))).toBe(true);
        expect(isValidLogin(PLATFORM_TWITCH, 'a'.repeat(26))).toBe(false);
        expect(isValidLogin(PLATFORM_TWITCH, 'Upper')).toBe(false);
        expect(isValidLogin(PLATFORM_ALTSTREAM, 'a'.repeat(40))).toBe(true);
        expect(isValidLogin(PLATFORM_ALTSTREAM, 'a'.repeat(41))).toBe(false);
        expect(isValidLogin(PLATFORM_ALTSTREAM, 'as:foo')).toBe(false);
        expect(isValidLogin('other', 'foo')).toBe(false);
        expect(isValidLogin(PLATFORM_TWITCH, null)).toBe(false);
    });

    it('checks bare user IDs per platform', () => {
        expect(isValidUserId(PLATFORM_TWITCH, '12345')).toBe(true);
        expect(isValidUserId(PLATFORM_TWITCH, 'usr_1')).toBe(false);
        expect(isValidUserId(PLATFORM_ALTSTREAM, 'usr_10492819')).toBe(true);
        expect(isValidUserId(PLATFORM_ALTSTREAM, 'u-1')).toBe(true);
        expect(isValidUserId(PLATFORM_ALTSTREAM, 'a:b')).toBe(false);
        expect(isValidUserId(PLATFORM_ALTSTREAM, '')).toBe(false);
    });

    it('checks qualified user IDs and doc keys', () => {
        expect(isQualifiedUserId('12345')).toBe(true);
        expect(isQualifiedUserId('as:usr_1')).toBe(true);
        expect(isQualifiedUserId('as:')).toBe(false);
        expect(isQualifiedUserId('usr_1')).toBe(false);
        expect(isQualifiedUserId('somelogin')).toBe(false);
        expect(isQualifiedUserId('#123')).toBe(false);
        expect(isQualifiedUserId(' 123')).toBe(false);
        expect(isQualifiedUserId(123)).toBe(false);
    });

    it('checks in-memory channel names', () => {
        expect(isValidChannelName('foo')).toBe(true);
        expect(isValidChannelName('as:foo')).toBe(true);
        expect(isValidChannelName('as:' + 'a'.repeat(40))).toBe(true);
        expect(isValidChannelName('a'.repeat(26))).toBe(false);
        expect(isValidChannelName('#foo')).toBe(false);
        expect(isValidChannelName('Foo')).toBe(false);
        expect(isValidChannelName('as:')).toBe(false);
        expect(isValidChannelName(null)).toBe(false);
    });
});

describe('capabilities', () => {
    it('gives Twitch every capability and AltStream none', () => {
        const twitch = platformCapabilities(PLATFORM_TWITCH);
        const altstream = platformCapabilities(PLATFORM_ALTSTREAM);
        expect(Object.keys(twitch).sort()).toEqual([...CAPABILITIES].sort());
        for (const key of CAPABILITIES) {
            expect(twitch[key]).toBe(true);
            expect(altstream[key]).toBe(false);
        }
    });

    it('lists the agreed capability keys', () => {
        expect([...CAPABILITIES].sort()).toEqual([
            'ads', 'announcements', 'cheers', 'emoteFragments', 'externalPronouns', 'followage',
            'follows', 'rewardCreate', 'sharedChat', 'streamThumbnail', 'vip',
        ]);
    });

    it('gives an unknown platform nothing, and the tables cannot be changed', () => {
        expect(platformCapabilities('other').ads).toBe(false);
        expect(Object.isFrozen(platformCapabilities(PLATFORM_TWITCH))).toBe(true);
    });

    it('answers per channel and rejects unknown capability keys', () => {
        expect(channelSupports('foo', 'ads')).toBe(true);
        expect(channelSupports('#foo', 'followage')).toBe(true);
        expect(channelSupports('as:foo', 'ads')).toBe(false);
        expect(channelSupports('#as:foo', 'announcements')).toBe(false);
        expect(() => channelSupports('foo', 'adz')).toThrow(TypeError);
    });
});
