import logger from '../../../lib/logger.js';
import { escapeRegExp } from '../../../lib/regexUtils.js';
import { getContextManager } from '../../context/contextManager.js';
// Import the relevant functions from llmClient
import {
    buildContextPrompt,
    generateStandardResponse,
    generateUnifiedResponse,
    fetchIanaTimezoneForLocation
} from '../../llm/llmClient.js';
import { removeMarkdownAsterisks, getUserFriendlyError, GENERIC_ERROR_KEY, recordBotExchange } from '../../llm/llmUtils.js';
import { applyDeslop } from '../../../lib/deslop.js';
import { getCurrentTime } from '../../../lib/timeUtils.js';
// Import the sender queue
import { enqueueMessage } from '../../../lib/ircSender.js';
import { getEmoteImageParts } from '../../../lib/geminiEmoteDescriber.js';
import { logConversation } from '../../llm/conversationStorage.js';
import { pronounService } from '../../../lib/pronounService.js';
import { qualifyFor } from '../../../lib/platform.js';
import { withReplyParent } from '../../../lib/replyParent.js';
import { sendLocalized } from '../../../lib/localizedMessage.js';
import { getCachedPersona } from '../../context/personaStorage.js';

// Note: IRC message length limits are handled by ircSender.js
// This handler focuses on response generation, not formatting

