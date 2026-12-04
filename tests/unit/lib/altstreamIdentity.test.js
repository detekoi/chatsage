// tests/unit/lib/altstreamIdentity.test.js
//
// AltStream logins resolve through the AltStream API (never Helix), within its rate limit;
// AltStream pronouns come from chat events.

jest.mock('../../../src/lib/logger.js');
jest.mock('../../../src/components/twitch/helixClient.js', () => ({ getUsersByLogin: jest.fn() }));
jest.mock('../../../src/components/altstream/altstreamClient.js', () => ({ getUser: jest.fn() }));

import { getUsersByLogin } from '../../../src/components/twitch/helixClient.js';
import { getUser } from '../../../src/components/altstream/altstreamClient.js';
import { _clearUserIdentityCache, noteUser, resolveUserIds } from '../../../src/lib/userIdentity.js';
import { buildGrammar, parsePronounText, pronounService } from '../../../src/lib/pronounService.js';

beforeEach(() => {
    _clearUserIdentityCache();
    getUsersByLogin.mockResolvedValue([]);
});

describe('resolveUserIds for AltStream logins', () => {
    it('answers from chat first, without calling AltStream', async () => {
        noteUser('as:uuid-bob', 'bob');
        const resolved = await resolveUserIds(['as:bob']);
        expect(resolved.get('as:bob')).toBe('as:uuid-bob');
        expect(getUser).not.toHaveBeenCalled();
    });

    it('looks an unknown login up on AltStream and caches it', async () => {
        getUser.mockResolvedValue({ id: 'uuid-carol', channelName: 'carol', displayName: 'Carol' });
        expect((await resolveUserIds(['as:@Carol'])).get('as:carol')).toBe('as:uuid-carol');
        expect(getUser).toHaveBeenCalledWith('carol');

        getUser.mockClear();
        expect((await resolveUserIds(['as:carol'])).get('as:carol')).toBe('as:uuid-carol');
        expect(getUser).not.toHaveBeenCalled();
        expect(getUsersByLogin).not.toHaveBeenCalled();
    });

    it('leaves a login AltStream does not know unresolved and does not ask again soon', async () => {
        getUser.mockResolvedValue(null);
        expect((await resolveUserIds(['as:nobody'])).size).toBe(0);
        expect((await resolveUserIds(['as:nobody'])).size).toBe(0);
        expect(getUser).toHaveBeenCalledTimes(1);
    });

    it('asks about a few logins per call at most, and stops when AltStream fails', async () => {
        getUser.mockResolvedValue(null);
        await resolveUserIds(['as:a1', 'as:a2', 'as:a3', 'as:a4', 'as:a5', 'as:a6', 'as:a7']);
        expect(getUser).toHaveBeenCalledTimes(5);

        getUser.mockReset().mockRejectedValue(Object.assign(new Error('rate'), { kind: 'rate_limited' }));
        await resolveUserIds(['as:b1', 'as:b2']);
        expect(getUser).toHaveBeenCalledTimes(1);
    });

    it('accepts AltStream logins longer than Twitch allows', async () => {
        const login = 'x'.repeat(32);
        getUser.mockResolvedValue({ id: 'uuid-long', channelName: login });
        expect((await resolveUserIds([`as:${login}`])).get(`as:${login}`)).toBe('as:uuid-long');
    });
});

describe('AltStream pronouns', () => {
    it('parses the pronoun text AltStream sends', () => {
        expect(parsePronounText('they/them')).toEqual({ pronounId: 'theythem', altPronounId: null });
        expect(parsePronounText('She/Her')).toEqual({ pronounId: 'sheher', altPronounId: null });
        expect(parsePronounText('she/they')).toEqual({ pronounId: 'sheher', altPronounId: 'theythem' });
        expect(parsePronounText('it/its')).toEqual({ pronounId: 'itits', altPronounId: null });
        expect(parsePronounText('any')).toEqual({ pronounId: 'any', altPronounId: null });
        expect(parsePronounText('')).toEqual({ pronounId: null, altPronounId: null });
        expect(parsePronounText('xyz/abc')).toEqual({ pronounId: null, altPronounId: null });
        expect(parsePronounText(undefined)).toEqual({ pronounId: null, altPronounId: null });
    });

    it('answers getUserPronouns from the last chat event, without alejo.io', async () => {
        const fetchSpy = jest.spyOn(global, 'fetch');
        try {
            pronounService.noteEventPronouns('as:viewerone', 'they/them');
            expect(await pronounService.getUserPronouns('as:ViewerOne')).toEqual(buildGrammar('theythem'));

            pronounService.noteEventPronouns('as:viewerone', null);
            expect(await pronounService.getUserPronouns('as:viewerone')).toBeNull();
            expect(await pronounService.getUserPronouns('as:neverseen')).toBeNull();
            expect(fetchSpy).not.toHaveBeenCalled();
        } finally {
            fetchSpy.mockRestore();
        }
    });
});
