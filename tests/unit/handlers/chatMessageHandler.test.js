// Commands sent with Twitch's Reply button arrive as "@<parent> !command".
jest.mock('../../../src/lib/logger.js');
jest.mock('../../../src/components/commands/handlers/index.js', () => ({
    __esModule: true,
    default: { search: { name: 'search', permission: 'everyone', execute: jest.fn() } }
}));
jest.mock('../../../src/components/context/commandStateManager.js');
jest.mock('../../../src/components/customCommands/customCommandsStorage.js');
jest.mock('../../../src/components/twitch/channelManager.js');
jest.mock('../../../src/lib/devChannels.js');
jest.mock('../../../src/components/context/channelActivity.js');
jest.mock('../../../src/components/context/contextManager.js');
jest.mock('../../../src/components/geo/geoGameManager.js');
jest.mock('../../../src/components/trivia/triviaGameManager.js');
jest.mock('../../../src/components/riddle/riddleGameManager.js');
jest.mock('../../../src/lib/ircSender.js');
jest.mock('../../../src/lib/userIdentity.js');
jest.mock('../../../src/lib/botIdentity.js');
jest.mock('../../../src/components/llm/llmUtils.js');

import { handleChatMessage } from '../../../src/handlers/chatMessageHandler.js';
import commandHandlers from '../../../src/components/commands/handlers/index.js';
import { isDevChannel } from '../../../src/lib/devChannels.js';
import { isCommandDisabled } from '../../../src/components/context/commandStateManager.js';
import { getCustomCommand } from '../../../src/components/customCommands/customCommandsStorage.js';
import { getContextManager } from '../../../src/components/context/contextManager.js';
import { getGeoGameManager } from '../../../src/components/geo/geoGameManager.js';
import { getTriviaGameManager } from '../../../src/components/trivia/triviaGameManager.js';
import { getRiddleGameManager } from '../../../src/components/riddle/riddleGameManager.js';
import { botLoginFor, isBotUser } from '../../../src/lib/botIdentity.js';
import { handleStandardLlmQuery } from '../../../src/components/llm/llmUtils.js';

const flush = () => new Promise(resolve => setImmediate(resolve));
let nextUser = 0;

function makeTags(parentLogin, parentName) {
    nextUser += 1; // a fresh chatter each time avoids duplicate suppression
    return {
        username: `viewer${nextUser}`,
        'display-name': `Viewer${nextUser}`,
        'user-id': String(nextUser),
        id: `msg-${nextUser}`,
        badges: {},
        ...(parentLogin && {
            'reply-parent-user-login': parentLogin,
            'reply-parent-display-name': parentName,
            'reply-parent-msg-body': 'a baker insulted the bread'
        })
    };
}

describe('handleChatMessage with commands sent as replies', () => {
    const execute = commandHandlers.search.execute;
    let guess;

    beforeEach(() => {
        jest.clearAllMocks();
        guess = jest.fn();
        isDevChannel.mockReturnValue(true);
        isCommandDisabled.mockReturnValue(false);
        getCustomCommand.mockResolvedValue(null);
        isBotUser.mockReturnValue(false);
        botLoginFor.mockReturnValue('sagebot');
        handleStandardLlmQuery.mockResolvedValue();
        getContextManager.mockReturnValue({
            addMessage: jest.fn().mockResolvedValue(),
            getUserTranslationState: jest.fn().mockReturnValue(null)
        });
        const manager = { processPotentialGuess: guess, processPotentialAnswer: guess };
        getGeoGameManager.mockReturnValue(manager);
        getTriviaGameManager.mockReturnValue(manager);
        getRiddleGameManager.mockReturnValue(manager);
    });

    test.each([
        ['another chatter', 'otheruser', 'OtherUser', '@OtherUser !search when was this?'],
        ['a chatter with a localized display name', 'otheruser', '他のユーザー', '@他のユーザー !search when was this?'],
        ['a parent mentioned by login', 'otheruser', '他のユーザー', '@otheruser !search when was this?'],
        ['the bot', 'sagebot', 'SageBot', '@SageBot !search when was this?'],
        ['a client that omits the mention', 'otheruser', 'OtherUser', '!search when was this?']
    ])('runs the command once when replying to %s', async (_label, login, name, text) => {
        await handleChatMessage('#chan', makeTags(login, name), text);
        await flush();

        expect(execute).toHaveBeenCalledTimes(1);
        expect(execute.mock.calls[0][0].args).toEqual(['when', 'was', 'this?']);
        expect(handleStandardLlmQuery).not.toHaveBeenCalled();
        expect(guess).not.toHaveBeenCalled();
    });

    test.each([
        ['a mention that is not a reply', null, null, '@OtherUser !search x'],
        ['a mention of someone other than the parent', 'otheruser', 'OtherUser', '@Someone !search x'],
        ['a longer name that starts with the parent name', 'otheruser', 'OtherUser', '@OtherUser2 !search x']
    ])('does not run a command behind %s', async (_label, login, name, text) => {
        await handleChatMessage('#chan', makeTags(login, name), text);
        await flush();
        expect(execute).not.toHaveBeenCalled();
    });

    test('leaves an ordinary reply to the bot for the mention chat', async () => {
        await handleChatMessage('#chan', makeTags('sagebot', 'SageBot'), '@SageBot why though?');
        await flush();
        expect(execute).not.toHaveBeenCalled();
        expect(handleStandardLlmQuery).toHaveBeenCalledTimes(1);
        expect(handleStandardLlmQuery.mock.calls[0][4]).toBe('why though?');
    });
});
