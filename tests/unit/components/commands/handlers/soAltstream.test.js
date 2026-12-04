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
    getChannel: jest.fn(),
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
import { getChannel, getUser, sendShoutout } from '../../../../../src/components/altstream/altstreamClient.js';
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
    getChannel.mockResolvedValue(null);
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

    it('puts the bio, title, tags and live state from the channel profile in the prompt', async () => {
        getChannel.mockResolvedValue({ bio: 'Speedruns and cozy chats.', isLive: true, title: 'Any% attempts', game: '', tags: ['speedrun', 'cozy'] });
        await soHandler.execute(context());

        expect(getChannel).toHaveBeenCalledWith('bob', { channelName: 'as:parfaitfair' });
        const prompt = generateLiteContent.mock.calls[0][0];
        expect(prompt).toContain('Channel bio: Speedruns and cozy chats.');
        expect(prompt).toContain('Stream title: Any% attempts');
        expect(prompt).toContain('Channel tags: speedrun, cozy');
        expect(prompt).toContain('Live right now: yes');
        expect(prompt).toContain('Playing now: Celeste');
        expect(prompt).not.toContain('Twitch');
    });

    it('writes the AI line from a bio alone and takes the game from the profile when the user lookup has none', async () => {
        getUser.mockResolvedValue({ ...TARGET, currentGame: null });
        getChannel.mockResolvedValue({ bio: 'Gay mountain lion', isLive: false, title: '', game: 'Hades', tags: [] });
        await soHandler.execute(context());

        const prompt = generateLiteContent.mock.calls[0][0];
        expect(prompt).toContain('Channel bio: Gay mountain lion');
        expect(prompt).toContain('Live right now: no');
        expect(prompt).toContain('Last played: Hades');
        expect(sendBotResponse).toHaveBeenCalled();

        generateLiteContent.mockClear();
        getChannel.mockResolvedValue({ bio: 'Gay mountain lion', isLive: null, title: '', game: '', tags: [] });
        await soHandler.execute(context());
        expect(generateLiteContent.mock.calls[0][0]).not.toContain('Live right now');
    });

    it('uses the fixed line when the profile has no bio, title, tags or game', async () => {
        getUser.mockResolvedValue({ ...TARGET, currentGame: null });
        getChannel.mockResolvedValue({ bio: '', isLive: false, title: '', game: '', tags: [] });
        await soHandler.execute(context());
        expect(generateLiteContent).not.toHaveBeenCalled();
        expect(enqueueMessage).toHaveBeenCalledWith('#as:parfaitfair', 'Go check out Bob: https://altstream.online/bob');
    });

    it('uses the live fixed line when the AI line fails and the streamer is live', async () => {
        generateLiteContent.mockResolvedValue('');
        getChannel.mockResolvedValue({ bio: '', isLive: true, title: '', game: '', tags: [] });
        await soHandler.execute(context());
        expect(enqueueMessage).toHaveBeenCalledWith('#as:parfaitfair', "Go show Bob some love! They're live right now playing Celeste: https://altstream.online/bob");
    });

    it('behaves as before when the channel profile is unavailable', async () => {
        getChannel.mockResolvedValue(null);
        await soHandler.execute(context());
        const prompt = generateLiteContent.mock.calls[0][0];
        expect(prompt).toContain('Game: Celeste');
        expect(prompt).not.toContain('Channel bio');
        expect(prompt).not.toContain('Stream title');
        expect(prompt).not.toContain('Live right now');

        generateLiteContent.mockClear();
        getUser.mockResolvedValue({ ...TARGET, currentGame: null });
        await soHandler.execute(context());
        expect(generateLiteContent).not.toHaveBeenCalled();
        expect(enqueueMessage).toHaveBeenCalledWith('#as:parfaitfair', 'Go check out Bob: https://altstream.online/bob');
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

    it('gives the raider\'s bio to the prompt facts', async () => {
        getCommandOptions.mockReturnValue({ raidShoutout: true });
        getChannel.mockResolvedValue({ bio: 'Speedruns and cozy chats.', isLive: true, title: '', game: '', tags: [] });
        expect(await shoutOutAltstreamRaider('as:parfaitfair', 'bob', logger)).toBe(true);
        expect(getChannel).toHaveBeenCalledWith('bob', { channelName: 'as:parfaitfair' });
        expect(generateLiteContent.mock.calls[0][0]).toContain('Channel bio: Speedruns and cozy chats.');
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
