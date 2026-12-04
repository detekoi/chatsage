// tests/unit/components/altstream/eventToTags.test.js
import events from '../../../fixtures/altstream/events.json';
import { altstreamEventToTags, eventText, isBotAuthor, isFirstMessage } from '../../../../src/components/altstream/eventToTags.js';
import { hasPermissionLevel, isPrivilegedUser } from '../../../../src/lib/permissions.js';

describe('altstreamEventToTags', () => {
    it('maps a live message event to the chat tags shape', () => {
        const tags = altstreamEventToTags(events.message);
        expect(tags).toMatchObject({
            username: 'viewerone',
            'display-name': 'ViewerOne',
            'user-id': 'as:6f1c2a9e-3b4d-4c5e-8f70-1a2b3c4d5e6f',
            id: '347728344',
            'message-id': '347728344',
            color: '#38bdf8',
            badges: {},
            mod: false,
            subscriber: false,
            vip: false,
            'message-type': 'chat',
            'tmi-sent-ts': '1796345756619',
        });
        expect(tags['reply-parent-msg-id']).toBeUndefined();
        expect(tags['first-msg']).toBeUndefined();
        expect(eventText(events.message)).toBe('hello chat');
    });

    it('maps a reply to the reply-parent tags, without parent text', () => {
        const tags = altstreamEventToTags(events.reply);
        expect(tags['reply-parent-msg-id']).toBe('347728344');
        expect(tags['reply-parent-user-login']).toBe('viewerone');
        expect(tags['reply-parent-display-name']).toBe('ViewerOne');
        expect(tags['reply-parent-msg-body']).toBeUndefined();
    });

    it('takes moderator and subscriber from roles, and never VIP', () => {
        const tags = altstreamEventToTags(events.reply);
        expect(tags.mod).toBe(true);
        expect(tags.subscriber).toBe(true);
        expect(tags.vip).toBe(false);
        expect(tags.badges).toEqual({ moderator: '1', subscriber: '1' });
    });

    it('marks the broadcaster from roles', () => {
        const tags = altstreamEventToTags(events.broadcasterMessage);
        expect(tags.badges.broadcaster).toBe('1');
        expect(tags.mod).toBe(true);
    });

    it('skips bot messages, the channel bot included', () => {
        expect(isBotAuthor(events.botMessage)).toBe(true);
        expect(altstreamEventToTags(events.botMessage)).toBeNull();
        expect(altstreamEventToTags({ ...events.message, source: 'bot' })).toBeNull();
    });

    it('skips events with no usable author', () => {
        expect(altstreamEventToTags({ ...events.message, author: undefined })).toBeNull();
        expect(altstreamEventToTags({ ...events.message, author: { ...events.message.author, channelName: 'bad name!' } })).toBeNull();
        expect(altstreamEventToTags(null)).toBeNull();
    });

    it('sets first-msg only when the event carries the flag', () => {
        expect(isFirstMessage(events.message)).toBe(false);
        expect(altstreamEventToTags({ ...events.message, isFirstMessage: true })['first-msg']).toBe('1');
        const nested = { ...events.message, message: { ...events.message.message, isFirstMessage: true } };
        expect(isFirstMessage(nested)).toBe(true);
    });
});

describe('permissions with AltStream tags', () => {
    const channel = 'as:parfaitfair';

    it('gives a viewer everyone only', () => {
        const tags = altstreamEventToTags(events.message);
        expect(isPrivilegedUser(tags, channel)).toBe(false);
        expect(hasPermissionLevel('everyone', tags, channel)).toBe(true);
        expect(hasPermissionLevel('subscriber', tags, channel)).toBe(false);
        expect(hasPermissionLevel('vip', tags, channel)).toBe(false);
    });

    it('gives a moderator moderator rights but not broadcaster', () => {
        const tags = altstreamEventToTags(events.reply);
        expect(isPrivilegedUser(tags, channel)).toBe(true);
        expect(hasPermissionLevel('moderator', tags, channel)).toBe(true);
        expect(hasPermissionLevel('broadcaster', tags, channel)).toBe(false);
    });

    it('recognizes the broadcaster by role and by login against the qualified channel name', () => {
        expect(hasPermissionLevel('broadcaster', altstreamEventToTags(events.broadcasterMessage), channel)).toBe(true);
        const noRole = altstreamEventToTags({
            ...events.broadcasterMessage,
            author: { ...events.broadcasterMessage.author, roles: { isBot: false } },
        });
        expect(hasPermissionLevel('broadcaster', noRole, channel)).toBe(true);
        // The same login is not the broadcaster of another channel.
        expect(hasPermissionLevel('broadcaster', noRole, 'as:someoneelse')).toBe(false);
    });

    it('keeps the Twitch broadcaster check unchanged', () => {
        expect(hasPermissionLevel('broadcaster', { username: 'chan', badges: {} }, 'chan')).toBe(true);
        expect(hasPermissionLevel('broadcaster', { username: 'other', badges: {} }, 'chan')).toBe(false);
    });
});
