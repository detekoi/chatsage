// tests/unit/components/twitch/eventsubAltstreamDispatch.test.js
// The channel inbox carries Twitch and AltStream events. The owner's inbox handler sends an
// AltStream payload (it names its platform) to the AltStream processor; a Twitch payload is
// handled as before.
import { handleForwardedNotification } from '../../../../src/components/twitch/eventsub.js';
import { handleForwardedAltstreamEvent } from '../../../../src/components/altstream/webhook.js';
import { handleChatMessage } from '../../../../src/handlers/chatMessageHandler.js';
import { isChannelActive } from '../../../../src/components/twitch/channelManager.js';

jest.mock('../../../../src/components/context/contextManager.js');
jest.mock('../../../../src/components/twitch/helixClient.js');
jest.mock('../../../../src/lib/logger.js');
jest.mock('../../../../src/lib/ircSender.js');
jest.mock('../../../../src/services/LifecycleManager.js');
jest.mock('../../../../src/components/twitch/channelManager.js');
jest.mock('../../../../src/components/autoChat/autoChatManager.js');
jest.mock('../../../../src/handlers/chatMessageHandler.js');
jest.mock('../../../../src/components/altstream/webhook.js', () => ({
    handleForwardedAltstreamEvent: jest.fn(async () => {}),
}));

describe('handleForwardedNotification', () => {
    it('hands an AltStream payload to the AltStream processor', async () => {
        const envelope = { id: 'as:chan:message:1', platform: 'altstream', type: 'message', channel: { login: 'chan' }, event: {} };
        await handleForwardedNotification(envelope, 'as:chan:message:1');
        expect(handleForwardedAltstreamEvent).toHaveBeenCalledWith(envelope, 'as:chan:message:1');
        expect(handleChatMessage).not.toHaveBeenCalled();
    });

    it('keeps handling Twitch payloads itself', async () => {
        isChannelActive.mockResolvedValue(true);
        const notification = {
            subscription: { type: 'channel.chat.message' },
            event: {
                broadcaster_user_id: '111',
                broadcaster_user_login: 'parfaitfair',
                chatter_user_id: '999',
                chatter_user_login: 'viewer',
                chatter_user_name: 'Viewer',
                message_id: 'tw-1',
                message: { text: 'hi', fragments: [] },
                badges: [],
            },
        };
        await handleForwardedNotification(notification, 'tw-1');
        expect(handleForwardedAltstreamEvent).not.toHaveBeenCalled();
        expect(handleChatMessage).toHaveBeenCalledWith('#parfaitfair', expect.objectContaining({ username: 'viewer' }), 'hi');
    });
});
