import { botLoginFor } from './botIdentity.js';

// Chat messages run up to 500 characters; anything longer is clipped.
const MAX_REPLY_PARENT_CHARS = 500;

/**
 * Reads the message a chat message replies to from its tags.
 * AltStream sends the parent's ID and author but not its text, so this is null there.
 * @param {string} channelName - Channel name without '#'.
 * @param {object} tags - Tags of the replying message.
 * @returns {{displayName: string|null, text: string, isBot: boolean}|null}
 */
export function getReplyParent(channelName, tags) {
    const body = tags?.['reply-parent-msg-body'];
    const text = typeof body === 'string' ? body.trim() : '';
    if (!text) return null;
    const login = tags['reply-parent-user-login'] || null;
    const botLogin = botLoginFor(channelName);
    return {
        displayName: tags['reply-parent-display-name'] || login,
        text,
        isBot: Boolean(login && botLogin && login.toLowerCase() === botLogin)
    };
}

/**
 * Formats the message the user replied to so the model sees what "it" refers to.
 * @param {{displayName?: string, text?: string, isBot?: boolean}|null} replyParent
 * @returns {string|null}
 */
export function formatReplyParent(replyParent) {
    const text = typeof replyParent?.text === 'string' ? replyParent.text.trim() : '';
    if (!text) return null;
    const clipped = text.length > MAX_REPLY_PARENT_CHARS ? `${text.slice(0, MAX_REPLY_PARENT_CHARS - 1)}…` : text;
    const who = replyParent.isBot ? 'your earlier message' : `${replyParent.displayName || 'another user'}'s message`;
    return `[Replying to ${who}: "${clipped}"]`;
}

/**
 * Puts the replied-to message, if any, ahead of a command's query text.
 * @param {string} channelName - Channel name without '#'.
 * @param {object} tags - Tags of the replying message.
 * @param {string} query - The prompt text built from the command.
 * @returns {string}
 */
export function withReplyParent(channelName, tags, query) {
    const line = formatReplyParent(getReplyParent(channelName, tags));
    return line ? `${line}\n${query}` : query;
}

/**
 * Twitch starts a reply's text with "@<parent name> ", which hides a command behind it.
 * Returns the command without that mention, and every other message unchanged: an
 * "@user !ask" that is not a reply, and a reply that is not a command.
 * @param {string} message - The raw chat message.
 * @param {object} tags - Tags of the message.
 * @returns {string}
 */
export function unwrapReplyCommand(message, tags) {
    if (typeof message !== 'string') return message;
    const trimmed = message.trimStart();
    for (const name of [tags?.['reply-parent-display-name'], tags?.['reply-parent-user-login']]) {
        if (!name) continue;
        const prefix = `@${name}`.toLowerCase();
        if (!trimmed.toLowerCase().startsWith(prefix)) continue;
        const rest = trimmed.slice(prefix.length);
        if (/^\s+!/.test(rest)) return rest.trimStart();
    }
    return message;
}
