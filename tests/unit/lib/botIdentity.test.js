// tests/unit/lib/botIdentity.test.js

jest.mock('../../../src/config/index.js', () => ({
    __esModule: true,
    default: { twitch: { username: 'WildcatSage' } },
}));

jest.mock('../../../src/components/altstream/credentials.js', () => ({
    getCachedBotName: jest.fn(() => ''),
}));

import { botLoginFor, isBotUser } from '../../../src/lib/botIdentity.js';
import { getCachedBotName } from '../../../src/components/altstream/credentials.js';

describe('botIdentity', () => {
    beforeEach(() => {
        getCachedBotName.mockReset().mockReturnValue('');
    });

    it('uses the configured Twitch bot login for Twitch channels', () => {
        expect(botLoginFor('foo')).toBe('wildcatsage');
        expect(botLoginFor('#foo')).toBe('wildcatsage');
        expect(isBotUser('#foo', 'WildcatSage')).toBe(true);
        expect(isBotUser('foo', 'someone')).toBe(false);
        expect(getCachedBotName).not.toHaveBeenCalled();
    });

    it('knows no bot login on AltStream until the channel credential is loaded', () => {
        expect(botLoginFor('as:foo')).toBe('');
        expect(isBotUser('as:foo', 'wildcatsage')).toBe(false);
        expect(isBotUser('as:foo', '')).toBe(false);
    });

    it('uses the stored bot name of the AltStream channel', () => {
        getCachedBotName.mockReturnValue('sagebot');
        expect(botLoginFor('#as:foo')).toBe('sagebot');
        expect(getCachedBotName).toHaveBeenCalledWith('#as:foo');
        expect(isBotUser('as:foo', 'SageBot')).toBe(true);
        // The Twitch bot name means nothing on AltStream.
        expect(isBotUser('as:foo', 'wildcatsage')).toBe(false);
    });
});
