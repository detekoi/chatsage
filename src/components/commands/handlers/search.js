import logger from '../../../lib/logger.js';
import { escapeRegExp } from '../../../lib/regexUtils.js';
// Import context manager and prompt builder
import { getContextManager } from '../../context/contextManager.js';
import { buildContextPrompt, summarizeText, generateSearchResponse } from '../../llm/llmClient.js';
import { removeMarkdownAsterisks, recordBotExchange } from '../../llm/llmUtils.js';
import { applyDeslop, summaryStyleOptions } from '../../../lib/deslop.js';
import { enqueueMessage } from '../../../lib/ircSender.js';
import { logConversation } from '../../llm/conversationStorage.js';
import { getEmoteImageParts } from '../../../lib/geminiEmoteDescriber.js';
import { withReplyParent } from '../../../lib/replyParent.js';
import { sendLocalized } from '../../../lib/localizedMessage.js';

// Define IRC message length limit (be conservative)
const MAX_IRC_MESSAGE_LENGTH = 450;
// Target length for summaries (should be less than MAX_IRC_MESSAGE_LENGTH)
const SUMMARY_TARGET_LENGTH = 400;

/**
 * Handler for the !search command.
 * Uses a one-shot generateSearchResponse call with the web search tool
 * to always fetch real-time web results.
 */
const searchHandler = {
    name: 'search',
    description: 'Searches the web for information on a topic.',
    usage: '!search <your query>',
    permission: 'everyone', // Or restrict if desired (e.g., 'subscriber')
    execute: async (context) => {
        const { channel, user, args } = context;
        const userQuery = args.join(' ').trim();
        const channelName = channel.substring(1); // Remove #
        const userName = user['display-name'] || user.username; // Get username for replies
        const replyToId = user?.id || user?.['message-id'] || null;
        const contextManager = getContextManager(); // Get context manager

        if (!userQuery) {
            await sendLocalized(channel, 'cmd.search.PleaseProvideSomethingSearch', {}, `Please provide something to search for. Usage: !search <your query>`, { replyToId });
            return;
        }

        logger.info(`Executing !search command for ${userName} in ${channel} with query: "${userQuery}"`);

        try {
            // 1. Get Context
            const llmContext = contextManager.getContextForLLM(channelName, userName, `searching for: ${userQuery}`); // Get context object
            if (!llmContext) {
                logger.warn(`[${channelName}] Could not get context for !search command from user ${userName}.`);
                await sendLocalized(channel, 'cmd.search.SorryICouldnT', {}, `Sorry, I couldn't retrieve the current context to perform the search.`, { replyToId });
                return;
            }
            const contextPrompt = buildContextPrompt(llmContext); // Build context string

            // Fetch emote images for direct multimodal LLM input
            const emoteImageParts = await getEmoteImageParts(user);

            // 2. Use one-shot generateSearchResponse with web search
            // A reply's parent message says what "this" refers to
            const searchQuery = withReplyParent(channelName, user, `${userName} is asking: "${userQuery}"`);
            const initialResponseText = await generateSearchResponse(contextPrompt, searchQuery, { emoteImageParts, channelName });

            if (!initialResponseText || initialResponseText.trim().length === 0) {
                logger.warn(`LLM returned no result for search query: "${userQuery}"`);
                await sendLocalized(channel, 'cmd.search.SorryICouldnT2', { userQuery }, `Sorry, I couldn't find information about "${userQuery}" right now.`, { replyToId });
                return; // Exit if no initial response
            }

            // 3. Format the initial reply and check length (prefix simplified)
            let finalReplyText = initialResponseText;
            // Strip mistaken @mentions of the user if present
            finalReplyText = finalReplyText.replace(new RegExp(`^@?${escapeRegExp(userName.toLowerCase())}[,:]?\\s*`, 'i'), '').trim();
            // Remove markdown asterisks
            finalReplyText = applyDeslop(channelName, removeMarkdownAsterisks(finalReplyText));

            if (finalReplyText.length > MAX_IRC_MESSAGE_LENGTH) {
                logger.info(`Initial search response too long (${finalReplyText.length} chars). Attempting summarization.`);

                const summary = await summarizeText(finalReplyText, SUMMARY_TARGET_LENGTH, summaryStyleOptions(channelName));

                if (summary && summary.trim().length > 0) {
                    finalReplyText = applyDeslop(channelName, summary);
                    logger.info(`Summarization successful (${finalReplyText.length} chars).`);
                } else {
                    logger.warn(`Summarization failed for query: "${userQuery}". Falling back to intelligent truncation.`);
                    const availableLength = MAX_IRC_MESSAGE_LENGTH - 3;

                    if (availableLength > 0) {
                        let truncated = initialResponseText.substring(0, availableLength);

                        // Try to find sentence endings first
                        const sentenceEndRegex = /[.!?][^.!?]*$/;
                        const sentenceMatch = truncated.match(sentenceEndRegex);

                        if (sentenceMatch) {
                            const endIndex = availableLength - sentenceMatch[0].length + 1;
                            truncated = initialResponseText.substring(0, endIndex > 0 ? endIndex : 0);
                        } else {
                            // Try to find a comma or other natural break
                            const commaBreakRegex = /,[^,]*$/;
                            const commaMatch = truncated.match(commaBreakRegex);

                            if (commaMatch) {
                                const endIndex = availableLength - commaMatch[0].length + 1;
                                truncated = initialResponseText.substring(0, endIndex > 0 ? endIndex : 0);
                            } else {
                                // Find the last space to avoid cutting off mid-word
                                const lastSpaceIndex = truncated.lastIndexOf(' ');
                                if (lastSpaceIndex > availableLength * 0.8) {
                                    truncated = initialResponseText.substring(0, lastSpaceIndex);
                                }
                                // If no good break point, keep the substring truncation
                            }
                        }

                        finalReplyText = truncated + '...';
                    } else {
                        finalReplyText = '...';
                    }
                }
            }

            // 4. Final length check & Send
            let finalMessage = finalReplyText;
            if (finalMessage.length > MAX_IRC_MESSAGE_LENGTH) {
                logger.warn(`Final reply (even after summary/truncation) too long (${finalMessage.length} chars). Truncating sharply.`);
                finalMessage = finalMessage.substring(0, MAX_IRC_MESSAGE_LENGTH - 3) + '...';
            }
            await enqueueMessage(channel, finalMessage, { replyToId });
            logConversation(channelName, userQuery, finalMessage, { trigger: 'command' });
            recordBotExchange(channelName, userName, `!search ${userQuery}`, finalMessage);

        } catch (error) {
            logger.error({ err: error, command: 'search', query: userQuery }, `Error executing !search command.`);
            try {
                await sendLocalized(channel, 'cmd.search.SorryErrorOccurredWhile', {}, `Sorry, an error occurred while searching.`, { replyToId });
            } catch (msgError) {
                logger.warn({ err: msgError }, '[SearchCommand] Failed to send error message to chat');
            }
        }
    },
};

export default searchHandler;