// --- Multilingual Time Query Regexes ---
// Each regex should aim to capture the location in a group.
// The structure is: { langCode: string, regex: RegExp, locationGroupIndex: number }
const multilingualTimeQueryPatterns = [
    // English
    { langCode: 'en', regex: /\b(?:what's the time in|time in|current time in|what time is it in|time for)\s+([\p{L}\p{N}\s\-'.]+)/ui, locationGroupIndex: 1 },

    // Spanish
    { langCode: 'es', regex: /\b(?:qu[ée] hora es en|hora en|hora actual en|hora para)\s+([\p{L}\p{N}\s\-'.]+)/ui, locationGroupIndex: 1 },

    // Portuguese
    { langCode: 'pt', regex: /\b(?:que horas s[ãa]o em|horas em|hora atual em|horas para)\s+([\p{L}\p{N}\s\-'.]+)/ui, locationGroupIndex: 1 },

    // German
    { langCode: 'de', regex: /\b(?:wie sp[äa]t ist es in|Uhrzeit in|aktuelle Uhrzeit in|Zeit f[üu]r)\s+([\p{L}\p{N}\s\-'.]+)/ui, locationGroupIndex: 1 },

    // French
    { langCode: 'fr', regex: /\b(?:quelle heure est-il [àa]|heure [àa]|heure actuelle [àa]|l'heure pour|l'heure de)\s+([\p{L}\p{N}\s\-'.]+)/ui, locationGroupIndex: 1 },

    // Italian
    { langCode: 'it', regex: /\b(?:che ora [èe] a(?:d)?|che ore sono a(?:d)?|ora attuale a(?:d)?|l'ora per)\s+([\p{L}\p{N}\s\-'.]+)/ui, locationGroupIndex: 1 },

    // Russian
    { langCode: 'ru', regex: /(?:сколько времени в|время в|который час в|время для)\s+([\p{L}\p{N}\s\-'.]+)/ui, locationGroupIndex: 1 },
    { langCode: 'ru', regex: /([\p{L}\p{N}\s\-'.]+)\s*(?:сколько времени|который час)/ui, locationGroupIndex: 1 },

    // Japanese
    { langCode: 'ja', regex: /([\p{L}\p{N}\s\-'.]+)は\s*(?:何時|なんじ)\s*(?:ですか|か)?/ui, locationGroupIndex: 1 },
    { langCode: 'ja', regex: /([\p{L}\p{N}\s\-'.]+)の\s*(?:時間|時刻)\s*(?:は\s*(?:何時|なんじ)\s*(?:ですか|か)?)?/ui, locationGroupIndex: 1 },
    { langCode: 'ja', regex: /(?:何時|なんじ)\s*(?:ですか|か)?\s*([\p{L}\p{N}\s\-'.]+)/ui, locationGroupIndex: 1 },
    { langCode: 'ja', regex: /([\p{L}\p{N}\s\-'.]+)(?:何時|なんじ)/ui, locationGroupIndex: 1 },
    { langCode: 'ja', regex: /現在の\s*([\p{L}\p{N}\s\-'.]+)の\s*(?:時刻|時間)/ui, locationGroupIndex: 1 },
    { langCode: 'ja', regex: /([\p{L}\p{N}\s\-'.]+)\s*今\s*(?:何時|なんじ)\s*(?:ですか|か)?/ui, locationGroupIndex: 1 },
];

/**
 * Tries to extract a location from a user query using multilingual regex patterns.
 * @param {string} userQuery The user's chat message.
 * @returns {string|null} The extracted location name, or null if no match.
 */
function extractLocationFromTimeQuery(userQuery) {
    for (const pattern of multilingualTimeQueryPatterns) {
        const match = userQuery.match(pattern.regex);
        if (match && match[pattern.locationGroupIndex]) {
            const location = match[pattern.locationGroupIndex].replace(/[?¿!]$/, '').trim();
            if (location) {
                logger.debug(`[askHandler] Matched time query for lang ${pattern.langCode}, location: "${location}"`);
                return location;
            }
        }
    }
    return null;
}

/**
 * Handles basic response formatting and sends the response.
 * Length checking, summarization, and truncation are handled by ircSender.js
 * @param {string} channel - Channel to send to (# included).
 * @param {string} userName - User to respond to.
 * @param {string | null} responseText - The LLM response text.
 * @param {string} userQuery - The original query for context.
 */
async function handleAskResponseFormatting(channel, userName, responseText, userQuery, replyToId) {
    const initialLength = responseText?.length || 0;
    logger.info(`[!ask] Response received for ${userName}: ${initialLength} chars`);

    if (!responseText?.trim()) {
        logger.warn(`LLM returned no answer for !ask query "${userQuery}" from ${userName}`);
        await sendLocalized(channel, 'cmd.ask.SorryICouldnT', {}, `Sorry, I couldn't find or generate an answer for that right now.`, { replyToId });
        return;
    }

    // Strip any mistaken prefixes from the LLM response
    let finalReplyText = responseText.replace(new RegExp(`^@?${escapeRegExp(userName.toLowerCase())}[,:]?\\s*`, 'i'), '').trim();

    // Remove markdown asterisks
    finalReplyText = applyDeslop(channel, removeMarkdownAsterisks(finalReplyText));

    const finalLength = finalReplyText.length;
    if (finalLength !== initialLength) {
        logger.info(`[!ask] After cleanup: ${finalLength} chars (removed ${initialLength - finalLength} chars)`);
    }

    // Let ircSender.js handle all length processing (summarization/truncation)
    logger.info(`[!ask] Enqueueing message (${finalLength} chars) for ${userName}`);
    await enqueueMessage(channel, finalReplyText, { replyToId });
    logConversation(channel.substring(1), userQuery, finalReplyText, { trigger: 'command' });
    recordBotExchange(channel.substring(1), userName, `!ask ${userQuery}`, finalReplyText);
}

/**
 * Handler for the !ask command. The model decides whether to use web search in the same call.
 */
const askHandler = {
    name: 'ask',
    description: 'Ask ChatSage a question. Uses search intelligently and can fetch time for locations.',
    usage: '!ask <your question>',
    permission: 'everyone',
    execute: async (context) => {
        const { channel, user, args } = context;
        const userQuery = args.join(' ').trim();
        const channelName = channel.substring(1);
        const userName = user['display-name'] || user.username;
        const contextManager = getContextManager();

        if (!userQuery) {
            await sendLocalized(channel, 'cmd.ask.PleaseAskQuestionAfter', {}, `Please ask a question after the command. Usage: !ask <your question>`, { replyToId: user?.id || user?.['message-id'] || null });
            return;
        }

        // Fast-path for simple greetings to avoid unnecessary LLM calls and token usage.
        // Skipped for channels with a custom persona, so the greeting comes back in its voice instead of the canned reply.
        const greetingRegex = /^(hi|hello|hey|sup|yo|hola|bonjour|ciao|hallo|privet|konnichiwa|konbanwa|ohayo)\b[!.,\s]*$/i;
        if (greetingRegex.test(userQuery) && userQuery.length <= 20 && !getCachedPersona(channelName)) {
            await sendLocalized(channel, 'cmd.ask.HeyThereWhatS', {}, `Hey there! What's on your mind?`, { replyToId: user?.id || user?.['message-id'] || null });
            return;
        }

        logger.info(`Executing !ask command for ${userName} in ${channel} with query: "${userQuery}"`);

        // Fetch emote images for direct multimodal LLM input
        const emoteImageParts = await getEmoteImageParts(user);

        // Fetch user pronouns
        const userLogin = (user?.username || userName).toLowerCase();
        const grammar = await pronounService.getUserPronouns(qualifyFor(channelName, userLogin));
        const userPronouns = grammar ? { display: grammar.display, grammar } : null;

        try {
            const llmContext = contextManager.getContextForLLM(channelName, userName, `asked: ${userQuery}`, userPronouns);
            if (!llmContext) {
                logger.warn(`[${channelName}] Could not get context for !ask command.`);
                await sendLocalized(channel, 'cmd.ask.SorryICouldnT2', {}, `Sorry, I couldn't retrieve the current context.`, { replyToId: user?.id || user?.['message-id'] || null });
                return;
            }
            const contextPrompt = buildContextPrompt(llmContext);

            // --- Step 1: Try to extract location using multilingual regexes ---
            const locationForTime = extractLocationFromTimeQuery(userQuery);

            if (locationForTime) {
                logger.info(`[${channelName}] Detected time query via regex for location: "${locationForTime}"`);

                // --- Step 2: Fetch IANA timezone using the LLM (specialized call) ---
                const ianaTimezone = await fetchIanaTimezoneForLocation(locationForTime);

                if (ianaTimezone) {
                    // --- Step 3: Get current time using the IANA timezone ---
                    const timeResult = getCurrentTime({ timezone: ianaTimezone });
                    if (timeResult.currentTime) {
                        await handleAskResponseFormatting(channel, userName, `The current time in ${locationForTime} is ${timeResult.currentTime}.`, userQuery, user?.id || user?.['message-id'] || null);
                    } else {
                        await handleAskResponseFormatting(channel, userName, timeResult.error || `Sorry, I couldn't get the time for ${locationForTime} (using IANA: ${ianaTimezone}).`, userQuery, user?.id || user?.['message-id'] || null);
                    }
                } else {
                    // Failed to get IANA from LLM, even though regex matched a location.
                    logger.warn(`[${channelName}] Regex extracted location "${locationForTime}", but LLM failed to find IANA. Using unified generation.`);
                    const userQueryWithContext = withReplyParent(channelName, user, `The user is ${userName}. Their message is: ${userQuery}`);
                    const responseText = await generateUnifiedResponse(contextPrompt, userQueryWithContext, { channelName });
                    await handleAskResponseFormatting(channel, userName, responseText, userQuery, user?.id || user?.['message-id'] || null);
                }
                return; // Time query handled (or attempt failed)
            }

            // --- Not a regex-matched time query. The model decides whether to search. ---
            const userQueryWithContext = withReplyParent(channelName, user, `The user is ${userName}. Their message is: ${userQuery}`);
            const responseText = await generateStandardResponse(contextPrompt, userQueryWithContext, { emoteImageParts, webSearch: true, channelName });

            await handleAskResponseFormatting(channel, userName, responseText, userQuery, user?.id || user?.['message-id'] || null);

        } catch (error) {
            logger.error({ err: error, command: 'ask', query: userQuery }, `Error executing !ask command.`);
            const friendly = getUserFriendlyError(error);
            const { key, fallback } = friendly.key === GENERIC_ERROR_KEY
                ? { key: 'cmd.ask.ErrorProcessingQuestion', fallback: 'Sorry, an error occurred while processing your question.' }
                : friendly;
            try {
                await sendLocalized(channel, key, {}, fallback, { replyToId: user?.id || user?.['message-id'] || null });
            } catch (msgError) {
                logger.warn({ err: msgError }, '[AskCommand] Failed to send error message to chat');
            }
        }
    },
};

export default askHandler; // Still export as askHandler