import config from '../config/index.js';
import logger from '../lib/logger.js';
import { startStreamInfoPolling, stopStreamInfoPolling } from '../components/twitch/streamInfoPoller.js';
import { startAutoChatManager, stopAutoChatManager } from '../components/autoChat/autoChatManager.js';
import { startTimerManager, stopTimerManager } from '../components/timers/timerManager.js';
import { startTimedGamesManager, stopTimedGamesManager } from '../components/timedGames/timedGamesManager.js';
import { startAdSchedulePoller, stopAdSchedulePoller } from '../components/twitch/adSchedulePoller.js';
import { getHelixClient } from '../components/twitch/helixClient.js';
import { getContextManager } from '../components/context/contextManager.js';
import { listenForChannelChanges } from '../components/twitch/channelManager.js';
import { onPersonaChanges } from '../components/context/personaStorage.js';
import { onResponseStyleChanges } from '../components/context/responseStyleStorage.js';
import { onChannelLanguageChanges } from '../components/context/languageStorage.js';
import { listenForConfigChanges as listenForTriviaConfigChanges } from '../components/trivia/triviaStorage.js';
import { listenForConfigChanges as listenForGeoConfigChanges } from '../components/geo/geoStorage.js';
import { listenForRiddleConfigChanges } from '../components/riddle/riddleStorage.js';
import { getTriviaGameManager } from '../components/trivia/triviaGameManager.js';
import { getGeoGameManager } from '../components/geo/geoGameManager.js';
import { getRiddleGameManager } from '../components/riddle/riddleGameManager.js';
import { resetChatSession } from '../components/llm/llmClient.js';
import { getActiveChannels, getChannelNameForBroadcasterId } from '../lib/allowList.js';
import * as sharedChatManager from '../components/twitch/sharedChatManager.js';
import { startChannelOwnership, onOwnershipChange, getOwnedBroadcasterIds } from '../lib/channelOwnership.js';
import { startInbox, stopInbox, stopAllInboxes } from '../lib/channelInbox.js';
import { isStreamLive } from '../components/context/liveStatus.js';

class LifecycleManager {
    constructor() {
        this.activeStreams = new Set();
        this.isMonitoring = false;
        this.streamInfoIntervalId = null;
        this.channelChangeListener = null;
        this.personaChangeListener = null;
        this.responseStyleChangeListener = null;
        this.languageChangeListener = null;
        this.gameConfigListeners = [];
        this.ownershipListener = null;
        this._instance = null;
    }

    static getInstance() {
        if (!LifecycleManager._instance) {
            LifecycleManager._instance = new LifecycleManager();
        }
        return LifecycleManager._instance;
    }

