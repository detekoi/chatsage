// src/components/commands/handlers/lurk.js
import logger from '../../../lib/logger.js';
import { sendBotResponse } from '../../llm/botResponseHandler.js';
import { buildContextPrompt, generateLiteContent } from '../../llm/llmClient.js';
import { buildSystemInstruction } from '../../llm/gemini/prompts.js';
import { removeMarkdownAsterisks } from '../../llm/llmUtils.js';
import { applyDeslop } from '../../../lib/deslop.js';
import { getContextManager } from '../../context/contextManager.js';
import { getEmoteImageParts } from '../../../lib/geminiEmoteDescriber.js';
import { pronounService } from '../../../lib/pronounService.js';
import { qualifyFor } from '../../../lib/platform.js';

/**
 * Handler for the !lurk command.
 * Provides a fun, contextual send-off to a user who is going to lurk.
 */
const lurkHandler = {
    name: 'lurk',
    description: 'Let the chat know you are lurking. Provide an optional reason for a custom send-off.',
    usage: '!lurk [your reason for lurking]',
    permission: 'everyone',
    execute: async (context) => {
        const { channel, user, args } = context;
        const displayName = user['display-name'] || user.username;
        const lurkReason = args.join(' ').trim();
        const channelName = channel.substring(1); // Remove '#' for context manager
        const contextManager = getContextManager();

        try {
            // Fetch user pronouns
            const userLogin = (user?.username || displayName).toLowerCase();
            const grammar = await pronounService.getUserPronouns(qualifyFor(channelName, userLogin));
            const userPronouns = grammar ? { display: grammar.display, grammar } : null;

            // Get the full context object from the context manager (proceed even if unavailable)
            const llmContext = contextManager.getContextForLLM(channelName, displayName, `is going to lurk. Reason: ${lurkReason || 'none'}`, userPronouns) || {};

            // Build the comprehensive chat context using the shared helper
            const chatContext = buildContextPrompt(llmContext);

            // Fetch emote images for direct multimodal LLM input (defensively check for fragments)
            const tagsSource = user.fragments ? user : { ...user, fragments: [] };
            const emoteImageParts = await getEmoteImageParts(tagsSource);

            let prompt;

            if (lurkReason) {
                // Prompt that focuses on the user's reason for lurking
                prompt = `A Twitch user named "${displayName}" is about to start lurking. Their reason is: "${lurkReason}". Based on the recent chat conversation, write a brief, natural send-off that incorporates their reason. Wordplay and unexpected poetry are welcome, but avoid tired clichés like "catch you on the flip side", "see you later", or "enjoy". Be fresh. Keep it under 20 words.`;
            } else {
                // Prompt for a general lurk command, using chat context
                prompt = `A Twitch user named "${displayName}" is about to start lurking. Based on the recent chat conversation, write a brief, natural send-off. Wordplay and unexpected poetry are welcome, but avoid tired clichés like "catch you on the flip side", "see you later", or "enjoy". Be fresh. Keep it under 20 words.`;
            }

            // If emotes are present, add a hint so the LLM references the visual content
            const emoteHint = emoteImageParts.length > 0
                ? ' If the user included emotes, incorporate what the emotes visually depict into your send-off.'
                : '';

            // Use generateLiteContent for a single-turn, low-latency response
            const fullPrompt = `${chatContext}\nTASK: ${prompt}${emoteHint}\nCONSTRAINTS: One fresh, natural line. Wordplay welcome. No tired clichés. No usernames or @handles. ≤20 words.`;

            // The system instruction carries the channel's custom persona, so the
            // send-off comes back in the same voice as the bot's other replies.
            let llmResponse = await generateLiteContent(fullPrompt, {
                systemInstruction: buildSystemInstruction(channelName),
                multimodalParts: emoteImageParts,
                model: 'main'
            }) || '';

            let response;
            if (llmResponse && llmResponse.trim()) {
                llmResponse = llmResponse.replace(/^"|"$/g, '').trim();
                // Remove markdown asterisks
                llmResponse = applyDeslop(channelName, removeMarkdownAsterisks(llmResponse));
                response = `${llmResponse}`;
            } else {
                logger.warn({ channel: channelName }, 'LLM did not return content for !lurk; using fallback.');
                const variedFallbacks = [
                    'slipping into stealth mode—crunch, crunch, cone patrol.',
                    'vanishing act engaged; we’ll keep the stage warm.',
                    'xp farm in the shadows—report back with sprinkles.',
                    'brb in ghost chat—footsteps soft, vibes loud.',
                    'silent tab open, chaos in spirit.',
                    'cloak equipped, snack quest accepted.',
                    'lurkmobile rolling—headlights off, radar on.',
                    'soft shoes on tile—*shff shff*—stealth engaged.',
                    'threading the shadows with sprinkles in tow.',
                    'tab open, volume low, mischief high.',
                    'dusting the dojo: sweep, swipe, swoosh.',
                    'blanket fort protocol active—whisper ping when needed.',
                    'moonwalk to afk; crumbs as waypoints.',
                    'charging crystals in the background—zap when ready.',
                    'kitchen boss fight: sponge, soap, victory fanfare.',
                    'Z-catch initiated—dreams set to widescreen.'
                ];
                const alt = variedFallbacks[Math.floor(Math.random() * variedFallbacks.length)];
                response = `${alt}`;
            }

            const replyToId = user?.id || user?.['message-id'] || null;
            await sendBotResponse(channel, response, { replyToId });
            logger.info(`Executed !lurk command in ${channel} for ${displayName}`);

        } catch (error) {
            logger.error({ err: error, channel: channel, user: user.username }, 'Error executing !lurk command');
            const replyToId = user?.id || user?.['message-id'] || null;
            try {
                await sendBotResponse(channel, 'slipping into stealth mode—crunch, crunch, cone patrol.', { replyToId });
            } catch (err2) {
                logger.error({ err: err2 }, 'Failed to send lurk fallback in catch block');
            }
        }
    },
};

export default lurkHandler;