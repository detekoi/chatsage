import logger from './logger.js';
import { sendMessage as helixSendMessage, sendAnnouncement as helixSendAnnouncement } from '../components/twitch/chatClient.js';
import { translateText, SAME_LANGUAGE } from './translationUtils.js';
import { getContextManager } from '../components/context/contextManager.js';
import { summarizeText } from '../components/llm/llmClient.js';
import { scrubSlop, summaryStyleOptions } from './deslop.js';
import { PLATFORM_ALTSTREAM, PLATFORM_TWITCH, channelSupports, platformOf } from './platform.js';
import { sendChatMessage as altstreamSendMessage } from '../components/altstream/altstreamClient.js';

// --- Module State ---
// Twitch queue. AltStream has its own queue below, so a slow or rate-limited
// AltStream API never holds up Twitch messages, and the other way round.
const messageQueue = [];
let isSending = false;
let queueIntervalId = null;

const altstreamQueue = [];
let isSendingAltstream = false;
// AltStream allows 60 requests a minute per IP for everything the bot does, so
// chat sends are spaced to leave room for lookups, shoutouts and redemptions.
const ALTSTREAM_SEND_INTERVAL_MS = 1100;

// Minimum delay between sending messages (in milliseconds)
const SEND_INTERVAL_MS = 300; // Helix API has higher rate limits than IRC
// Twitch IRC message limit is 500 characters
const MAX_IRC_MESSAGE_LENGTH = 500;
// Target length for summaries (should be less than MAX_IRC_MESSAGE_LENGTH)
const SUMMARY_TARGET_LENGTH = 400;


// --- Internal Helper ---
/**
 * Utility function for async sleep
 * @param {number} ms Milliseconds to sleep
 */
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Intelligently truncates text to fit within the specified length,
 * preserving word boundaries and handling UTF-8 characters properly.
 * @param {string} text The text to truncate
 * @param {number} maxLength Maximum length including ellipsis
 * @returns {string} Truncated text with ellipsis if needed
 */
/**
 * Whether a value can be queued: a non-blank string.
 * @param {unknown} text
 * @returns {boolean}
 */
function _isSendableText(text) {
    return typeof text === 'string' && text.trim().length > 0;
}

function _intelligentTruncate(text, maxLength) {
    if (!text || typeof text !== 'string') {
        return '';
    }

    if (text.length <= maxLength) {
        return text;
    }

    const ellipsis = '...';
    const availableLength = maxLength - ellipsis.length;

    if (availableLength <= 0) {
        return ellipsis;
    }

    // First, ensure we don't cut in the middle of a UTF-8 character
    let truncated = text.substring(0, availableLength);

    // substring() slices UTF-16 code units, so it can land between the two halves of a surrogate
    // pair and leave a lone high surrogate at the end — an emoji cut in half.
    //
    // The previous check round-tripped through a UTF-8 Buffer and compared lengths, but Node
    // decodes a lone surrogate to U+FFFD, which is itself one code unit: the lengths matched, the
    // guard never fired, and a replacement character went out to chat. Test the last code unit
    // directly instead.
    if (/[\uD800-\uDBFF]$/.test(truncated)) {
        truncated = truncated.slice(0, -1);
    }

    // Now find the best break point to avoid cutting words

    // 1. Try to break at sentence endings
    const sentenceEndings = ['. ', '! ', '? '];
    let bestBreak = -1;
    let bestBreakScore = 0;

    for (const ending of sentenceEndings) {
        const lastIndex = truncated.lastIndexOf(ending);
        if (lastIndex > availableLength * 0.6) { // Don't go too far back
            const score = lastIndex + (ending.length * 10); // Prefer sentence endings
            if (score > bestBreakScore) {
                bestBreak = lastIndex + ending.length - 1; // Keep the punctuation
                bestBreakScore = score;
            }
        }
    }

    // 2. If no good sentence break, try comma or other punctuation
    if (bestBreak === -1) {
        const punctuationBreaks = [', ', '; ', ': ', ' - ', ' – '];
        for (const punct of punctuationBreaks) {
            const lastIndex = truncated.lastIndexOf(punct);
            if (lastIndex > availableLength * 0.7) {
                const score = lastIndex + punct.length;
                if (score > bestBreakScore) {
                    bestBreak = lastIndex;
                    bestBreakScore = score;
                }
            }
        }
    }

    // 3. Fall back to word boundaries (spaces)
    if (bestBreak === -1) {
        const lastSpace = truncated.lastIndexOf(' ');
        if (lastSpace > availableLength * 0.8) {
            bestBreak = lastSpace;
        }
    }

    // Apply the best break point we found
    if (bestBreak > 0) {
        truncated = text.substring(0, bestBreak).trim();
    }

    return truncated + ellipsis;
}

