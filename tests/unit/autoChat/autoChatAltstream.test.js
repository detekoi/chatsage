// tests/unit/autoChat/autoChatAltstream.test.js
// AltStream tips, shop purchases and first messages go through the auto-chat celebration
// path and its channel settings.
import {
    notifyFirstChatter,
    notifyRaid,
    notifyShopPurchase,
    notifyStreamSeenLive,
    notifyTip,
    _getRuntime,
} from '../../../src/components/autoChat/autoChatManager.js';
import { getContextManager } from '../../../src/components/context/contextManager.js';
import { getChannelAutoChatConfig } from '../../../src/components/context/autoChatStorage.js';
import { enqueueAnnouncement, enqueueMessage } from '../../../src/lib/ircSender.js';
import { buildContextPrompt, generateStandardResponse, generateSearchResponse } from '../../../src/components/llm/llmClient.js';
import { getChannelInformation } from '../../../src/components/twitch/helixClient.js';

jest.mock('../../../src/lib/logger.js');
jest.mock('../../../src/lib/ircSender.js');
jest.mock('../../../src/components/context/contextManager.js');
jest.mock('../../../src/components/llm/llmClient.js');
jest.mock('../../../src/components/context/autoChatStorage.js');
jest.mock('../../../src/components/llm/llmUtils.js', () => ({ removeMarkdownAsterisks: jest.fn(t => t) }));
jest.mock('../../../src/components/twitch/streamImageCapture.js');
jest.mock('../../../src/components/llm/geminiImageClient.js');
jest.mock('../../../src/components/twitch/helixClient.js');

const CHANNEL = 'as:parfaitfair';

beforeEach(() => {
    getContextManager.mockReturnValue({ getContextForLLM: jest.fn(() => ({ channelName: CHANNEL })), getBotLanguage: () => null });
    getChannelAutoChatConfig.mockResolvedValue({ mode: 'low', categories: { subscriptions: true, greetings: true, raids: true } });
    buildContextPrompt.mockReturnValue('context prompt');
    generateStandardResponse.mockResolvedValue('Thank you!');
    generateSearchResponse.mockResolvedValue(null);
});

describe('AltStream celebrations', () => {
    it('thanks a tipper by name with the amount', async () => {
        await notifyTip(CHANNEL, 'GenerousOne', 5, 'USD');
        expect(generateStandardResponse).toHaveBeenCalledWith('context prompt',
            expect.stringContaining('GenerousOne just sent a tip of 5 USD.'), { channelName: CHANNEL });
        expect(enqueueAnnouncement).toHaveBeenCalledWith('#as:parfaitfair', 'Thank you!', 'green');
    });

    it('handles a tip with no name or amount', async () => {
        await notifyTip(CHANNEL, null, null, null);
        expect(generateStandardResponse.mock.calls[0][1]).toMatch(/^A viewer just sent a tip\./);
    });

    it('thanks a tipper and a buyer when the channel has no context yet', async () => {
        getContextManager.mockReturnValue({ getContextForLLM: jest.fn(() => null), getBotLanguage: () => null });
        await notifyTip(CHANNEL, 'GenerousOne', 5, 'USD');
        await notifyShopPurchase(CHANNEL, 'Sticker pack');
        expect(buildContextPrompt).toHaveBeenCalledTimes(2);
        expect(buildContextPrompt).toHaveBeenCalledWith({ channelName: CHANNEL });
        expect(enqueueAnnouncement).toHaveBeenCalledTimes(2);
    });

    it('thanks a shop purchase without naming the buyer', async () => {
        await notifyShopPurchase(CHANNEL, 'Sticker pack');
        const prompt = generateStandardResponse.mock.calls[0][1];
        expect(prompt).toContain('"Sticker pack"');
        expect(prompt).toContain('Do NOT reveal');
    });

    it('follows the subscriptions switch for tips and shop purchases', async () => {
        getChannelAutoChatConfig.mockResolvedValue({ mode: 'low', categories: { subscriptions: false } });
        await notifyTip(CHANNEL, 'GenerousOne', 5, 'USD');
        await notifyShopPurchase(CHANNEL, 'Sticker pack');
        expect(generateStandardResponse).not.toHaveBeenCalled();
        expect(enqueueAnnouncement).not.toHaveBeenCalled();
    });

    it('celebrates an AltStream raid without a Helix lookup', async () => {
        await notifyRaid(CHANNEL, 'RaiderPerson', 23, null);
        expect(getChannelInformation).not.toHaveBeenCalled();
        expect(generateStandardResponse.mock.calls[0][1]).toContain('A raid just arrived from RaiderPerson with 23 viewers.');
    });
});

describe('first-chatter welcome', () => {
    it('welcomes when greetings are on and auto-chat is on', async () => {
        await notifyFirstChatter(CHANNEL, 'ViewerOne');
        expect(enqueueMessage).toHaveBeenCalledWith('#as:parfaitfair', "Welcome to chat, @ViewerOne! Glad you're here.");
    });

    it('stays quiet when greetings or auto-chat are off', async () => {
        getChannelAutoChatConfig.mockResolvedValueOnce({ mode: 'low', categories: { greetings: false } });
        await notifyFirstChatter(CHANNEL, 'ViewerOne');
        getChannelAutoChatConfig.mockResolvedValueOnce({ mode: 'off', categories: { greetings: true } });
        await notifyFirstChatter(CHANNEL, 'ViewerOne');
        expect(enqueueMessage).not.toHaveBeenCalled();
    });
});

describe('notifyStreamSeenLive', () => {
    it('marks the start greeting as done', () => {
        notifyStreamSeenLive(CHANNEL);
        expect(_getRuntime().get(CHANNEL).greetedOnStart).toBe(true);
    });
});
