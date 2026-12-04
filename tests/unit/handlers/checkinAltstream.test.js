// tests/unit/handlers/checkinAltstream.test.js

jest.mock('../../../src/lib/logger.js');
jest.mock('../../../src/lib/ircSender.js');
jest.mock('../../../src/components/customCommands/checkinStorage.js');
jest.mock('../../../src/components/customCommands/variableParser.js');
jest.mock('../../../src/components/customCommands/promptResolver.js');
jest.mock('../../../src/components/context/contextManager.js');
jest.mock('../../../src/components/llm/gemini/prompts.js');
jest.mock('../../../src/components/llm/inferenceHistoryStorage.js');
jest.mock('../../../src/components/altstream/altstreamClient.js', () => ({ updateRedemption: jest.fn() }));
jest.mock('../../../src/lib/pronounService.js', () => ({ pronounService: { getUserPronouns: jest.fn(async () => null) } }));
jest.mock('../../../src/lib/userIdentity.js', () => ({ noteUser: jest.fn() }));

import events from '../../fixtures/altstream/events.json';
import {
    ALTSTREAM_REWARD_ID_FIELD,
    handleAltstreamCheckinRedemption,
    parseAltstreamRedemption,
} from '../../../src/handlers/checkinHandler.js';
import { enqueueMessage } from '../../../src/lib/ircSender.js';
import { getCheckinConfig, recordCheckin } from '../../../src/components/customCommands/checkinStorage.js';
import { parseVariables } from '../../../src/components/customCommands/variableParser.js';
import { getContextManager } from '../../../src/components/context/contextManager.js';
import { updateRedemption } from '../../../src/components/altstream/altstreamClient.js';
import { pronounService } from '../../../src/lib/pronounService.js';
import { noteUser } from '../../../src/lib/userIdentity.js';

const CHANNEL = 'as:parfaitfair';
const USER_ID = 'as:6f1c2a9e-3b4d-4c5e-8f70-1a2b3c4d5e6f';

beforeEach(() => {
    parseVariables.mockImplementation(async (template) => template);
    getContextManager.mockReturnValue({ getContextForLLM: jest.fn(), getBotLanguage: jest.fn(() => null) });
    getCheckinConfig.mockResolvedValue({ enabled: true, [ALTSTREAM_REWARD_ID_FIELD]: '5' });
    recordCheckin.mockResolvedValue({ count: 3, isNew: false });
    updateRedemption.mockResolvedValue({ ok: true, status: 200 });
});

describe('AltStream check-in redemption', () => {
    it('reads the reward from the field the dashboard writes', () => {
        expect(ALTSTREAM_REWARD_ID_FIELD).toBe('altstreamRewardId');
    });

    it('records the check-in, answers, then marks the redemption fulfilled', async () => {
        const outcome = await handleAltstreamCheckinRedemption(CHANNEL, events.redemption);

        expect(outcome).toBe('fulfilled');
        expect(getCheckinConfig).toHaveBeenCalledWith(CHANNEL);
        expect(recordCheckin).toHaveBeenCalledWith(CHANNEL, USER_ID, 'ViewerOne');
        expect(noteUser).toHaveBeenCalledWith(USER_ID, 'viewerone');
        expect(pronounService.getUserPronouns).toHaveBeenCalledWith('as:viewerone');
        expect(enqueueMessage).toHaveBeenCalledWith('#as:parfaitfair', '@ViewerOne Daily check-in #3!');
        expect(updateRedemption).toHaveBeenCalledWith(CHANNEL, '42', 'fulfill');
    });

    it('leaves other rewards alone', async () => {
        const outcome = await handleAltstreamCheckinRedemption(CHANNEL, { ...events.redemption, rewardId: 9 });
        expect(outcome).toBe('ignored');
        expect(recordCheckin).not.toHaveBeenCalled();
        expect(updateRedemption).not.toHaveBeenCalled();
    });

    it('does nothing while check-in is off or the Twitch reward is the only one set', async () => {
        getCheckinConfig.mockResolvedValueOnce({ enabled: false, altstreamRewardId: '5' });
        expect(await handleAltstreamCheckinRedemption(CHANNEL, events.redemption)).toBe('ignored');
        getCheckinConfig.mockResolvedValueOnce({ enabled: true, rewardId: '5' });
        expect(await handleAltstreamCheckinRedemption(CHANNEL, events.redemption)).toBe('ignored');
        expect(updateRedemption).not.toHaveBeenCalled();
    });

    it('refunds when the redemption names no usable viewer', async () => {
        const outcome = await handleAltstreamCheckinRedemption(CHANNEL, { ...events.redemption, user: { displayName: 'Ghost' } });
        expect(outcome).toBe('refunded');
        expect(recordCheckin).not.toHaveBeenCalled();
        expect(updateRedemption).toHaveBeenCalledWith(CHANNEL, '42', 'refund');
    });

    it('refunds, without posting, when the check-in could not be saved', async () => {
        recordCheckin.mockResolvedValue({ count: 0, isNew: true });
        const outcome = await handleAltstreamCheckinRedemption(CHANNEL, events.redemption);
        expect(outcome).toBe('refunded');
        expect(enqueueMessage).not.toHaveBeenCalled();
        expect(updateRedemption).toHaveBeenCalledWith(CHANNEL, '42', 'refund');
    });

    it('reports a failed settle without throwing', async () => {
        updateRedemption.mockResolvedValue({ ok: false, reason: 'no_token' });
        expect(await handleAltstreamCheckinRedemption(CHANNEL, events.redemption)).toBe('failed');
        updateRedemption.mockRejectedValue(Object.assign(new Error('x'), { kind: 'unreachable' }));
        expect(await handleAltstreamCheckinRedemption(CHANNEL, events.redemption)).toBe('failed');
    });

    it('parses the redemption chat event that AltStream sends (seen live)', () => {
        const live = { id: '2024794336', type: 'redemption', source: 'local', sentAt: 1796349704000, author: { id: '3afbc509-b57a-44d8-98b1-dfa0586bb9a9', displayName: 'ParfaitFair', channelName: 'parfaitfair', roles: { broadcaster: true, isBot: false }, badges: ['broadcaster'] }, redemption: { id: '11422', rewardId: '3506', from: { id: '3afbc509-b57a-44d8-98b1-dfa0586bb9a9', displayName: 'ParfaitFair', channelName: 'parfaitfair' }, rewardName: 'Text-to-speech', cost: 100, pointsName: 'Points', userInput: 'vibe check' } };
        expect(parseAltstreamRedemption(live)).toEqual({
            redemptionId: '11422',
            rewardId: '3506',
            user: { id: '3afbc509-b57a-44d8-98b1-dfa0586bb9a9', login: 'parfaitfair', displayName: 'ParfaitFair' },
        });
    });

    it('parses close variants of the redemption shape', () => {
        expect(parseAltstreamRedemption({ redemption: { id: 7, reward: { id: 'r1' }, redeemer: { id: 'u1', login: 'Bob' } } }))
            .toEqual({ redemptionId: '7', rewardId: 'r1', user: { id: 'u1', login: 'bob', displayName: null } });
        expect(parseAltstreamRedemption(undefined))
            .toEqual({ redemptionId: null, rewardId: null, user: { id: null, login: null, displayName: null } });
    });
});
