import { beforeEach, describe, expect, it, vi } from 'vitest';

const llmCall = vi.fn();
vi.mock('../../utils/llmCall', () => ({ llmCall: (...args: unknown[]) => llmCall(...args) }));

import { hasOldTriggers, parseTriggers, rewriteOldTriggers, triggerFires } from './npcTriggers';
import { backfillNPCDrives } from './npcDrives';
import { updateExistingNPCs } from './npcUpdater';
import { parseNPCsFromLore } from '../lore/loreNPCParser';
import type { LLMProvider, LoreChunk, NPCEntry } from '../../types';

const provider = { endpoint: 'http://x', modelName: 'm' } as LLMProvider;
const gesture = { keyword: 'being challenged', shift: 'Her fingers tighten on the folder.' };
const npc = (over: Partial<NPCEntry> = {}): NPCEntry => ({
    id: 'n1', name: 'Mitsuru', aliases: '', appearance: '', faction: '', storyRelevance: '', disposition: '', status: 'Alive',
    goals: '', voice: '', personality: 'dutiful', exampleOutput: '', affinity: 50, behavioralTriggers: [gesture], ...over,
});
const answer = (value: unknown) => llmCall.mockResolvedValueOnce(JSON.stringify(value));
beforeEach(() => llmCall.mockReset());

describe('triggerFires', () => {
    it('matches whole words, plurals and simple verb endings, in any case', () => {
        expect(triggerFires('order', 'He ORDERED them out.')).toBe(true);
        expect(triggerFires('late father', 'my late  father’s watch')).toBe(true);
        expect(triggerFires('war', 'a warm room')).toBe(false);
        expect(triggerFires('art', 'the start')).toBe(false);
    });
    it('takes alternatives, and scripts without spaces', () => {
        expect(triggerFires('money / debt', 'You owe a debt.')).toBe(true);
        expect(triggerFires('父', '彼の父は')).toBe(true);
        expect(triggerFires(' / ', 'anything')).toBe(false);
    });
});

describe('old triggers', () => {
    it('are the unmarked ones; the player character and empty lists are not', () => {
        expect(hasOldTriggers(npc())).toBe(true);
        expect(hasOldTriggers(npc({ triggersReviewed: true }))).toBe(false);
        expect(hasOldTriggers(npc({ isPC: true }))).toBe(false);
        expect(hasOldTriggers(npc({ behavioralTriggers: [] }))).toBe(false);
    });

    it('are rewritten and marked, for the right NPC', async () => {
        const update = vi.fn();
        const rewritten = [{ keyword: 'authority', shift: 'Defends the decision.' }];
        answer({ npcs: [{ npc: 2, behavioralTriggers: rewritten }] });
        await rewriteOldTriggers(provider, [npc(), npc({ id: 'n2', name: 'Shinjiro' })], update);
        expect(update.mock.calls).toEqual([['n2', { behavioralTriggers: rewritten, triggersReviewed: true }]]);
    });

    it('stay as they are when the answer is empty, unusable or missing', async () => {
        const update = vi.fn();
        answer({ npcs: [{ npc: 1, behavioralTriggers: [] }, { npc: 9, behavioralTriggers: [gesture] }, null] });
        await rewriteOldTriggers(provider, [npc()], update);
        expect(update).not.toHaveBeenCalled();
    });

    it('lose to an edit made while the call was running', async () => {
        const update = vi.fn();
        let current = npc();
        llmCall.mockImplementationOnce(async () => {
            current = npc({ behavioralTriggers: [{ keyword: 'mine', shift: 'My own text.' }], triggersReviewed: true });
            return JSON.stringify({ npcs: [{ npc: 1, behavioralTriggers: [{ keyword: 'a', shift: 'b' }] }] });
        });
        await rewriteOldTriggers(provider, [npc()], update, () => current);
        expect(update).not.toHaveBeenCalled();
    });

    it('make no call when nothing is due', async () => {
        await rewriteOldTriggers(provider, [npc({ triggersReviewed: true })], vi.fn());
        expect(llmCall).not.toHaveBeenCalled();
    });
});

describe('writers', () => {
    it('parseTriggers drops malformed entries', () => {
        expect(parseTriggers([null, 'x', { keyword: ' a ', shift: ' b ' }, { keyword: 'c' }])).toEqual([{ keyword: 'a', shift: 'b' }]);
        expect(parseTriggers('nope')).toEqual([]);
    });

    it('the drives backfill keeps triggers an NPC already has, and writes marked ones otherwise', async () => {
        const update = vi.fn();
        const reply = { coreWant: 'x', behavioralTriggers: [{ keyword: 'money', shift: 'Refuses it.' }] };
        answer(reply); answer(reply);
        await backfillNPCDrives(provider, [], [npc(), npc({ id: 'n2', behavioralTriggers: undefined })], update);
        expect(update.mock.calls[0][1]).not.toHaveProperty('behavioralTriggers');
        expect(update.mock.calls[1][1]).toMatchObject({ behavioralTriggers: reply.behavioralTriggers, triggersReviewed: true });
        expect(String(llmCall.mock.calls[0][1])).not.toMatch(/PHYSICAL\/VERBAL/);
    });

    it('the per-turn updater can no longer replace triggers', async () => {
        const update = vi.fn();
        answer({ updates: [{ name: 'Mitsuru', changes: { status: 'Missing', behavioralTriggers: [gesture] } }], tones: [] });
        await updateExistingNPCs(provider, [], [npc()], update);
        const patches = update.mock.calls.map(c => c[1]);
        expect(patches.some(p => p.status === 'Missing')).toBe(true);
        expect(patches.some(p => 'behavioralTriggers' in p)).toBe(false);
    });

    it('triggers written in a lore file count as reviewed', () => {
        const chunk = (content: string) => ({ id: 'c', header: 'CHARACTER — Rin', content, category: 'character', tokens: 1 } as unknown as LoreChunk);
        const [withT] = parseNPCsFromLore([chunk('**Name:** Rin\n**Disposition:** calm\n**BehavioralTriggers:** [debt: pays it at once]')]);
        const [without] = parseNPCsFromLore([chunk('**Name:** Rin\n**Disposition:** calm')]);
        expect(withT).toMatchObject({ behavioralTriggers: [{ keyword: 'debt', shift: 'pays it at once' }], triggersReviewed: true });
        expect(without).not.toHaveProperty('triggersReviewed');
    });
});
