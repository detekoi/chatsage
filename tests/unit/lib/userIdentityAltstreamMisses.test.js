// tests/unit/lib/userIdentityAltstreamMisses.test.js
// The list of AltStream logins that were not found stays bounded, and a typed
// 'as:' login in a Twitch channel never reaches the AltStream API.

jest.mock('../../../src/lib/logger.js');
jest.mock('../../../src/components/twitch/helixClient.js', () => ({
    getUsersByLogin: jest.fn().mockResolvedValue([]),
}));
jest.mock('../../../src/components/altstream/altstreamClient.js', () => ({
    getUser: jest.fn(),
}));

import { getUser } from '../../../src/components/altstream/altstreamClient.js';
import { qualifyFor } from '../../../src/lib/platform.js';
import {
    resolveUserIds,
    _altstreamMissCount,
    _clearUserIdentityCache,
} from '../../../src/lib/userIdentity.js';

beforeEach(() => {
    jest.useFakeTimers();
    _clearUserIdentityCache();
    getUser.mockReset().mockResolvedValue(null);
});

afterEach(() => {
    jest.useRealTimers();
});

describe('AltStream logins that were not found', () => {
    it('are not asked about again before the wait ends', async () => {
        await resolveUserIds(['as:ghost']);
        await resolveUserIds(['as:ghost']);
        expect(getUser).toHaveBeenCalledTimes(1);
        expect(_altstreamMissCount()).toBe(1);
    });

    it('leave the list when the wait ends and the login resolves', async () => {
        await resolveUserIds(['as:ghost']);
        jest.advanceTimersByTime(5 * 60 * 1000 + 1);
        getUser.mockResolvedValue({ id: 'uuid-9', channelName: 'ghost' });
        const resolved = await resolveUserIds(['as:ghost']);
        expect(resolved.get('as:ghost')).toBe('as:uuid-9');
        expect(_altstreamMissCount()).toBe(0);
    });

    it('do not grow the list past the cache limit', async () => {
        for (let i = 0; i < 10050; i += 5) {
            await resolveUserIds([0, 1, 2, 3, 4].map(n => `as:ghost${i + n}`));
        }
        expect(_altstreamMissCount()).toBeLessThanOrEqual(10000);
    });
});

describe('a typed login with an AltStream prefix in a Twitch channel', () => {
    it('is not looked up on AltStream', async () => {
        const resolved = await resolveUserIds(['as:alice', '@AS:bob'].map(login => qualifyFor('twitchchannel', login)));
        expect(resolved.size).toBe(0);
        expect(getUser).not.toHaveBeenCalled();
    });
});