/**
 * Processes the message queue internally.
 */
async function _processMessageQueue() {
    if (isSending || messageQueue.length === 0) {
        return; // Already running or queue empty
    }

    isSending = true;
    logger.debug(`_processMessageQueue: starting processing, queueLength=${messageQueue.length}`);
    logger.debug(`Starting chat sender queue processing (length: ${messageQueue.length})`);

    while (messageQueue.length > 0) {
        const item = messageQueue.shift();
        const { channel, text, replyToId, type, color } = item;
        // The Helix senders below only reach Twitch channels; _queueItem routes the rest.
        const platform = platformOf(channel);
        if (platform !== PLATFORM_TWITCH) {
            logger.warn({ channel, platform, type }, 'Non-Twitch item on the Twitch queue; dropping it');
            continue;
        }
        logger.debug(`_processMessageQueue: processing ${type} - channel=${channel}, textLength=${text.length}`);
        logger.debug(`Sending queued ${type} to ${channel}: "${text.substring(0, 30)}..." (replyTo: ${replyToId || 'none'})`);
        try {
            let success = false;

            if (type === 'announcement') {
                // Try sending as announcement first
                success = await helixSendAnnouncement(channel, text, color || 'primary');
                if (!success) {
                    // Fallback to regular message if announcement fails
                    logger.warn({ channel, color }, 'Announcement failed, falling back to regular message');
                    const options = replyToId ? { replyToId } : {};
                    success = await helixSendMessage(channel, text, options);
                }
            } else {
                const options = replyToId ? { replyToId } : {};
                success = await helixSendMessage(channel, text, options);
            }

            if (success) {
                logger.debug(`_processMessageQueue: ${type} sent successfully via Helix`);
            } else {
                logger.warn({ channel, text: `"${text.substring(0, 30)}..."` }, `Helix send${type === 'announcement' ? 'Announcement' : 'Message'} returned false`);
            }
            await sleep(SEND_INTERVAL_MS);
        } catch (error) {
            logger.debug(`_processMessageQueue: error sending ${type} - ${error.message}`);
            logger.error({ err: error, channel, text: `"${text.substring(0, 30)}..."`, replyToId: replyToId || null, type }, 'Failed to send queued item via Helix.');
            await sleep(SEND_INTERVAL_MS);
        }
    }

    logger.debug(`_processMessageQueue: queue processing completed, setting isSending=false`);
    logger.debug('Chat sender queue processed.');
    isSending = false; // Always reset the flag when queue is empty
}


/**
 * Processes the AltStream queue. The AltStream API has no announcements, so every
 * item goes out as a chat message. altstreamClient waits out a 429 itself; this
 * queue only stalls AltStream sends while it does.
 */
async function _processAltstreamQueue() {
    if (isSendingAltstream || altstreamQueue.length === 0) return;
    isSendingAltstream = true;
    try {
        while (altstreamQueue.length > 0) {
            const { channel, text, replyToId, type } = altstreamQueue.shift();
            try {
                const result = await altstreamSendMessage(channel.substring(1), text, { replyToId });
                if (result.ok) {
                    logger.debug({ channel, type }, 'AltStream message sent');
                } else {
                    logger.warn({ channel, type, status: result.status ?? null, reason: result.reason ?? null }, 'AltStream message was not sent');
                }
            } catch (error) {
                logger.error({ channel, type, kind: error?.kind ?? null, status: error?.status ?? null }, 'Failed to send queued item to AltStream.');
            }
            await sleep(ALTSTREAM_SEND_INTERVAL_MS);
        }
    } finally {
        isSendingAltstream = false;
    }
}

