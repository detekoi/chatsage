// src/components/commands/handlers/followage.js
import { getChannelFollower, getUsersByLogin } from '../../twitch/helixClient.js';
import { getBroadcasterAccessToken } from '../../twitch/broadcasterTokenHelper.js';
import { getContextManager } from '../../context/contextManager.js';
import { formatFollowAge } from '../../customCommands/variableParser.js';
import config from '../../../config/index.js';
import { sendLocalized } from '../../../lib/localizedMessage.js';
import { channelSupports, platformDisplayName, platformOf } from '../../../lib/platform.js';

/**
 * Handler for the !followage command.
 * Shows how long a user has been following the channel.
 * 
 * Usage: !followage            → Check your own follow age
 *        !followage <username> → Check another user's follow age
 */
async function execute(context) {
    const { channel, user, args, logger } = context;
    const channelName = channel.substring(1); // Remove '#'
    // Follow dates come from Helix; other platforms have no follow data.
    if (!channelSupports(channelName, 'followage')) {
        const platform = platformDisplayName(platformOf(channelName));
        logger.debug({ channel: channelName, platform }, '[FollowageCommand] Not supported on this platform');
        await sendLocalized(channel, 'cmd.commandProcessor.NotAvailableOnPlatform', { command: 'followage', platform },
            `!followage is not available on ${platform}.`);
        return;
    }
    const displayName = user['display-name'] || user.username;

    // Determine which user to check
    let targetUsername = user.username;
    if (args.length > 0) {
        targetUsername = args[0].toLowerCase().replace(/^@/, '');
    }

    try {
        // Get the broadcaster's access token
        const broadcasterToken = await getBroadcasterAccessToken(channelName);
        if (!broadcasterToken) {
            await sendLocalized(channel, 'cmd.followage.SorryFollowageDataCurrently', {}, `Sorry, followage data is currently unavailable. The broadcaster may need to re-authenticate.`);
            return;
        }

        // Get the broadcaster's user ID
        const contextManager = getContextManager();
        const broadcasterId = await contextManager.getBroadcasterId(channelName);
        if (!broadcasterId) {
            await sendLocalized(channel, 'cmd.followage.SorryCouldnTDetermine', {}, `Sorry, couldn't determine the broadcaster ID.`);
            return;
        }

        // Get the target user's user ID
        const users = await getUsersByLogin([targetUsername]);
        if (!users || users.length === 0) {
            await sendLocalized(channel, 'cmd.followage.UserNotFound', { targetUsername }, `User "${targetUsername}" not found.`);
            return;
        }
        const targetUserId = users[0].id;
        const targetDisplayName = users[0].display_name || targetUsername;

        // Check follow status
        const followData = await getChannelFollower(
            broadcasterId,
            targetUserId,
            broadcasterToken.accessToken,
            config.twitch.clientId,
        );

        if (followData) {
            const duration = formatFollowAge(followData.followed_at, contextManager.getBotLanguage(channelName));
            if (targetUsername === user.username) {
                await sendLocalized(channel, 'cmd.followage.HaveBeenFollowing', { displayName, p2: channelName, duration }, `${displayName}, you have been following ${channelName} for ${duration}!`);
            } else {
                await sendLocalized(channel, 'cmd.followage.HasBeenFollowing', { targetDisplayName, p2: channelName, duration }, `${targetDisplayName} has been following ${channelName} for ${duration}!`);
            }
        } else {
            if (targetUsername === user.username) {
                await sendLocalized(channel, 'cmd.followage.AreNotFollowing', { displayName, p2: channelName }, `${displayName}, you are not following ${channelName}.`);
            } else {
                await sendLocalized(channel, 'cmd.followage.NotFollowing', { targetDisplayName, p2: channelName }, `${targetDisplayName} is not following ${channelName}.`);
            }
        }
    } catch (error) {
        logger.error({
            err: error,
            channel: channelName,
            user: targetUsername,
        }, '[FollowageCommand] Error checking followage');
        await sendLocalized(channel, 'cmd.followage.SorryThereWasError', {}, `Sorry, there was an error checking followage. Please try again later.`);
    }
}

export default {
    execute,
    permission: 'everyone',
    description: 'Check how long you or another user has been following the channel',
};
