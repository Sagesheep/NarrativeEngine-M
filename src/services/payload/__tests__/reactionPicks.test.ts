import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../utils/llmCall', () => ({ llmCall: vi.fn() }));
import { llmCall } from '../../../utils/llmCall';
import { recommendContext } from '../contextRecommender';
import { buildPayload } from '../payloadBuilder';
import { buildAcceptedPatch, type UpdateProposal } from '../../npc/npcRequestedUpdate';
import { parseTriggers } from '../../npc/npcTriggers';
import type { AppSettings, GameContext, LLMProvider, NPCEntry } from '../../../types';

const call = vi.mocked(llmCall);
beforeEach(() => call.mockReset());
const provider = { endpoint: 'http://x', modelName: 'm' } as LLMProvider;
const npc = (id: string, name: string, extra: Partial<NPCEntry> = {}) => ({
    id, name, aliases: '', appearance: '', faction: '', storyRelevance: '', disposition: '', status: 'Alive', goals: '',
    voice: '', personality: 'calm', exampleOutput: '', affinity: 50, tier: 'recurring', triggersReviewed: true,
    behavioralTriggers: [
        { when: `when ${name} is doubted`, keyword: 'doubt', shift: `${name} proves it` },
        { keyword: 'gold', shift: `${name} takes it` },
    ], ...extra,
}) as NPCEntry;
const ledger = [npc('a', 'Mara'), npc('b', 'Tom'), npc('c', 'Ilse'), npc('d', 'Rook')];
const recommend = (reply: object, onStage = ['a', 'b', 'c'], text = 'Hello', npcs = ledger, hold = true) => {
    call.mockResolvedValue(JSON.stringify({ npcs: [], lore: [], ...reply }));
    return recommendContext(provider, npcs, [], [], text, undefined, undefined, onStage, hold);
};
const prompt = () => String(call.mock.calls[0][1]);

describe('reactions offered to the recommender', () => {
    it('are those of present NPCs, with the keyword standing in for a missing situation', async () => {
        await recommend({ reactions: [] });
        expect(prompt()).toContain('R1: Mara | when Mara is doubted | Mara proves it');
        expect(prompt()).toContain('R2: Mara | when this comes up: gold | Mara takes it');
        expect(prompt()).not.toContain('Rook proves it');
    });
    it('include an absent NPC the player names', async () => {
        await recommend({ reactions: [] }, ['a'], 'I call for Rook.');
        expect(prompt()).toContain('Rook proves it');
    });
    it('leave out the player character and triggers waiting for a rewrite', async () => {
        const r = await recommend({ reactions: [] }, ['p', 'o'], 'Hi', [npc('p', 'Ken', { isPC: true }), npc('o', 'Old', { triggersReviewed: undefined })]);
        expect(prompt()).not.toContain('[POSSIBLE REACTIONS]');
        expect(r.reactions).toBeUndefined();
    });
});

describe('picks', () => {
    it('are capped at two, one per NPC, and pull the NPC into the prompt', async () => {
        const r = await recommend({ reactions: ['R1', 'R2', { id: 'r4' }, 'R5', 'R99', null] });
        expect(r.reactions).toEqual({ a: [0], b: [1] });
        expect(r.relevantNPCNames).toEqual(['Mara', 'Tom']);
    });
    it('an empty list means none; no list means keywords decide', async () => {
        expect((await recommend({ reactions: [] })).reactions).toEqual({});
        expect((await recommend({})).reactions).toBeUndefined();
    });
});

describe('payload', () => {
    const send = (pickedReactions?: Record<string, number[]>) => {
        const { messages } = buildPayload({
            settings: { presets: [], providers: [], activePresetId: '', contextLimit: 32000, aiTier: 'max' } as unknown as AppSettings,
            context: {} as GameContext, history: [], userMessage: 'I offer Mara gold.', npcLedger: ledger, onStageNpcIds: ['a'],
            recommendedNPCNames: ['Mara'], recommendedNPCDetail: { a: 'brief' }, pickedReactions,
        });
        return String(messages[messages.length - 1].content);
    };
    it('sends only what was picked, whatever keywords come up', () => {
        expect(send({ a: [0] })).toContain('Possible reaction (when Mara is doubted): Mara proves it');
        expect(send({ a: [0] })).not.toContain('Mara takes it');
        expect(send({})).not.toContain('Possible reaction');
    });
    it('goes by keyword without picks', () => {
        expect(send()).toContain('Possible reaction ON "gold": Mara takes it');
    });
});

describe('requested update', () => {
    it('keeps situation, keyword and action through the confirm dialog', () => {
        const value = ['when doubted [doubt] → proves it', 'when alone [] → leaves', 'gold → takes it'];
        const patch = buildAcceptedPatch(ledger[0], [{ field: 'behavioralTriggers', value } as unknown as UpdateProposal]);
        expect(patch.behavioralTriggers).toEqual([
            { when: 'when doubted', keyword: 'doubt', shift: 'proves it' },
            { when: 'when alone', keyword: '', shift: 'leaves' },
            { keyword: 'gold', shift: 'takes it' },
        ]);
    });
    it('drops half-filled reactions', () => {
        expect(parseTriggers([{ when: 'when x', keyword: '', shift: '' }, { keyword: '', shift: 'y' }])).toEqual([]);
    });
});