/**
 * Puts an item on its platform's queue and starts that queue.
 * @param {{channel: string, text: string, replyToId: string|null, type: string, color?: string}} item
 * @returns {number} The queue's length after adding the item.
 */
function _queueItem(item) {
    if (platformOf(item.channel) === PLATFORM_ALTSTREAM) {
        altstreamQueue.push(item);
        if (!isSendingAltstream) {
            _processAltstreamQueue().catch(err => logger.error({ err }, 'Error in _processAltstreamQueue trigger'));
        }
        return altstreamQueue.length;
    }
    messageQueue.push(item);
    if (!isSending) {
        _processMessageQueue().catch(err => logger.error({ err }, "Error in _processMessageQueue trigger"));
    }
    return messageQueue.length;
}

// --- Public API ---

/**
 * Initializes the IRC Sender and starts the processing interval.
 */
function initializeIrcSender() {
    logger.info('Initializing Chat Sender (Helix API)...');
    if (queueIntervalId) return;

    // Start the queue processor, but allow the process to exit if this is the only handle.
    queueIntervalId = setInterval(_processMessageQueue, SEND_INTERVAL_MS);
    if (queueIntervalId.unref) {
        queueIntervalId.unref();
    }
}

/**
 * Translates a message if needed based on channel's bot language setting
 * @param {string} channelName Channel name without '#'
 * @param {string} text Original message text
 * @returns {Promise<string>} Translated text if needed, or original text
 */
async function _translateIfNeeded(channelName, text) {
    let contextManager;
    try {
        contextManager = getContextManager();
    } catch (e) {
        // Context manager not initialized yet (cold start) — skip translation
        return text;
    }
    if (!contextManager) return text;
    const botLanguage = contextManager.getBotLanguage(channelName);

    if (!botLanguage) {
        // No translation needed
        return text;
    }

    try {
        logger.debug(`Translating bot message to ${botLanguage} for channel ${channelName}`);
        const translatedText = await translateText(text, botLanguage);

        if (!translatedText || translatedText === SAME_LANGUAGE || (typeof translatedText === 'string' && translatedText.trim().length === 0)) {
            if (translatedText !== SAME_LANGUAGE) {
                logger.warn(`Translation to ${botLanguage} failed, using original text`);
            }
            return text;
        }

        logger.debug(`Successfully translated message to ${botLanguage}`);
        return translatedText;
    } catch (error) {
        logger.error({ err: error }, `Error translating message to ${botLanguage}`);
        return text; // Fall back to original text on error
    }
}

/**
 * Shared preprocessing pipeline: translate, summarize, and truncate text.
 * @param {string} channel Channel name with '#'.
 * @param {string} text Raw message text.
 * @param {boolean} skipTranslation If true, skips translation.
 * @param {boolean} skipLengthProcessing If true, skips summarization and truncation.
 * @param {string} label Log label ('Message' or 'Announcement') for observability.
 * @returns {Promise<string>} Processed text ready for queuing.
 */
