import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clear, set } from 'idb-keyval';
import type { ArchiveIndexEntry, GameContext, NPCEntry, RelationshipMemoryRecord } from '../../../types';
import type { TurnState } from '../turnTypes';

const llmCall = vi.hoisted(() => vi.fn());
vi.mock('../../../utils/llmCall', async importOriginal => ({ ...await importOriginal<object>(), llmCall }));

import { queueRelationshipMemory } from '../postTurn/relationshipStage';
import { relationshipStanceStage } from '../stages/relationshipStanceStage';
import { clearRelationshipStanceCache } from '../../npc/relationshipStance';
import { buildPayload } from '../../payload/payloadBuilder';
import { exportBundle, importBundle } from '../../campaignBundle';
import { offlineStorage } from '../../storage';

const CID = 'c1';
const npc = (id: string, name: string, over: Partial<NPCEntry> = {}) => ({ id, name, aliases: '', status: 'Alive', pcRelation: 2, affinity: 50, ...over }) as NPCEntry;
const ledger = [npc('n1', 'Therese'), npc('n2', 'Rin'), npc('pc', 'Grey', { isPC: true })];
const record = (over: Partial<RelationshipMemoryRecord> = {}): RelationshipMemoryRecord => ({
    sceneId: '001', subject: 'n1', target: 'MC', mood: 'tender', impact: 'formative', event: 'pulled her from the river', outcome: 'clung to him', themes: ['safety'], kind: '', source: 'recorded', ...over,
});
const context = { relationshipMemory: true } as GameContext;
const provider = { endpoint: 'https://x', modelName: 'm' };
const state = (over: Record<string, unknown> = {}) => ({
    settings: { aiTier: 'pro', contextLimit: 32000 }, context, npcLedger: ledger, onStageNpcIds: ['n1', 'n2'], activeCampaignId: CID,
    archiveIndex: [], getUtilityEndpoint: () => provider, ...over,
}) as unknown as TurnState;
const index = (ids: string[], timestamp = 5) => set(`${CID}_archive_index`, ids.map(sceneId => ({ sceneId, timestamp, keywords: [], npcsMentioned: [], userSnippet: '' }) as ArchiveIndexEntry));
const answer = JSON.stringify({ records: [{ subject: 'Therese', target: 'MC', mood: 'tender', impact: 'formative', event: 'gave her his coat', outcome: 'smiled at him', themes: ['affection'], kind: 'care', changed: 'trusts him more' }] });

beforeEach(async () => { llmCall.mockReset(); clearRelationshipStanceCache(); await clear(); });

describe('recording', () => {
    const queue = (over: Record<string, unknown> = {}) => queueRelationshipMemory({
        state: state(over), campaignId: CID, sceneId: '002', archivedAt: 5, sceneText: 'Grey gives Therese his coat.', presentIds: ['n1', 'pc'], npcLedger: ledger,
    });

    it('saves what the model reports for the scene', async () => {
        await index(['002']);
        llmCall.mockResolvedValue(answer);
        queue();
        await vi.waitFor(async () => expect((await offlineStorage.relationships.get(CID)).npcToMc).toHaveLength(1));
        expect((await offlineStorage.relationships.get(CID)).npcToMc[0]).toMatchObject({ sceneId: '002', subject: 'n1', target: 'MC', event: 'gave her his coat' });
        expect(llmCall.mock.calls[0][1]).toContain('Grey (player character)');
    });

    it('drops the result when the scene was replaced meanwhile', async () => {
        await index(['002'], 99);
        llmCall.mockResolvedValue(answer);
        queue();
        await vi.waitFor(() => expect(llmCall).toHaveBeenCalled());
        await new Promise(r => setTimeout(r, 30));
        expect((await offlineStorage.relationships.get(CID)).npcToMc).toEqual([]);
    });

    it('makes no call while the switch is off or on Lite', async () => {
        queue({ context: {} });
        queue({ settings: { aiTier: 'lite' } });
        await new Promise(r => setTimeout(r, 20));
        expect(llmCall).not.toHaveBeenCalled();
    });
});

describe('using the memories', () => {
    it('gives a stance only to NPCs who remember something, and it replaces their like/dislike word', async () => {
        await offlineStorage.relationships.set(CID, { npcToMc: [record()], npcToNpc: [] });
        llmCall.mockRejectedValue(new Error('down'));
        const stances = await relationshipStanceStage({ state: state(), finalInput: 'I wave.', messages: [], utilityLLM: { endpoint: () => provider as never, call: vi.fn() } });
        expect(stances.map(s => s.npcId)).toEqual(['n1']);

        const send = (relationshipStances: typeof stances) => String(buildPayload({
            settings: { contextLimit: 32000 } as never, context, history: [], userMessage: 'I wave to Therese and Rin.', npcLedger: ledger, onStageNpcIds: ['n1', 'n2'], relationshipStances,
        }).messages.at(-1)!.content);
        const text = send(stances);
        expect(text).toContain('[NPC STANCES]');
        expect(text).toContain('pulled her from the river');
        expect(text.match(/\[Aff:/g)).toHaveLength(1);
        expect(send([])).not.toContain('[NPC STANCES]');
        expect(send([]).match(/\[Aff:/g)).toHaveLength(2);
    });
});

describe('keeping the memories', () => {
    it('forgets removed scenes but keeps hand-written memories', async () => {
        await index(['001', '002']);
        await offlineStorage.relationships.set(CID, { npcToMc: [record(), record({ sceneId: '002' }), record({ sceneId: '002', source: 'user' })], npcToNpc: [] });
        await offlineStorage.archive.deleteFrom(CID, '002');
        expect((await offlineStorage.relationships.get(CID)).npcToMc.map(r => [r.sceneId, r.source])).toEqual([['001', 'recorded'], ['002', 'user']]);
    });

    it('moves memories when two NPCs are merged', async () => {
        await offlineStorage.relationships.set(CID, { npcToMc: [record()], npcToNpc: [record({ target: 'n2' })] });
        await offlineStorage.relationships.moveNpc(CID, 'n1', 'n2');
        const moved = await offlineStorage.relationships.get(CID);
        expect(moved.npcToMc[0].subject).toBe('n2');
        expect(moved.npcToNpc).toEqual([]);
    });

    it('survives export and import, with the canon facts', async () => {
        await set('campaigns', [{ id: CID, name: 'Test' }]);
        await set(`divergence_${CID}`, { entries: [{ id: 'f1' }], version: 2 });
        await offlineStorage.relationships.set(CID, { npcToMc: [record()], npcToNpc: [] });
        const copy = await importBundle(JSON.parse(JSON.stringify(await exportBundle(CID))));
        expect(copy).not.toBe(CID);
        expect((await offlineStorage.relationships.get(copy)).npcToMc).toHaveLength(1);
        expect((await exportBundle(copy)).divergenceRegister?.entries).toHaveLength(1);
    });
});
