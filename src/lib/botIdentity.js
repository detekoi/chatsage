// src/lib/botIdentity.js
//
// The bot's own login in a channel, so handlers can skip the bot's messages,
// spot @mentions of it, and refuse to act on themselves. Each platform has its
// own bot account, so the answer depends on the channel's platform.

import config from '../config/index.js';
import { PLATFORM_TWITCH, platformOf } from './platform.js';
import { getCachedBotName } from '../components/altstream/credentials.js';

/**
 * The bot's lowercase login in a channel's chat (bare, without a platform prefix).
 * @param {string} channelName - Channel name, with or without '#'.
 * @returns {string} The login, or '' when it is not known for the channel's platform.
 */
export function botLoginFor(channelName) {
    if (platformOf(channelName) === PLATFORM_TWITCH) {
        return String(config.twitch?.username || '').toLowerCase();
    }
    // On AltStream each channel has its own bot account; its name is stored with the
    // channel's bot token. The webhook loads the token before it handles an event, so
    // the name is cached by the time a handler asks. Unknown, nothing matches as the bot.
    return getCachedBotName(channelName);
}

/**
 * Whether a chat login is the bot itself in that channel.
 * @param {string} channelName - Channel name, with or without '#'.
 * @param {string} login - The chatter's login (bare).
 * @returns {boolean}
 */
export function isBotUser(channelName, login) {
    const bot = botLoginFor(channelName);
    return !!bot && String(login || '').toLowerCase() === bot;
}
