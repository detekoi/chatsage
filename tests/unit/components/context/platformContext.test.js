// tests/unit/components/context/platformContext.test.js
//
// Channel state for a Twitch channel 'foo' and an AltStream channel 'as:foo' stays separate,
// the Helix stream poller never sees the AltStream channel, and a platform that reports live
// state explicitly can be live with no game.

jest.mock('../../../../src/lib/logger.js');
jest.mock('../../../../src/components/twitch/helixClient.js');
jest.mock('../../../../src/components/context/summarizer.js');
jest.mock('../../../../src/components/context/languageStorage.js');
jest.mock('../../../../src/components/context/translationStorage.js');
jest.mock('../../../../src/lib/geminiEmoteDescriber.js');
jest.mock('../../../../src/components/memory/memoryExtractor.js', () => ({
    captureMemories: jest.fn(),
}));

import {
    initializeContextManager,
    getContextManager,
    clearStreamContext,
} from '../../../../src/components/context/contextManager.js';
import { isStreamLive, getStreamGame } from '../../../../src/components/context/liveStatus.js';
import { getUsersByLogin } from '../../../../src/components/twitch/helixClient.js';
import { loadAllChannelLanguages } from '../../../../src/components/context/languageStorage.js';
import { loadAllUserTranslations, saveUserTranslation } from '../../../../src/components/context/translationStorage.js';
import { getEmoteContextString } from '../../../../src/lib/geminiEmoteDescriber.js';

describe('context state across platforms', () => {
    let manager;

    beforeAll(async () => {
        loadAllChannelLanguages.mockResolvedValue(new Map());
        loadAllUserTranslations.mockResolvedValue([]);
        saveUserTranslation.mockResolvedValue(true);
        getEmoteContextString.mockResolvedValue(null);
        await initializeContextManager([{ name: 'foo', twitchUserId: '111' }, 'as:foo']);
        manager = getContextManager();
    });

    beforeEach(() => {
        getUsersByLogin.mockReset().mockResolvedValue([{ id: '999', description: '' }]);
    });

    it('keeps chat history and user state apart', async () => {
        await manager.addMessage('foo', 'bob', 'hello from twitch', {});
        await manager.addMessage('as:foo', 'bob', 'hello from altstream', {});
        manager.enableUserTranslation('as:foo', 'as:u_5', 'bob', 'german');

        const states = manager.getAllChannelStates();
        expect(states.get('foo').chatHistory.map(m => m.message)).toEqual(['hello from twitch']);
        expect(states.get('as:foo').chatHistory.map(m => m.message)).toEqual(['hello from altstream']);
        expect(manager.getUserTranslationState('as:foo', 'as:u_5')?.isTranslating).toBe(true);
        expect(manager.getUserTranslationState('foo', 'as:u_5')).toBeNull();
    });

    it('gives an AltStream channel no Twitch broadcaster ID and never asks Helix', async () => {
        expect(await manager.getBroadcasterId('as:foo')).toBeNull();
        expect(await manager.getBroadcasterId('foo')).toBe('111');
        expect(getUsersByLogin).not.toHaveBeenCalled();
    });

    it('leaves AltStream channels out of the Helix stream poll', async () => {
        const polled = await manager.getChannelsForPolling();
        expect(polled).toEqual([{ channelName: 'foo', broadcasterId: '111' }]);
        expect(getUsersByLogin).not.toHaveBeenCalled();
    });

    it('treats a channel with an explicit live flag as live without a game', () => {
        manager.updateStreamContext('as:foo', { game: null, title: 'Just chatting', isLive: true });
        expect(isStreamLive('as:foo')).toBe(true);
        expect(getStreamGame('as:foo')).toBeNull();

        // A later update that does not mention liveness keeps the flag.
        manager.updateStreamContext('as:foo', { game: null, title: 'New title' });
        expect(isStreamLive('as:foo')).toBe(true);

        clearStreamContext('as:foo');
        expect(isStreamLive('as:foo')).toBe(false);
        // Offline stays offline even if a title or game arrives while offline.
        manager.updateStreamContext('as:foo', { game: 'Chess', title: 'Soon' });
        expect(isStreamLive('as:foo')).toBe(false);
        manager.updateStreamContext('as:foo', { game: null, isLive: true });
        expect(isStreamLive('as:foo')).toBe(true);
    });

    it('keeps inferring Twitch liveness from the game', () => {
        manager.updateStreamContext('foo', { game: 'Celeste', title: 'run' });
        expect(manager.getContextForLLM('foo', 'system', 'x').streamIsLive).toBeNull();
        expect(isStreamLive('foo')).toBe(true);
        clearStreamContext('foo');
        expect(manager.getStreamContextSnapshot('foo').isLive).toBeNull();
        expect(isStreamLive('foo')).toBe(false);
    });
});