    /**
     * Starts the "Observer" layer: Pollers, Context, etc.
     * This should run immediately on startup.
     */
    async startMonitoring() {
        if (this.isMonitoring) {
            logger.warn('LifecycleManager: Monitoring already started.');
            return;
        }

        logger.info('LifecycleManager: Starting monitoring layer...');

        try {
            const helixClient = getHelixClient();
            const contextManager = getContextManager();

            // 1. Start Stream Info Poller
            logger.info('LifecycleManager: Starting stream info polling...');
            this.streamInfoIntervalId = await startStreamInfoPolling(
                config.twitch.channels,
                config.app.streamInfoFetchIntervalMs,
                helixClient,
                contextManager,
                this // Pass the lifecycle manager instance to receive stream status updates
            );

            // 1b. Claim channels. Runs after the first stream poll so live
            // channels are known, and before the managers below so their first
            // ticks already see which channels this instance owns. An owned
            // channel's inbox receives webhooks other instances forward to it.
            logger.info('LifecycleManager: Starting channel ownership...');
            const { handleForwardedNotification } = await import('../components/twitch/eventsub.js');
            this.ownershipListener = onOwnershipChange(({ type, broadcasterId }) => {
                if (type === 'acquired') {
                    startInbox(broadcasterId, handleForwardedNotification);
                } else {
                    stopInbox(broadcasterId);
                }
            });
            // A webhook that waited out the ownership-ready timeout can claim a
            // channel before the listener above existed.
            for (const broadcasterId of getOwnedBroadcasterIds()) {
                startInbox(broadcasterId, handleForwardedNotification);
            }
            await startChannelOwnership({
                getCandidates: getActiveChannels,
                isChannelLive: isStreamLive,
            });

            // 2. Start Auto Chat Manager
            logger.info('LifecycleManager: Starting Auto-Chat Manager...');
            await startAutoChatManager();

            // 2b. Start Timer Manager (timed messages)
            logger.info('LifecycleManager: Starting Timer Manager...');
            await startTimerManager();

            // 2c. Start Timed Games Manager (games started on a timer)
            logger.info('LifecycleManager: Starting Timed Games Manager...');
            await startTimedGamesManager();

            // 3. Start Ad Schedule Poller
            logger.info('LifecycleManager: Starting Ad Schedule Poller...');
            await startAdSchedulePoller();

            // 4. Setup Firestore Listener for channel changes
            logger.info('LifecycleManager: Setting up Firestore channel listener...');
            // listenForChannelChanges now manages EventSub subscriptions, no IRC client needed
            this.channelChangeListener = listenForChannelChanges();

            // 5. Setup Firestore Listener for persona changes
            logger.info('LifecycleManager: Setting up Firestore persona listener...');
            // The chat session bakes the system instruction in at construction,
            // so a change to anything composed into it has to invalidate every
            // session built from it.
            const resetSessionsForBroadcaster = (twitchUserId) => {
                const channelName = getChannelNameForBroadcasterId(twitchUserId);
                if (channelName) {
                    resetChatSession(channelName);
                }

                // A shared session blends several channels' settings, so one change
                // can invalidate more than one session. Sessions are few; scan them all.
                for (const [sessionId, session] of sharedChatManager.getAllSessions()) {
                    const participates = session.participants?.some(
                        p => String(p.broadcaster_user_id) === String(twitchUserId)
                    );
                    if (participates) {
                        resetChatSession(sessionId);
                    }
                }

                return channelName;
            };

            this.personaChangeListener = onPersonaChanges(({ twitchUserId }) => {
                const channelName = resetSessionsForBroadcaster(twitchUserId);
                logger.info({ twitchUserId, channelName }, 'LifecycleManager: Persona changed, chat sessions reset');
            });

            // 5b. Setup Firestore Listener for response style (De-Slop) changes
            logger.info('LifecycleManager: Setting up Firestore response style listener...');
            this.responseStyleChangeListener = onResponseStyleChanges(({ twitchUserId, deslop }) => {
                const channelName = resetSessionsForBroadcaster(twitchUserId);
                logger.info({ twitchUserId, channelName, deslop }, 'LifecycleManager: Response style changed, chat sessions reset');
            });

            // 6. Setup Firestore Listener for bot language changes
            logger.info('LifecycleManager: Setting up Firestore language listener...');
            this.languageChangeListener = onChannelLanguageChanges(({ channelName, language }) => {
                // `!botlang` already updates memory before it writes, so this listener exists for
                // the dashboard, which writes Firestore and nothing else. Re-applying the bot's
                // own write is a no-op.
                if (!contextManager.applyStoredBotLanguage(channelName, language)) return;

                // The chat session bakes the response language into its system instruction, so a
                // changed language has to invalidate it the same way a changed persona does.
                resetChatSession(channelName);
                logger.info({ channelName, language: language ?? null }, 'LifecycleManager: Bot language changed, chat session reset');
            });

            // 7. Setup Firestore Listeners for game config changes. Each game manager
            // caches a channel's config from its first game on, and the dashboard
            // writes Firestore and nothing else.
            logger.info('LifecycleManager: Setting up Firestore game config listeners...');
            this.gameConfigListeners = [
                listenForTriviaConfigChanges((channelName, storedConfig) =>
                    getTriviaGameManager().applyExternalConfig(channelName, storedConfig)),
                listenForGeoConfigChanges((channelName, storedConfig) =>
                    getGeoGameManager().applyExternalConfig(channelName, storedConfig)),
                listenForRiddleConfigChanges((channelName, storedConfig) =>
                    getRiddleGameManager().applyExternalConfig(channelName, storedConfig)),
            ];

            this.isMonitoring = true;
            logger.info('LifecycleManager: Monitoring layer started successfully.');

            // Initial check for active streams from the poller's first run
            await this.initializeActiveStreamsFromPoller();

        } catch (error) {
            logger.error({ err: error }, 'LifecycleManager: Failed to start monitoring layer.');
            throw error;
        }
    }

