// src/components/altstream/eventToTags.js
// Turns an AltStream chat event (type "message" or "reply") into the tags shape
// that handleChatMessage and the command processor already read for Twitch
// (see twitch/eventSubToTags.js).
//
// Roles come from author.roles, which AltStream computes for the channel:
// broadcaster and moderator map to the mod badges, channelSubscriber to the
// subscriber badge. AltStream has no VIPs. author.badges is display data only.

import { PLATFORM_ALTSTREAM, isValidLogin, withPlatform } from '../../lib/platform.js';

/**
 * Whether a chat event comes from a bot, the channel's own bot included.
 * Bot messages are never handled.
 * @param {object} event
 * @returns {boolean}
 */
export function isBotAuthor(event) {
    return event?.author?.roles?.isBot === true || event?.source === 'bot';
}

/**
 * The first-message flag, if AltStream sends one. Not seen in v2 events so far.
 * @param {object} event
 * @returns {boolean}
 */
export function isFirstMessage(event) {
    return event?.isFirstMessage === true || event?.message?.isFirstMessage === true;
}

/**
 * The chat text of an AltStream message event.
 * @param {object} event
 * @returns {string}
 */
export function eventText(event) {
    const text = event?.message?.text;
    return typeof text === 'string' ? text : '';
}

/**
 * Converts an AltStream message or reply event to IRC-style tags.
 * @param {object} event - The raw AltStream event (envelope.event).
 * @returns {object|null} Tags, or null for an event that is not a chatter's message
 *   (a bot, a system notice, or no usable author).
 */
export function altstreamEventToTags(event) {
    if (!event || typeof event !== 'object' || isBotAuthor(event)) return null;
    const author = event.author;
    if (!author || typeof author !== 'object') return null;

    const login = typeof author.channelName === 'string' ? author.channelName.trim().toLowerCase() : '';
    if (!isValidLogin(PLATFORM_ALTSTREAM, login)) return null;

    const roles = author.roles && typeof author.roles === 'object' ? author.roles : {};
    const messageId = event.message?.id ?? event.id;
    const authorId = author.id !== undefined && author.id !== null && String(author.id).trim()
        ? withPlatform(PLATFORM_ALTSTREAM, String(author.id).trim())
        : null;

    const tags = {
        username: login,
        'display-name': typeof author.displayName === 'string' && author.displayName ? author.displayName : login,
        'user-id': authorId,

        id: messageId !== undefined && messageId !== null ? String(messageId) : undefined,
        'message-id': messageId !== undefined && messageId !== null ? String(messageId) : undefined,

        color: typeof author.color === 'string' ? author.color : null,

        badges: {},
        'badge-info': {},
        mod: false,
        subscriber: false,
        vip: false,
        bits: null,
        'message-type': 'chat',
        fragments: null,
    };

    if (roles.broadcaster === true) {
        tags.badges.broadcaster = '1';
        tags.mod = true;
    }
    if (roles.moderator === true) {
        tags.badges.moderator = '1';
        tags.mod = true;
    }
    if (roles.channelSubscriber === true) {
        tags.badges.subscriber = '1';
        tags.subscriber = true;
    }

    if (Number.isFinite(event.sentAt)) {
        tags['tmi-sent-ts'] = String(event.sentAt);
    }

    // AltStream sends the parent's ID and author, not its text.
    const reply = event.reply;
    if (reply && typeof reply === 'object' && reply.messageId !== undefined && reply.messageId !== null) {
        tags['reply-parent-msg-id'] = String(reply.messageId);
        const parentLogin = typeof reply.messageAuthorChannelName === 'string'
            ? reply.messageAuthorChannelName.trim().toLowerCase()
            : '';
        if (parentLogin) tags['reply-parent-user-login'] = parentLogin;
        if (typeof reply.messageAuthorDisplayName === 'string' && reply.messageAuthorDisplayName) {
            tags['reply-parent-display-name'] = reply.messageAuthorDisplayName;
        }
    }

    if (isFirstMessage(event)) {
        tags['first-msg'] = '1';
    }

    return tags;
}
