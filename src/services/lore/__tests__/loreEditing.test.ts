import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoreChunk } from '../../../types';

const embedding = vi.hoisted(() => ({ deleteByTypeAndId: vi.fn(async () => {}) }));
const indexLore = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../../storage/embeddingStorage', () => ({ embeddingStorage: embedding }));
vi.mock('../loreIndexer', async importOriginal => ({ ...await importOriginal<object>(), indexLore }));

import { getLoreChunks } from '../../../store/campaignStore';
import { setStoreAccess } from '../../ports/store';
import { chunkLoreFile, keepManualLore } from '../loreChunker';
import { deleteLoreEntry, saveLoreEntry } from '../loreEditing';
import { retrieveRelevantLore } from '../loreRetriever';

const FILE = '## The Red Inn\nA quiet inn run by Marta Vale.\n\n## Old Keep\nA ruined fort above the valley.';
const store = { activeCampaignId: 'c' as string | null, loreChunks: [] as LoreChunk[], setLoreChunks: (chunks: LoreChunk[]) => { store.loreChunks = chunks; } };

beforeEach(() => {
    vi.clearAllMocks();
    store.activeCampaignId = 'c';
    store.loreChunks = chunkLoreFile(FILE);
    setStoreAccess({ getState: () => store as never, setState: () => {} });
});

describe('lore editing', () => {
    it('adds an entry that is saved, indexed and found by its name', async () => {
        const id = await saveLoreEntry(' Zarkanel Order ', 'Monks who guard the Old Keep.');
        const added = store.loreChunks.find(c => c.id === id)!;
        expect(added).toMatchObject({ header: 'Zarkanel Order', manual: true, activationModes: ['vector', 'keyword'], linkedEntities: ['Old Keep'] });
        expect(added.tokens).toBeGreaterThan(0);
        expect(await getLoreChunks('c')).toHaveLength(3);
        expect(indexLore).toHaveBeenCalledWith('c', store.loreChunks);
        const found = retrieveRelevantLore(store.loreChunks, 'I ask about the Zarkanel monks', 4000);
        expect(JSON.stringify(found)).toContain('Zarkanel Order');
    });

    it('changes the text, keeps the settings, and drops the old search vector', async () => {
        const [inn] = store.loreChunks;
        store.loreChunks = store.loreChunks.map(c => (c.id === inn.id ? { ...c, priority: 9, triggerKeywords: ['marta'], activationModes: ['keyword'], embeddedModelId: 'old' } : c));
        await saveLoreEntry('The Red Inn', 'It burned down.', inn.id);
        expect(store.loreChunks[0]).toMatchObject({ id: inn.id, content: 'It burned down.', priority: 9, triggerKeywords: ['marta'], activationModes: ['keyword'], embeddedModelId: undefined });
        expect(embedding.deleteByTypeAndId).toHaveBeenCalledWith('c', 'lore', inn.id);
    });

    it('deletes one entry and its vector', async () => {
        const [inn, keep] = store.loreChunks;
        await deleteLoreEntry(inn.id);
        expect(store.loreChunks.map(c => c.id)).toEqual([keep.id]);
        expect(await getLoreChunks('c')).toHaveLength(1);
        expect(embedding.deleteByTypeAndId).toHaveBeenCalledWith('c', 'lore', inn.id);
    });

    it('saves nothing without text, a campaign, or the entry it should change', async () => {
        expect(await saveLoreEntry('Title', '  ')).toBeNull();
        expect(await saveLoreEntry('Title', 'Text', 'gone')).toBeNull();
        store.activeCampaignId = null;
        expect(await saveLoreEntry('Title', 'Text')).toBeNull();
        expect(store.loreChunks).toHaveLength(2);
    });

    it('a new lore file keeps entries written in the app', async () => {
        await saveLoreEntry('Zarkanel Order', 'Monks.');
        expect(keepManualLore(chunkLoreFile('## New Place\nSomewhere.'), store.loreChunks).map(c => c.header)).toEqual(['New Place', 'Zarkanel Order']);
    });
});
