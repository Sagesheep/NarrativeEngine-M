import type { LoreChunk } from '../../types';
import { uid } from '../../utils/uid';
import { storeAccess } from '../ports/store';
import { embeddingStorage } from '../storage/embeddingStorage';
import { relinkLore, writeLoreChunk } from './loreChunker';
import { indexLore } from './loreIndexer';

/** Saves the lore list, then brings the search index up to date with it. */
async function store(campaignId: string, chunks: LoreChunk[], changedId: string): Promise<void> {
    storeAccess().getState().setLoreChunks(chunks);
    const { saveLoreChunks } = await import('../../store/campaignStore');
    await saveLoreChunks(campaignId, chunks);
    // The old text's vector goes first: indexing skips entries that already have one.
    try {
        await embeddingStorage.deleteByTypeAndId(campaignId, 'lore', changedId);
        await indexLore(campaignId, chunks);
    } catch (e) { console.warn('[Lore] Re-indexing after an edit failed:', e); }
}

/** Adds an entry, or with `id` changes that one. Returns its id, or null when there was nothing to save. */
export async function saveLoreEntry(header: string, content: string, id?: string): Promise<string | null> {
    const { activeCampaignId, loreChunks } = storeAccess().getState();
    const base = id ? loreChunks.find(c => c.id === id) : undefined;
    if (!activeCampaignId || !header.trim() || !content.trim() || (id && !base)) return null;
    const entry = writeLoreChunk(header, content, base, `manual-${uid()}`);
    await store(activeCampaignId, relinkLore(base ? loreChunks.map(c => (c.id === id ? entry : c)) : [...loreChunks, entry]), entry.id);
    return entry.id;
}

export async function deleteLoreEntry(id: string): Promise<void> {
    const { activeCampaignId, loreChunks } = storeAccess().getState();
    if (!activeCampaignId) return;
    await store(activeCampaignId, relinkLore(loreChunks.filter(c => c.id !== id)), id);
}
