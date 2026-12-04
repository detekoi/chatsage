// tests/unit/lib/twitchOnlyGuards.test.js
//
// Code that talks to Twitch skips AltStream ('as:') channels: the Helix chat sender, the ad
// poller and its Cloud Task, the stream thumbnail, the broadcaster token lookup, and alejo.io
// pronouns. The AltStream versions arrive with the AltStream adapter.

jest.mock('../../../src/lib/logger.js');
jest.mock('../../../src/components/twitch/chatClient.js', () => ({
    sendMessage: jest.fn(async () => true),
    sendAnnouncement: jest.fn(async () => true),
}));
jest.mock('../../../src/components/llm/llmClient.js', () => ({
    summarizeText: jest.fn(),
}));
jest.mock('../../../src/components/context/responseStyleStorage.js', () => ({
    isDeslopEnabled: jest.fn(() => false),
}));
jest.mock('../../../src/components/context/contextManager.js');
jest.mock('../../../src/components/context/autoChatStorage.js');
jest.mock('../../../src/components/autoChat/autoChatManager.js');
jest.mock('../../../src/components/context/liveStatus.js');
jest.mock('../../../src/lib/cloudTasks.js');
jest.mock('../../../src/lib/channelOwnership.js', () => ({
    ownsChannel: jest.fn(() => true),
}));
jest.mock('../../../src/components/twitch/channelManager.js', () => ({
    getChannelInfo: jest.fn(async () => null),
}));
jest.mock('../../../src/lib/secretManager.js', () => ({
    getSecretValue: jest.fn().mockResolvedValue('mock-token'),
    initializeSecretManager: jest.fn(),
}));
jest.mock('axios');

import axios from 'axios';
import { enqueueMessage, enqueueAnnouncement, clearMessageQueue, waitForQueueEmpty } from '../../../src/lib/ircSender.js';
import { sendMessage, sendAnnouncement } from '../../../src/components/twitch/chatClient.js';
import { getContextManager } from '../../../src/components/context/contextManager.js';
import { getChannelAutoChatConfig } from '../../../src/components/context/autoChatStorage.js';
import { notifyAdSoon } from '../../../src/components/autoChat/autoChatManager.js';
import { isStreamLive } from '../../../src/components/context/liveStatus.js';
import { handleAdNotificationTask, startAdSchedulePoller, stopAdSchedulePoller } from '../../../src/components/twitch/adSchedulePoller.js';
import { fetchStreamThumbnail } from '../../../src/components/twitch/streamImageCapture.js';
import { getBroadcasterAccessToken } from '../../../src/components/twitch/broadcasterTokenHelper.js';
import { getChannelInfo } from '../../../src/components/twitch/channelManager.js';
import { pronounService } from '../../../src/lib/pronounService.js';

beforeEach(() => {
    jest.clearAllMocks();
    getContextManager.mockReturnValue({ getBotLanguage: () => null, getAllChannelStates: () => new Map() });
});

describe('chat sender', () => {
    beforeEach(() => clearMessageQueue());
    afterEach(async () => {
        clearMessageQueue();
        await waitForQueueEmpty();
    });

    it('does not hand an AltStream message to the Helix sender', async () => {
        await enqueueMessage('#as:foo', 'hello altstream', { skipTranslation: true });
        await enqueueMessage('#foo', 'hello twitch', { skipTranslation: true });
        await waitForQueueEmpty();
        expect(sendMessage).toHaveBeenCalledTimes(1);
        expect(sendMessage).toHaveBeenCalledWith('#foo', 'hello twitch', {});
    });

    it('never sends an AltStream announcement through Helix', async () => {
        await enqueueAnnouncement('#as:foo', 'big news', 'green', { skipTranslation: true });
        await waitForQueueEmpty();
        expect(sendAnnouncement).not.toHaveBeenCalled();
        expect(sendMessage).not.toHaveBeenCalled();
    });

    it('still sends Twitch announcements', async () => {
        await enqueueAnnouncement('#foo', 'big news', 'green', { skipTranslation: true });
        await waitForQueueEmpty();
        expect(sendAnnouncement).toHaveBeenCalledWith('#foo', 'big news', 'green');
    });
});

describe('ad poller', () => {
    afterEach(() => stopAdSchedulePoller());

    it('drops an ad task for an AltStream channel before any lookup', async () => {
        const result = await handleAdNotificationTask({ channelName: 'as:foo', adAtMs: Date.now() + 120_000 });
        expect(result).toEqual({ sent: false, reason: 'unsupported-platform' });
        expect(getChannelAutoChatConfig).not.toHaveBeenCalled();
        expect(notifyAdSoon).not.toHaveBeenCalled();
    });

    it('skips AltStream channels on each tick', async () => {
        jest.useFakeTimers();
        try {
            const live = { streamContext: { game: 'Chess' } };
            getContextManager.mockReturnValue({
                getAllChannelStates: () => new Map([['as:foo', live]]),
                getBotLanguage: () => null,
            });
            isStreamLive.mockReturnValue(true);
            getChannelAutoChatConfig.mockResolvedValue({ mode: 'off', categories: { ads: true } });

            startAdSchedulePoller();
            await jest.advanceTimersByTimeAsync(60_000);

            expect(getChannelAutoChatConfig).not.toHaveBeenCalled();
            expect(axios.get).not.toHaveBeenCalled();
        } finally {
            stopAdSchedulePoller();
            jest.useRealTimers();
        }
    });
});

describe('other Twitch-only lookups', () => {
    it('fetches no Twitch thumbnail for an AltStream channel', async () => {
        expect(await fetchStreamThumbnail('as:foo')).toBeNull();
        expect(axios.get).not.toHaveBeenCalled();
    });

    it('looks up no broadcaster token for an AltStream channel', async () => {
        expect(await getBroadcasterAccessToken('as:foo')).toBeNull();
        expect(getChannelInfo).not.toHaveBeenCalled();
    });

    it('asks alejo.io about no AltStream chatter', async () => {
        const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, json: async () => ({ pronoun_id: 'sheher' }) });
        try {
            expect(await pronounService.getUserPronouns('as:bob')).toBeNull();
            expect(fetchSpy).not.toHaveBeenCalled();
        } finally {
            fetchSpy.mockRestore();
        }
    });
});
