// tests/unit/components/llm/platformPrompts.test.js
//
// The prompts name the channel's platform. The Twitch text must stay byte for byte what it
// was before AltStream: tests/fixtures/twitchPrompts.json is a snapshot of it taken before
// the platform name became a parameter.

jest.mock('../../../../src/components/context/personaStorage.js', () => ({
    getCachedPersona: jest.fn(() => null),
    getCachedPersonaById: jest.fn(() => null),
}));
jest.mock('../../../../src/components/context/responseStyleStorage.js', () => ({
    isDeslopEnabled: jest.fn(() => false),
    isDeslopEnabledById: jest.fn(() => false),
}));
jest.mock('../../../../src/components/llm/llmClient.js', () => ({ generateStructuredJson: jest.fn() }));
jest.mock('../../../../src/components/memory/memoryStorage.js', () => ({
    savePendingMessages: jest.fn().mockResolvedValue(),
    takePendingMessages: jest.fn().mockResolvedValue([]),
}));
jest.mock('../../../../src/components/memory/memoryManager.js', () => ({
    isMemoryEnabled: jest.fn().mockResolvedValue(true),
    onMemoryDisabled: jest.fn(),
    isUserOptedOut: jest.fn().mockResolvedValue(false),
    findRelatedMemories: jest.fn().mockResolvedValue([]),
    saveMemory: jest.fn(),
    reviseAutoMemory: jest.fn(),
    reinforceMemory: jest.fn(),
    normalizeText: jest.requireActual('../../../../src/components/memory/memoryManager.js').normalizeText,
    sanitizeSubjects: jest.requireActual('../../../../src/components/memory/memoryManager.js').sanitizeSubjects,
    resolveSubjects: jest.fn(async (logins = []) => ({ subjects: logins, subjectIds: {} })),
}));
jest.mock('../../../../src/lib/logger.js');

const snapshot = require('../../../fixtures/twitchPrompts.json');
const prompts = require('../../../../src/components/llm/gemini/prompts.js');
const extractor = require('../../../../src/components/memory/memoryExtractor.js');
const { generateStructuredJson } = require('../../../../src/components/llm/llmClient.js');
const manager = require('../../../../src/components/memory/memoryManager.js');

describe('Twitch prompt text is unchanged', () => {
    it.each([
        'BOT_CORE_INSTRUCTION',
        'DEFAULT_BOT_PERSONA',
        'GAME_CORE_INSTRUCTION',
        'BOT_INITIATED_CORE_INSTRUCTION',
        'CHAT_SAGE_SYSTEM_INSTRUCTION',
    ])('%s equals the pre-AltStream text', (name) => {
        expect(prompts[name]).toBe(snapshot[name]);
    });

    it('memory prompts equal the pre-AltStream text', () => {
        expect(extractor.EXTRACTION_SYSTEM_INSTRUCTION).toBe(snapshot.EXTRACTION_SYSTEM_INSTRUCTION);
        expect(extractor.MANUAL_SYSTEM_INSTRUCTION).toBe(snapshot.MANUAL_SYSTEM_INSTRUCTION);
    });

    it('a Twitch channel and no channel build the same instructions as before', () => {
        for (const channel of [null, 'somechannel', '#somechannel']) {
            expect(prompts.buildSystemInstruction(channel)).toBe(snapshot.CHAT_SAGE_SYSTEM_INSTRUCTION);
            expect(prompts.buildGameSystemInstruction(channel).startsWith(snapshot.GAME_CORE_INSTRUCTION)).toBe(true);
            expect(prompts.buildBotInitiatedSystemInstruction(channel).startsWith(snapshot.BOT_INITIATED_CORE_INSTRUCTION)).toBe(true);
        }
    });

    it('the manual memory call for a Twitch channel uses the Twitch text', async () => {
        generateStructuredJson.mockResolvedValue({ text: 'x', keys: ['x'], subjects: [] });
        await extractor.structureManualMemory('ball knowledge = knowing ball', 'somechannel');
        expect(generateStructuredJson.mock.calls[0][0].systemInstruction).toBe(snapshot.MANUAL_SYSTEM_INSTRUCTION);
    });
});

describe('AltStream prompts name AltStream', () => {
    it('builds the chat, game and bot-initiated instructions with AltStream', () => {
        for (const build of [prompts.buildSystemInstruction, prompts.buildGameSystemInstruction, prompts.buildBotInitiatedSystemInstruction]) {
            const text = build('as:parfaitfair');
            expect(text).toContain('AltStream');
            expect(text).not.toContain('Twitch');
        }
        // Only the platform name differs.
        expect(prompts.buildSystemInstruction('as:parfaitfair').replace(/AltStream/g, 'Twitch'))
            .toBe(snapshot.CHAT_SAGE_SYSTEM_INSTRUCTION);
        expect(prompts.promptPlatformName('#as:parfaitfair')).toBe('AltStream');
        expect(prompts.promptPlatformName('somechannel')).toBe('Twitch');
    });

    it('memory calls for an AltStream channel use AltStream', async () => {
        generateStructuredJson.mockResolvedValue({ text: 'x', keys: ['x'], subjects: [] });
        await extractor.structureManualMemory('ball knowledge = knowing ball', 'as:parfaitfair');
        const instruction = generateStructuredJson.mock.calls[0][0].systemInstruction;
        expect(instruction).toBe(snapshot.MANUAL_SYSTEM_INSTRUCTION.replace('Twitch', 'AltStream'));
    });

    it('finds @mentions up to the platform login length when the LLM is unavailable', async () => {
        generateStructuredJson.mockRejectedValue(new Error('down'));
        const longLogin = 'a'.repeat(30);

        await extractor.structureManualMemory(`@${longLogin} is the pun king`, 'as:parfaitfair');
        expect(manager.resolveSubjects).toHaveBeenLastCalledWith([`as:${longLogin}`]);

        await extractor.structureManualMemory(`@${longLogin} is the pun king`, 'somechannel');
        // A Twitch login is 25 characters at most, so only a prefix matches and is kept as before.
        expect(manager.resolveSubjects).toHaveBeenLastCalledWith(['a'.repeat(25)]);
    });
});
