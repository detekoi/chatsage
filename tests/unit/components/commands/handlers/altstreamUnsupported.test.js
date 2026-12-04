// tests/unit/components/commands/handlers/altstreamUnsupported.test.js
// Commands that need something AltStream does not offer answer with one line instead of
// staying silent, and !game answers from the stream context the AltStream events fill.

jest.mock('../../../../../src/lib/logger.js');
jest.mock('../../../../../src/lib/ircSender.js');
jest.mock('../../../../../src/components/context/contextManager.js');
jest.mock('../../../../../src/components/twitch/helixClient.js');
jest.mock('../../../../../src/components/twitch/broadcasterTokenHelper.js');
jest.mock('../../../../../src/components/twitch/streamImageCapture.js');
jest.mock('../../../../../src/components/llm/geminiImageClient.js');

import followageHandler from '../../../../../src/components/commands/handlers/followage.js';
import gameHandler from '../../../../../src/components/commands/handlers/game.js';
import { getCurrentGameInfo } from '../../../../../src/components/twitch/streamInfoPoller.js';
import { enqueueMessage } from '../../../../../src/lib/ircSender.js';
import { getContextManager } from '../../../../../src/components/context/contextManager.js';
import { getChannelFollower, getLiveStreams, getChannelInformation } from '../../../../../src/components/twitch/helixClient.js';
import { fetchStreamThumbnail } from '../../../../../src/components/twitch/streamImageCapture.js';

const logger = { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() };
const user = { username: 'viewerone', 'display-name': 'ViewerOne', id: 'm1' };

beforeEach(() => {
    getContextManager.mockReturnValue({
        getBotLanguage: () => null,
        getStreamContextSnapshot: jest.fn((name) => (name === 'as:parfaitfair'
            ? { isLive: true, game: 'Stardew Valley', title: 'Cozy games', viewerCount: 12 }
            : null)),
        getBroadcasterId: jest.fn(),
    });
});

describe('unsupported on AltStream', () => {
    it('!followage says it is not available', async () => {
        await followageHandler.execute({ channel: '#as:parfaitfair', user, args: [], logger });
        expect(enqueueMessage).toHaveBeenCalledWith('#as:parfaitfair', '!followage is not available on AltStream.');
        expect(getChannelFollower).not.toHaveBeenCalled();
    });

    it('!game analyze says it is not available', async () => {
        await gameHandler.execute({ channel: '#as:parfaitfair', user, args: ['analyze'], logger });
        expect(enqueueMessage).toHaveBeenCalledWith('#as:parfaitfair', '!game analyze is not available on AltStream.', { replyToId: 'm1' });
        expect(fetchStreamThumbnail).not.toHaveBeenCalled();
    });
});

describe('getCurrentGameInfo on AltStream', () => {
    it('answers from the stream context without Helix', async () => {
        expect(await getCurrentGameInfo('as:parfaitfair')).toEqual({ gameName: 'Stardew Valley', streamTitle: 'Cozy games', viewerCount: 12 });
        expect(getLiveStreams).not.toHaveBeenCalled();
        expect(getChannelInformation).not.toHaveBeenCalled();
    });

    it('reports Unknown for a channel with no stream state', async () => {
        expect(await getCurrentGameInfo('as:otherchan')).toBeNull();
        getContextManager().getStreamContextSnapshot.mockReturnValueOnce({ game: 'N/A', title: null, viewerCount: undefined });
        expect(await getCurrentGameInfo('as:otherchan')).toEqual({ gameName: 'Unknown', streamTitle: 'Unknown', viewerCount: 0 });
    });
});
