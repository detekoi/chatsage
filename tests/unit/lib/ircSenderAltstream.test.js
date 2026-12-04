// tests/unit/lib/ircSenderAltstream.test.js
//
// AltStream messages go out through altstreamClient on their own queue, so a slow or
// rate-limited AltStream never holds up Twitch, and Twitch messages never reach AltStream.

jest.mock('../../../src/lib/logger.js');
jest.mock('../../../src/components/twitch/chatClient.js', () => ({
    sendMessage: jest.fn(async () => true),
    sendAnnouncement: jest.fn(async () => true),
}));
jest.mock('../../../src/components/altstream/altstreamClient.js', () => ({
    sendChatMessage: jest.fn(async () => ({ ok: true, status: 201 })),
}));
jest.mock('../../../src/components/llm/llmClient.js', () => ({ summarizeText: jest.fn() }));
jest.mock('../../../src/components/context/responseStyleStorage.js', () => ({ isDeslopEnabled: jest.fn(() => false) }));
jest.mock('../../../src/components/context/contextManager.js');

import { enqueueMessage, enqueueAnnouncement, clearMessageQueue, waitForQueueEmpty } from '../../../src/lib/ircSender.js';
import { sendMessage, sendAnnouncement } from '../../../src/components/twitch/chatClient.js';
import { sendChatMessage } from '../../../src/components/altstream/altstreamClient.js';
import { getContextManager } from '../../../src/components/context/contextManager.js';

beforeEach(() => {
    clearMessageQueue();
    getContextManager.mockReturnValue({ getBotLanguage: () => null });
});

afterEach(async () => {
    clearMessageQueue();
    await waitForQueueEmpty();
});

describe('AltStream sender', () => {
    it('sends AltStream messages through altstreamClient with the reply ID, never through Helix', async () => {
        await enqueueMessage('#as:parfaitfair', 'hello altstream', { skipTranslation: true, replyToId: '347728344' });
        await waitForQueueEmpty();

        expect(sendChatMessage).toHaveBeenCalledWith('as:parfaitfair', 'hello altstream', { replyToId: '347728344' });
        expect(sendMessage).not.toHaveBeenCalled();
    });

    it('sends an AltStream announcement as a normal message', async () => {
        await enqueueAnnouncement('#as:parfaitfair', 'big news', 'green', { skipTranslation: true });
        await waitForQueueEmpty();

        expect(sendChatMessage).toHaveBeenCalledWith('as:parfaitfair', 'big news', { replyToId: null });
        expect(sendAnnouncement).not.toHaveBeenCalled();
    });

    it('keeps sending Twitch messages while AltStream is stuck', async () => {
        let release;
        sendChatMessage.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve({ ok: true }); }));

        await enqueueMessage('#as:parfaitfair', 'stuck on altstream', { skipTranslation: true });
        await enqueueMessage('#twitchchan', 'twitch goes out', { skipTranslation: true });

        // Give the Twitch queue a moment: it must not wait for AltStream.
        await new Promise(resolve => setTimeout(resolve, 50));
        expect(sendMessage).toHaveBeenCalledWith('#twitchchan', 'twitch goes out', {});
        expect(sendChatMessage).toHaveBeenCalledTimes(1);

        release();
        await waitForQueueEmpty();
    });

    it('logs and moves on when AltStream refuses or throws', async () => {
        sendChatMessage
            .mockRejectedValueOnce(Object.assign(new Error('rate'), { kind: 'rate_limited', status: 429 }))
            .mockResolvedValueOnce({ ok: false, reason: 'no_token' });

        await enqueueMessage('#as:parfaitfair', 'first', { skipTranslation: true });
        await enqueueMessage('#as:parfaitfair', 'second', { skipTranslation: true });
        await waitForQueueEmpty();

        expect(sendChatMessage).toHaveBeenCalledTimes(2);
    });

    it('caps a long AltStream message at 500 characters like Twitch', async () => {
        await enqueueMessage('#as:parfaitfair', 'word '.repeat(150), { skipTranslation: true, skipLengthProcessing: true });
        await waitForQueueEmpty();
        expect(sendChatMessage.mock.calls[0][1].length).toBeLessThanOrEqual(500);
    });
});