async function _preprocessText(channel, text, skipTranslation, skipLengthProcessing, label = 'Message') {
    const channelName = channel.substring(1); // Remove # prefix
    let finalText = text;

    // Translate if needed (unless explicitly skipped)
    if (!skipTranslation) {
        finalText = await _translateIfNeeded(channelName, finalText);
    }

    // Handle length limits with summarization fallback (only if not already processed)
    if (!skipLengthProcessing && finalText.length > MAX_IRC_MESSAGE_LENGTH) {
        logger.info(`[IRC Sender] ${label} too long (${finalText.length} chars > ${MAX_IRC_MESSAGE_LENGTH}), attempting LLM summarization.`);

        try {
            // The summary is LLM-written whatever the source was, so a channel
            // with De-Slop on gets the style hint and the regex cleanup here.
            const styleOptions = summaryStyleOptions(channelName);
            const summary = await summarizeText(finalText, SUMMARY_TARGET_LENGTH, styleOptions);
            if (summary?.trim()) {
                const beforeLength = finalText.length;
                finalText = styleOptions.styleHint ? scrubSlop(summary.trim()) : summary.trim();
                // Hard clamp to target length to guarantee Twitch-safe length even if model slightly exceeds target
                if (finalText.length > SUMMARY_TARGET_LENGTH) {
                    logger.info(`[IRC Sender] Summary still too long (${finalText.length} > ${SUMMARY_TARGET_LENGTH}), applying intelligent truncation.`);
                    finalText = _intelligentTruncate(finalText, SUMMARY_TARGET_LENGTH);
                }
                logger.info(`[IRC Sender] LLM summarization successful: ${beforeLength} chars → ${finalText.length} chars`);
            } else {
                logger.warn(`[IRC Sender] LLM summarization failed. Falling back to intelligent truncation at ${MAX_IRC_MESSAGE_LENGTH} chars.`);
                finalText = _intelligentTruncate(finalText, MAX_IRC_MESSAGE_LENGTH);
                logger.info(`[IRC Sender] Intelligent truncation applied: final length ${finalText.length} chars`);
            }
        } catch (error) {
            logger.error({ err: error }, `[IRC Sender] Error during LLM summarization. Falling back to intelligent truncation.`);
            finalText = _intelligentTruncate(finalText, MAX_IRC_MESSAGE_LENGTH);
            logger.info(`[IRC Sender] Intelligent truncation applied after error: final length ${finalText.length} chars`);
        }

        // Final safety check in case summarization still produced too long text
        if (finalText.length > MAX_IRC_MESSAGE_LENGTH) {
            logger.warn(`[IRC Sender] ${label} STILL too long after processing (${finalText.length} chars), applying emergency truncation.`);
            finalText = _intelligentTruncate(finalText, MAX_IRC_MESSAGE_LENGTH);
            logger.info(`[IRC Sender] Emergency truncation complete: final length ${finalText.length} chars`);
        }
    } else if (skipLengthProcessing && finalText.length > MAX_IRC_MESSAGE_LENGTH) {
        // Emergency fallback: if length processing was skipped but message is still too long
        logger.warn(`[IRC Sender] ${label} marked as pre-processed but still too long (${finalText.length} chars). Applying emergency truncation.`);
        finalText = _intelligentTruncate(finalText, MAX_IRC_MESSAGE_LENGTH);
        logger.info(`[IRC Sender] Emergency truncation complete: final length ${finalText.length} chars`);
    } else if (!skipLengthProcessing) {
        logger.debug(`[IRC Sender] ${label} length OK (${finalText.length} chars ≤ ${MAX_IRC_MESSAGE_LENGTH}), no processing needed.`);
    }

    return finalText;
}

/**
 * Adds a message to the rate-limited send queue.
 * Translates the message if the channel has a language setting.
 * Summarizes message if it exceeds MAX_IRC_MESSAGE_LENGTH.
 * @param {string} channel Channel name with '#'.
 * @param {string} text Message text.
 * @param {object|boolean} [options={}] Optional params or legacy boolean for skipTranslation.
 * @param {string|null} [options.replyToId=null] The ID of the message to reply to.
 * @param {boolean} [options.skipTranslation=false] If true, skips translation.
 * @param {boolean} [options.skipLengthProcessing=false] If true, skips summarization and truncation (already handled).
 */
