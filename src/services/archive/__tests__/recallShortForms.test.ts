import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clear, set } from 'idb-keyval';
import type { ArchiveIndexEntry, ChatMessage, LLMProvider } from '../../../types';
import type { TurnState } from '../../turn/turnTypes';

const llmCall = vi.hoisted(() => vi.fn());
vi.mock('../../../utils/llmCall', () => ({ llmCall }));

import { fetchRecallScenes } from '../archiveMemory';
import { analyzeScene } from '../sceneAnalysis';
import { archiveStorage } from '../../storage/archiveStorage';
import { archiveRecallStage, scenesInHistory } from '../../turn/stages/archiveRecallStage';

const CID = 'c1';
const entry = (sceneId: string, over: Partial<ArchiveIndexEntry> = {}): ArchiveIndexEntry => ({
    sceneId, timestamp: 1, keywords: [], npcsMentioned: ['Therese'], npcStrengths: { Therese: 1 }, userSnippet: '',
    definition: `Therese meets Grey in place ${sceneId}.`, tags: {}, ...over,
});
const long = (word: string) => `${word} `.repeat(700);
const marker = (id: string): ChatMessage => ({ id: `m${id}`, role: 'system', name: 'scene-marker', content: `Scene ${id}`, timestamp: 1 });
const provider = { endpoint: 'https://x', modelName: 'm' } as LLMProvider;

beforeEach(async () => {
    llmCall.mockReset();
    await clear();
    await set(`${CID}_scenes`, ['001', '002', '003', '004'].map(sceneId => ({ sceneId, userContent: 'go', assistantContent: long('gold'), timestamp: 1 })));
});

describe('fetchRecallScenes', () => {
    it('gives the best scene in full and the rest as one line, oldest first', async () => {
        const index = ['001', '002', '003'].map(id => entry(id));
        const scenes = await fetchRecallScenes(CID, ['002', '003', '001'], 1200, index);
        expect(scenes.map(s => [s.sceneId, s.form])).toEqual([['001', 'short'], ['002', 'full'], ['003', 'short']]);
        expect(scenes[0].content).toBe('Therese meets Grey in place 001.');
        expect(scenes.reduce((n, s) => n + s.tokens, 0)).toBeLessThanOrEqual(1200);
    });
});

describe('archiveRecallStage', () => {
    const recall = (index: ArchiveIndexEntry[], messages: ChatMessage[], aiTier: 'lite' | 'pro' = 'pro') => archiveRecallStage({
        state: {
            settings: { contextLimit: 8192, aiTier }, archiveIndex: index, npcLedger: [], activeCampaignId: CID, chapters: [],
            semanticFacts: [], pinnedChapterIds: [], condenser: { condensedUpToIndex: -1 },
        } as unknown as TurnState,
        finalInput: 'I ask Therese about the deal.', messages, semanticArchiveHits: [], semanticArchiveIds: undefined, plannerFilters: undefined,
        utilityLLM: { endpoint: () => provider, call: vi.fn() },
    });
    const index = ['001', '002', '003', '004'].map(id => entry(id));

    it('recalls the picked scene in full and skips scenes still in the chat', async () => {
        llmCall.mockImplementation(async (_p: unknown, prompt: string) => `[${/\[(\d)\] Therese meets Grey in place 001/.exec(prompt)![1]}]`);
        const { scenes } = await recall(index, [marker('004')]);
        expect(scenes.find(s => s.form === 'full')?.sceneId).toBe('001');
        expect(scenes.map(s => s.sceneId)).toEqual(['001', '002', '003']);
        expect(llmCall.mock.calls[0][1]).not.toContain('place 004');
    });

    it('does not call the picker on Lite', async () => {
        expect((await recall(index, [], 'lite')).scenes.length).toBeGreaterThan(0);
        expect(llmCall).not.toHaveBeenCalled();
    });

    it('counts only uncondensed scenes as in the chat', () => {
        expect([...scenesInHistory([marker('001'), marker('002')], 0)]).toEqual(['002']);
    });
});

describe('analyzeScene', () => {
    it('keeps valid notes and only the resolved hooks it offered', async () => {
        llmCall.mockResolvedValue(JSON.stringify({
            definition: 'Grey promises Therese his findings in the Soll study.', tags: { conversation: 3, invented: 3 },
            hooks: [{ type: 'promise', with: ['Therese'], what: 'Findings first.' }], resolvedHooks: ['001:0', '999:0'], events: [],
        }));
        const open = [{ id: '001:0', type: 'debt' as const, with: ['Therese'], what: 'Owes gold.', status: 'open' as const }];
        const result = await analyzeScene(provider, 'text', '005', { openHooks: open });
        expect(result).toMatchObject({ tags: { conversation: 3 }, resolvedHookIds: ['001:0'], hooks: [{ id: '005:0', status: 'open' }] });
        expect(result!.definition).toContain('Soll study');
    });
});

describe('index storage', () => {
    it('keeps both changes when two jobs save at once, and reopens a thread when its closing scene is removed', async () => {
        const hook = { id: '001:0', type: 'debt' as const, with: ['Therese'], what: 'Owes gold.', status: 'closed' as const, closedBy: '003' };
        await set(`${CID}_archive_index`, [entry('001', { hooks: [hook] }), entry('002'), entry('003')]);
        await Promise.all([
            archiveStorage.patchIndex(CID, () => [{ sceneId: '002', importance: 9 }]),
            archiveStorage.patchIndex(CID, () => [{ sceneId: '002', definition: 'New note.' }]),
        ]);
        expect((await archiveStorage.getIndex(CID))[1]).toMatchObject({ importance: 9, definition: 'New note.' });
        await archiveStorage.deleteFrom(CID, '003');
        expect((await archiveStorage.getIndex(CID))[0].hooks![0]).toMatchObject({ status: 'open', closedBy: undefined });
    });
});
