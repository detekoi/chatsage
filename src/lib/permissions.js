// Centralized role checks — single source of truth.
// Accepts both EventSub (boolean flags, variable badge ids) and IRC (string '0'/'1') tag formats.
// AltStream chat arrives as the same tags (altstream/eventToTags.js): broadcaster and
// moderator badges from its roles, subscriber from channelSubscriber, and no VIPs.
import logger from './logger.js';
import { stripPlatform } from './platform.js';

// Shared role computation used by both exported functions.
function _resolveRoles(tags, channelName) {
    const isMod = tags.mod === '1' || tags.mod === true
        || !!tags.badges?.moderator
        || !!tags.badges?.lead_moderator;
    // channelName is 'as:<login>' on AltStream; tags.username is always the bare login.
    const isBroadcaster = !!tags.badges?.broadcaster || (!!tags.username && tags.username === stripPlatform(channelName));
    const isVip = tags.vip === '1' || tags.vip === true || !!tags.badges?.vip;
    const isSub = tags.subscriber === '1' || tags.subscriber === true || !!tags.badges?.subscriber;
    return { isMod, isBroadcaster, isVip, isSub };
}

// Returns true if the user is a moderator (including lead mod) or the broadcaster.
export function isPrivilegedUser(tags, channelName) {
    const { isMod, isBroadcaster } = _resolveRoles(tags, channelName);
    return isMod || isBroadcaster;
}

// Checks whether a user meets a required permission level.
// Hierarchy: broadcaster > moderator > vip > subscriber > everyone.
// Unrecognized levels are denied and logged as a warning.
export function hasPermissionLevel(permission, tags, channelName) {
    if (!permission || permission === 'everyone') return true;

    const { isMod, isBroadcaster, isVip, isSub } = _resolveRoles(tags, channelName);

    switch (permission) {
        case 'broadcaster': return isBroadcaster;
        case 'moderator': return isMod || isBroadcaster;
        case 'vip': return isVip || isMod || isBroadcaster;
        case 'subscriber': return isSub || isVip || isMod || isBroadcaster;
        default:
            logger.warn({ permission, user: tags.username }, 'Unrecognized permission level — denying access');
            return false;
    }
}
