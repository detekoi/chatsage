// tests/unit/components/commands/handlers/ask.test.js
// Mock dependencies before imports to avoid hoisting issues
jest.mock('../../../../../src/components/context/contextManager.js');
jest.mock('../../../../../src/components/llm/llmClient.js');
jest.mock('../../../../../src/components/llm/llmUtils.js');
jest.mock('../../../../../src/lib/timeUtils.js');
jest.mock('../../../../../src/lib/logger.js');
jest.mock('../../../../../src/lib/ircSender.js');
jest.mock('../../../../../src/components/context/personaStorage.js');

import askHandler from '../../../../../src/components/commands/handlers/ask.js';
import { getContextManager } from '../../../../../src/components/context/contextManager.js';
import {
    buildContextPrompt,
    generateStandardResponse
} from '../../../../../src/components/llm/llmClient.js';
import { removeMarkdownAsterisks, getUserFriendlyError } from '../../../../../src/components/llm/llmUtils.js';
import { enqueueMessage } from '../../../../../src/lib/ircSender.js';
import { getCachedPersona } from '../../../../../src/components/context/personaStorage.js';

describe('Ask Command Handler', () => {
    let mockContextManager;

    const createMockContext = (args = [], channel = '#testchannel', user = { username: 'testuser', 'display-name': 'TestUser', id: '123' }) => ({
        channel,
        user,
        args,
        message: `!ask ${args.join(' ')}`,
        ircClient: {},
        contextManager: mockContextManager
    });

    beforeEach(() => {
        // Clear mocks (except logger which is mocked at module level)
        getContextManager.mockClear();
        buildContextPrompt.mockClear();
        generateStandardResponse.mockClear();
        removeMarkdownAsterisks.mockClear();
        getUserFriendlyError.mockClear();
        enqueueMessage.mockClear();

        // Setup mocks
        mockContextManager = {
            getContextForLLM: jest.fn()
        };

        // Mock the imported functions
        getContextManager.mockReturnValue(mockContextManager);
        buildContextPrompt.mockReturnValue('mock context prompt');
        generateStandardResponse.mockResolvedValue('mock standard response');
        removeMarkdownAsterisks.mockImplementation((text) => text?.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\*([^*]+)\*/g, '$1') || '');
        getUserFriendlyError.mockReturnValue({ key: 'llm.error.Generic', fallback: 'Sorry, an error occurred while processing that.' });
        enqueueMessage.mockResolvedValue();
        getCachedPersona.mockReset();
        getCachedPersona.mockReturnValue(null);

        // Setup context manager default return
        mockContextManager.getContextForLLM.mockReturnValue({
            channel: 'testchannel',
            currentGame: 'Test Game',
            chatHistory: []
        });
    });

    describe('Command Info', () => {
        test('should have correct command metadata', () => {
            expect(askHandler.name).toBe('ask');
            expect(askHandler.description).toContain('Ask ChatSage a question');
            expect(askHandler.usage).toBe('!ask <your question>');
            expect(askHandler.permission).toBe('everyone');
        });
    });

    test('should include the replied-to message in the prompt', async () => {
        const context = createMockContext(['is', 'this', 'true?'], '#testchannel', {
            username: 'testuser', 'display-name': 'TestUser', id: '123',
            'reply-parent-user-login': 'otheruser',
            'reply-parent-display-name': 'OtherUser',
            'reply-parent-msg-body': 'a baker insulted the bread'
        });
        await askHandler.execute(context);

        expect(generateStandardResponse.mock.calls[0][1]).toBe(
            '[Replying to OtherUser\'s message: "a baker insulted the bread"]\nThe user is TestUser. Their message is: is this true?'
        );
    });

    describe('Markdown Removal', () => {
        test('should remove asterisk markdown from standard responses', async () => {
            generateStandardResponse.mockResolvedValue('The movie **Ladyhawke** is a classic');

            const context = createMockContext(['what', 'is', 'ladyhawke']);
            await askHandler.execute(context);

            expect(removeMarkdownAsterisks).toHaveBeenCalledWith('The movie **Ladyhawke** is a classic');
            expect(enqueueMessage).toHaveBeenCalledWith(
                '#testchannel',
                'The movie Ladyhawke is a classic',
                { replyToId: '123' }
            );
        });

        test('should remove asterisk markdown from search responses', async () => {
            generateStandardResponse.mockResolvedValue('Check out *The Matrix* and **Inception**');

            const context = createMockContext(['what', 'movies', 'to', 'watch']);
            await askHandler.execute(context);

            expect(removeMarkdownAsterisks).toHaveBeenCalledWith('Check out *The Matrix* and **Inception**');
            expect(enqueueMessage).toHaveBeenCalledWith(
                '#testchannel',
                'Check out The Matrix and Inception',
                { replyToId: '123' }
            );
        });

        test('should handle responses without markdown', async () => {
            generateStandardResponse.mockResolvedValue('This is plain text');

            const context = createMockContext(['test', 'question']);
            await askHandler.execute(context);

            expect(removeMarkdownAsterisks).toHaveBeenCalledWith('This is plain text');
            expect(enqueueMessage).toHaveBeenCalledWith(
                '#testchannel',
                'This is plain text',
                { replyToId: '123' }
            );
        });

        test('should remove markdown from responses with multiple titles', async () => {
            generateStandardResponse.mockResolvedValue('Try **Dark Souls** or *Elden Ring* for **RPGs**');

            const context = createMockContext(['game', 'recommendations']);
            await askHandler.execute(context);

            expect(removeMarkdownAsterisks).toHaveBeenCalled();
            expect(enqueueMessage).toHaveBeenCalledWith(
                '#testchannel',
                'Try Dark Souls or Elden Ring for RPGs',
                { replyToId: '123' }
            );
        });
    });

    describe('No Arguments', () => {
        test('should show usage when no question provided', async () => {
            const context = createMockContext([]);
            await askHandler.execute(context);

            expect(enqueueMessage).toHaveBeenCalledWith(
                '#testchannel',
                'Please ask a question after the command. Usage: !ask <your question>',
                { replyToId: '123' }
            );
            expect(generateStandardResponse).not.toHaveBeenCalled();
        });
    });

    describe('Greeting Handling', () => {
        test('should respond to simple greeting without LLM call', async () => {
            const context = createMockContext(['hi']);
            await askHandler.execute(context);

            expect(enqueueMessage).toHaveBeenCalledWith(
                '#testchannel',
                "Hey there! What's on your mind?",
                { replyToId: '123' }
            );
            expect(generateStandardResponse).not.toHaveBeenCalled();
        });

        test('should handle various greeting types', async () => {
            const greetings = ['hello', 'hey', 'sup', 'yo'];
            
            for (const greeting of greetings) {
                jest.clearAllMocks();
                const context = createMockContext([greeting]);
                await askHandler.execute(context);

                expect(enqueueMessage).toHaveBeenCalled();
                expect(generateStandardResponse).not.toHaveBeenCalled();
            }
        });

        test('should send greetings to the LLM when the channel has a custom persona', async () => {
            getCachedPersona.mockReturnValue('You are a grumpy pirate.');
            generateStandardResponse.mockResolvedValue('Arr, what be ye wantin?');

            const context = createMockContext(['hi']);
            await askHandler.execute(context);

            expect(getCachedPersona).toHaveBeenCalledWith('testchannel');
            expect(generateStandardResponse).toHaveBeenCalledTimes(1);
            expect(generateStandardResponse).toHaveBeenCalledWith(
                'mock context prompt',
                expect.stringContaining('hi'),
                expect.objectContaining({ channelName: 'testchannel' })
            );
            expect(enqueueMessage).toHaveBeenCalledWith(
                '#testchannel',
                'Arr, what be ye wantin?',
                { replyToId: '123' }
            );
            expect(enqueueMessage).not.toHaveBeenCalledWith(
                '#testchannel',
                "Hey there! What's on your mind?",
                expect.anything()
            );
        });
    });

    describe('Web Search', () => {
        test('should let the model decide on search in a single call', async () => {
            generateStandardResponse.mockResolvedValue('Search result');

            const context = createMockContext(['current', 'weather', 'in', 'tokyo']);
            await askHandler.execute(context);

            expect(generateStandardResponse).toHaveBeenCalledTimes(1);
            expect(generateStandardResponse).toHaveBeenCalledWith(
                'mock context prompt',
                expect.stringContaining('current weather in tokyo'),
                expect.objectContaining({ webSearch: true, channelName: 'testchannel' })
            );
        });
    });

    describe('Error Handling', () => {
        test('should handle missing context gracefully', async () => {
            mockContextManager.getContextForLLM.mockReturnValue(null);

            const context = createMockContext(['test', 'question']);
            await askHandler.execute(context);

            expect(enqueueMessage).toHaveBeenCalledWith(
                '#testchannel',
                "Sorry, I couldn't retrieve the current context.",
                { replyToId: '123' }
            );
        });

        test('should handle LLM errors gracefully', async () => {
            generateStandardResponse.mockRejectedValue(new Error('LLM error'));

            const context = createMockContext(['test', 'question']);
            await askHandler.execute(context);

            expect(enqueueMessage).toHaveBeenCalledWith(
                '#testchannel',
                'Sorry, an error occurred while processing your question.',
                { replyToId: '123' }
            );
        });

        test('should pass a specific LLM error through unchanged', async () => {
            generateStandardResponse.mockRejectedValue(new Error('quota'));
            getUserFriendlyError.mockReturnValue({ key: 'llm.error.RateLimited', fallback: "I'm getting too many requests right now. Please wait a moment and try again." });

            const context = createMockContext(['test', 'question']);
            await askHandler.execute(context);

            expect(enqueueMessage).toHaveBeenCalledWith(
                '#testchannel',
                "I'm getting too many requests right now. Please wait a moment and try again.",
                { replyToId: '123' }
            );
        });

        test('should handle empty LLM response', async () => {
            generateStandardResponse.mockResolvedValue('');

            const context = createMockContext(['test', 'question']);
            await askHandler.execute(context);

            expect(enqueueMessage).toHaveBeenCalledWith(
                '#testchannel',
                "Sorry, I couldn't find or generate an answer for that right now.",
                { replyToId: '123' }
            );
        });
    });

    describe('User Prefix Stripping', () => {
        test('should strip username prefix from response', async () => {
            generateStandardResponse.mockResolvedValue('@testuser The answer is 42');
            removeMarkdownAsterisks.mockImplementation((text) => text);

            const context = createMockContext(['what', 'is', 'the', 'answer']);
            await askHandler.execute(context);

            expect(enqueueMessage).toHaveBeenCalledWith(
                '#testchannel',
                'The answer is 42',
                { replyToId: '123' }
            );
        });
    });

    describe('Reply ID Handling', () => {
        test('should use user.id for replyToId', async () => {
            generateStandardResponse.mockResolvedValue('Response');

            const context = createMockContext(['test'], '#testchannel', { 
                username: 'testuser', 
                'display-name': 'TestUser',
                id: '12345' 
            });
            await askHandler.execute(context);

            expect(enqueueMessage).toHaveBeenCalledWith(
                '#testchannel',
                expect.any(String),
                { replyToId: '12345' }
            );
        });

        test('should fallback to message-id if user.id not available', async () => {
            generateStandardResponse.mockResolvedValue('Response');

            const context = createMockContext(['test'], '#testchannel', { 
                username: 'testuser',
                'display-name': 'TestUser',
                'message-id': 'msg-123'
            });
            await askHandler.execute(context);

            expect(enqueueMessage).toHaveBeenCalledWith(
                '#testchannel',
                expect.any(String),
                { replyToId: 'msg-123' }
            );
        });

        test('should use null if no replyToId available', async () => {
            generateStandardResponse.mockResolvedValue('Response');

            const context = createMockContext(['test'], '#testchannel', { 
                username: 'testuser',
                'display-name': 'TestUser'
            });
            await askHandler.execute(context);

            expect(enqueueMessage).toHaveBeenCalledWith(
                '#testchannel',
                expect.any(String),
                { replyToId: null }
            );
        });
    });
});