    /**
     * Stops the monitoring layer: unsubscribes Firestore listeners, stops pollers and managers.
     */
    stopMonitoring() {
        if (!this.isMonitoring) {
            logger.debug('LifecycleManager: Monitoring is not running.');
            return;
        }

        logger.info('LifecycleManager: Stopping monitoring layer...');

        // 0. Unsubscribe Firestore game config listeners
        for (const unsubscribe of this.gameConfigListeners || []) {
            try {
                unsubscribe();
            } catch (err) {
                logger.error({ err }, 'LifecycleManager: Error unsubscribing game config listener');
            }
        }
        this.gameConfigListeners = [];

        // 1. Unsubscribe Firestore language listener
        if (typeof this.languageChangeListener === 'function') {
            try {
                this.languageChangeListener();
            } catch (err) {
                logger.error({ err }, 'LifecycleManager: Error unsubscribing language listener');
            }
            this.languageChangeListener = null;
        }

        // 2. Unsubscribe Firestore persona listener
        if (typeof this.personaChangeListener === 'function') {
            try {
                this.personaChangeListener();
            } catch (err) {
                logger.error({ err }, 'LifecycleManager: Error unsubscribing persona listener');
            }
            this.personaChangeListener = null;
        }

        // 2b. Unsubscribe Firestore response style listener
        if (typeof this.responseStyleChangeListener === 'function') {
            try {
                this.responseStyleChangeListener();
            } catch (err) {
                logger.error({ err }, 'LifecycleManager: Error unsubscribing response style listener');
            }
            this.responseStyleChangeListener = null;
        }

        // 3. Unsubscribe Firestore channel listener
        if (typeof this.channelChangeListener === 'function') {
            try {
                this.channelChangeListener();
            } catch (err) {
                logger.error({ err }, 'LifecycleManager: Error unsubscribing channel listener');
            }
            this.channelChangeListener = null;
        }

        // 3b. Stop consuming forwarded events. Leases are released separately
        // (stopChannelOwnership) because that needs to await Firestore.
        if (typeof this.ownershipListener === 'function') {
            this.ownershipListener();
            this.ownershipListener = null;
        }
        stopAllInboxes();

        // 4. Stop Stream Info Poller
        try {
            stopStreamInfoPolling();
            this.streamInfoIntervalId = null;
        } catch (err) {
            logger.error({ err }, 'LifecycleManager: Error stopping stream info polling');
        }

        // 5. Stop Ad Schedule Poller
        try {
            stopAdSchedulePoller();
        } catch (err) {
            logger.error({ err }, 'LifecycleManager: Error stopping ad schedule poller');
        }

        // 6. Stop Timer Manager
        try {
            stopTimerManager();
        } catch (err) {
            logger.error({ err }, 'LifecycleManager: Error stopping timer manager');
        }

        // 6b. Stop Timed Games Manager
        try {
            stopTimedGamesManager();
        } catch (err) {
            logger.error({ err }, 'LifecycleManager: Error stopping timed games manager');
        }

        // 7. Stop Auto Chat Manager
        try {
            stopAutoChatManager();
        } catch (err) {
            logger.error({ err }, 'LifecycleManager: Error stopping auto chat manager');
        }

        this.activeStreams.clear();
        this.isMonitoring = false;
        logger.info('LifecycleManager: Monitoring layer stopped successfully.');
    }

    /**
     * Populates activeStreams based on the initial poll results.
     */
    async initializeActiveStreamsFromPoller() {
        const contextManager = getContextManager();
        const channelStates = contextManager.getAllChannelStates();
        let foundLive = 0;

        for (const [channelName] of channelStates) {
            const streamContext = contextManager.getStreamContextSnapshot(channelName);
            // A platform that reports live state explicitly is taken at its word (a live
            // AltStream channel can have no game). Otherwise a stream is live if startedAt is
            // set (not null) and game is not 'N/A'; both conditions ensure we're checking
            // current live status, not stale data.
            const isLive = streamContext && (typeof streamContext.isLive === 'boolean'
                ? streamContext.isLive
                : streamContext.startedAt !== null &&
                    streamContext.startedAt !== 'N/A' &&
                    streamContext.game !== 'N/A' &&
                    streamContext.game !== null);

            if (isLive) {
                const login = String(channelName).toLowerCase();
                this.activeStreams.add(login);
                foundLive++;
                logger.debug(`LifecycleManager: Detected live stream: ${login} (game: ${streamContext.game}, started: ${streamContext.startedAt})`);
            }
        }

        logger.info(`LifecycleManager: Found ${foundLive} already-live streams from poller.`);
        await this.reassessConnectionState();
    }

    /**
     * Called by EventSub or Poller when a stream goes online/offline.
     * @param {string} channel - Channel name (login)
     * @param {boolean} isLive - True if online, false if offline
     */
    async onStreamStatusChange(channel, isLive) {
        const login = channel.toLowerCase();
        const wasLive = this.activeStreams.has(login);

        if (isLive) {
            this.activeStreams.add(login);
            if (!wasLive) logger.info(`LifecycleManager: Stream ${login} went ONLINE.`);
        } else {
            this.activeStreams.delete(login);
            if (wasLive) logger.info(`LifecycleManager: Stream ${login} went OFFLINE.`);
        }

        await this.reassessConnectionState();
    }

    /**
     * No longer manages IRC connection state.
     * EventSub webhooks handle chat reception, so no connection management needed.
     * This method is kept for backward compatibility but is now a no-op.
     */
    async reassessConnectionState() {
        // With EventSub, we don't need to manage IRC connections.
        // Active stream tracking still happens via onStreamStatusChange
        // for context management and autochat purposes.
        logger.debug(`LifecycleManager: reassessConnectionState called (no-op with EventSub). Active streams: ${this.activeStreams.size}`);
    }

    /**
     * No longer needed with EventSub - was for joining IRC channels.
     * Kept as no-op for backward compatibility.
     */
    async ensureJoinedToActiveStreams() {
        // No-op: EventSub subscriptions are managed by channelManager/twitchSubs
    }

    getActiveStreams() {
        return Array.from(this.activeStreams);
    }

    // Helper to get the singleton instance easily
    static get() {
        return LifecycleManager.getInstance();
    }
}

export default LifecycleManager;