async function enqueueMessage(channel, text, options = {}) {
    if (!channel || !text || typeof channel !== 'string' || !_isSendableText(text)) {
        logger.warn({ channel, text }, 'Attempted to queue invalid message.');
        return;
    }

    let replyToId = null;
    let skipTranslation = false;
    let skipLengthProcessing = false;

    // Backward compatibility: third param can be boolean skipTranslation
    if (typeof options === 'boolean') {
        skipTranslation = options;
    } else if (options && typeof options === 'object') {
        replyToId = options.replyToId || null;
        skipTranslation = !!options.skipTranslation;
        skipLengthProcessing = !!options.skipLengthProcessing;
    }

    const finalText = await _preprocessText(channel, text, skipTranslation, skipLengthProcessing, 'Message');

    const queueSize = _queueItem({ channel, text: finalText, replyToId, type: 'message' });
    logger.info(`[IRC Sender] Message queued for ${channel}: ${finalText.length} chars. Queue size: ${queueSize}`);
}

/**
 * Clears the message queue (e.g., on shutdown).
 */
function clearMessageQueue() {
    logger.info(`Clearing chat message queue (${messageQueue.length} messages) and stopping processor.`);
    if (queueIntervalId) {
        clearInterval(queueIntervalId);
        queueIntervalId = null;
    }
    messageQueue.length = 0;
    altstreamQueue.length = 0;
}

/**
 * Waits for the message queue to be completely processed.
 * Useful for testing to ensure no async operations are pending.
 */
async function waitForQueueEmpty() {
    const maxWaitTime = 5000; // 5 seconds max wait (reduced for tests)
    const checkInterval = 50; // Check every 50ms
    let totalWaitTime = 0;

    logger.debug(`waitForQueueEmpty: isSending=${isSending}, queueLength=${messageQueue.length}`);

    while ((isSending || isSendingAltstream) && totalWaitTime < maxWaitTime) {
        await sleep(checkInterval);
        totalWaitTime += checkInterval;
        logger.debug(`waitForQueueEmpty: waiting... isSending=${isSending}, queueLength=${messageQueue.length}, totalWait=${totalWaitTime}`);
    }

    if (isSending || isSendingAltstream) {
        logger.warn(`Queue processing did not complete within ${maxWaitTime}ms, forcing completion`);
        isSending = false; // Force reset for tests
        isSendingAltstream = false;
    } else {
        logger.debug('Queue processing completed');
    }
}

/**
 * Adds an announcement to the rate-limited send queue.
 * Announcements appear with a colored highlight bar in Twitch chat.
 * If the announcement API call fails, falls back to a regular chat message.
 * @param {string} channel Channel name with '#'.
 * @param {string} text Announcement text.
 * @param {string} [color='primary'] Highlight color: 'blue', 'green', 'orange', 'purple', or 'primary'.
 * @param {object} [options={}] Optional params.
 * @param {boolean} [options.skipTranslation=false] If true, skips translation.
 * @param {boolean} [options.skipLengthProcessing=false] If true, skips summarization and truncation.
 */
async function enqueueAnnouncement(channel, text, color = 'primary', options = {}) {
    if (!channel || !text || typeof channel !== 'string' || !_isSendableText(text)) {
        logger.warn({ channel, text }, 'Attempted to queue invalid announcement.');
        return;
    }

    const skipTranslation = !!(options && options.skipTranslation);
    const skipLengthProcessing = !!(options && options.skipLengthProcessing);

    const finalText = await _preprocessText(channel, text, skipTranslation, skipLengthProcessing, 'Announcement');

    // A platform without announcements gets the same text as a normal message, which is what a
    // failed announcement falls back to anyway.
    const type = channelSupports(channel, 'announcements') ? 'announcement' : 'message';
    const queueSize = _queueItem({ channel, text: finalText, replyToId: null, type, color });
    logger.info(`[IRC Sender] Announcement queued for ${channel}: ${finalText.length} chars, color=${color}. Queue size: ${queueSize}`);
}

// Export the public functions
export {
    initializeIrcSender,
    enqueueMessage,
    enqueueAnnouncement,
    clearMessageQueue,
    waitForQueueEmpty,
};