// tests/unit/components/commands/handlers/soAltstream.test.js

jest.mock('../../../../../src/lib/logger.js');
jest.mock('../../../../../src/lib/ircSender.js');
jest.mock('../../../../../src/components/context/contextManager.js');
jest.mock('../../../../../src/components/twitch/helixClient.js', () => ({
    getUsersByLogin: jest.fn(),
    getUsersById: jest.fn(),
    getChannelInformation: jest.fn(),
    getLiveStreams: jest.fn(),
}));
jest.mock('../../../../../src/components/twitch/chatClient.js', () => ({ sendShoutout: jest.fn() }));
jest.mock('../../../../../src/components/altstream/altstreamClient.js', () => ({
    getUser: jest.fn(),
    sendShoutout: jest.fn(),
}));
jest.mock('../../../../../src/components/context/commandStateManager.js', () => ({
    getCommandOptions: jest.fn(),
    isCommandDisabled: jest.fn(),
}));
jest.mock('../../../../../src/components/llm/llmClient.js', () => ({ generateLiteContent: jest.fn() }));
jest.mock('../../../../../src/components/llm/gemini/prompts.js', () => ({
    buildBotInitiatedSystemInstruction: jest.fn(() => 'persona'),
}));
jest.mock('../../../../../src/components/llm/llmUtils.js', () => ({
    removeMarkdownAsterisks: jest.fn((text) => text),
}));
jest.mock('../../../../../src/components/llm/botResponseHandler.js', () => ({ sendBotResponse: jest.fn() }));

import soHandler, { buildShoutoutPrompt, shoutOutAltstreamRaider } from '../../../../../src/components/commands/handlers/so.js';
import { enqueueMessage } from '../../../../../src/lib/ircSender.js';
import { getContextManager } from '../../../../../src/components/context/contextManager.js';
import { getUsersByLogin } from '../../../../../src/components/twitch/helixClient.js';
import { sendShoutout as sendTwitchShoutout } from '../../../../../src/components/twitch/chatClient.js';
import { getUser, sendShoutout } from '../../../../../src/components/altstream/altstreamClient.js';
import { getCommandOptions, isCommandDisabled } from '../../../../../src/components/context/commandStateManager.js';
import { generateLiteContent } from '../../../../../src/components/llm/llmClient.js';
import { sendBotResponse } from '../../../../../src/components/llm/botResponseHandler.js';

const TARGET = { id: 'uuid-9', displayName: 'Bob', channelName: 'bob', pronouns: 'he/him', currentGame: { name: 'Celeste' } };
const logger = { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() };

function context(args = ['@bob']) {
    return {
        channel: '#as:parfaitfair',
        user: { username: 'modperson', 'display-name': 'ModPerson', id: 'm1' },
        args,
        message: `!so ${args.join(' ')}`,
        logger,
    };
}

beforeEach(() => {
    enqueueMessage.mockResolvedValue();
    sendBotResponse.mockResolvedValue();
    getContextManager.mockReturnValue({ getBotLanguage: () => null });
    getCommandOptions.mockReturnValue({});
    isCommandDisabled.mockReturnValue(false);
    getUser.mockResolvedValue(TARGET);
    sendShoutout.mockResolvedValue({ success: true, status: 200 });
    generateLiteContent.mockResolvedValue('Bob is climbing Celeste. Go cheer him on!');
});

describe('!so on AltStream', () => {
    it('looks the streamer up on AltStream, posts the line with the AltStream link and sends the native shoutout', async () => {
        await soHandler.execute(context());

        expect(getUser).toHaveBeenCalledWith('bob', { channelName: 'as:parfaitfair' });
        expect(sendShoutout).toHaveBeenCalledWith('as:parfaitfair', 'bob');
        expect(sendBotResponse).toHaveBeenCalledWith('#as:parfaitfair', 'Bob is climbing Celeste. Go cheer him on! https://altstream.online/bob', { skipTranslation: false });
        expect(getUsersByLogin).not.toHaveBeenCalled();
        expect(sendTwitchShoutout).not.toHaveBeenCalled();

        const prompt = generateLiteContent.mock.calls[0][0];
        expect(prompt).toContain('another AltStream streamer');
        expect(prompt).toContain('Game: Celeste');
        expect(prompt).toContain('Pronouns: he/him/his');
        expect(prompt).not.toContain('Live right now');
        expect(prompt).not.toContain('Twitch');
    });

    it('accepts an AltStream login longer than Twitch allows', async () => {
        const longLogin = 'a'.repeat(30);
        getUser.mockResolvedValue({ ...TARGET, channelName: longLogin });
        await soHandler.execute(context([longLogin]));
        expect(getUser).toHaveBeenCalledWith(longLogin, expect.any(Object));
    });

    it('says the user was not found when AltStream does not know them', async () => {
        getUser.mockResolvedValue(null);
        await soHandler.execute(context(['nobody']));
        expect(enqueueMessage).toHaveBeenCalledWith('#as:parfaitfair', 'User "nobody" not found.');
        expect(sendShoutout).not.toHaveBeenCalled();
    });

    it('uses the fixed line when there is no game, and skips the native shoutout when it is off', async () => {
        getUser.mockResolvedValue({ ...TARGET, currentGame: null });
        getCommandOptions.mockReturnValue({ twitchShoutout: false });
        await soHandler.execute(context());
        expect(generateLiteContent).not.toHaveBeenCalled();
        expect(enqueueMessage).toHaveBeenCalledWith('#as:parfaitfair', 'Go check out Bob: https://altstream.online/bob');
        expect(sendShoutout).not.toHaveBeenCalled();
    });

    it('still posts the line when AltStream refuses the native shoutout (cooldown)', async () => {
        sendShoutout.mockResolvedValue({ success: false, status: 429 });
        await soHandler.execute(context());
        expect(sendBotResponse).toHaveBeenCalled();
    });
});

describe('AltStream raid shoutout', () => {
    it('shouts out the raider when raidShoutout is on', async () => {
        getCommandOptions.mockReturnValue({ raidShoutout: true });
        expect(await shoutOutAltstreamRaider('as:parfaitfair', 'bob', logger)).toBe(true);
        expect(sendShoutout).toHaveBeenCalledWith('as:parfaitfair', 'bob');
    });

    it('does nothing when raidShoutout is off, !so is disabled, or the raider is the channel', async () => {
        expect(await shoutOutAltstreamRaider('as:parfaitfair', 'bob', logger)).toBe(false);
        getCommandOptions.mockReturnValue({ raidShoutout: true });
        isCommandDisabled.mockReturnValue(true);
        expect(await shoutOutAltstreamRaider('as:parfaitfair', 'bob', logger)).toBe(false);
        isCommandDisabled.mockReturnValue(false);
        expect(await shoutOutAltstreamRaider('as:parfaitfair', 'parfaitfair', logger)).toBe(false);
        expect(await shoutOutAltstreamRaider('twitchchan', 'bob', logger)).toBe(false);
        expect(getUser).not.toHaveBeenCalled();
    });
});

describe('buildShoutoutPrompt for Twitch', () => {
    it('keeps the Twitch wording when no platform is given', () => {
        const prompt = buildShoutoutPrompt({ displayName: 'Idzuna', isLive: true, game: 'Hollow Knight', title: '', tags: [], bio: '', pronouns: null, language: null });
        expect(prompt).toContain('recommends another Twitch streamer');
        expect(prompt).toContain('The facts below come from Twitch');
        expect(prompt).toContain('Live right now: yes');
        expect(prompt).toContain('Playing now: Hollow Knight');
    });
});
