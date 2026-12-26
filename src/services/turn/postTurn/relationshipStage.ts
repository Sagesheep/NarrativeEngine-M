import type { GameContext, NPCEntry } from '../../../types';
import { tierAllows } from '../aiTier';
import type { TurnState } from '../turnTypes';
import { backgroundQueue } from '../../infrastructure';
import { modelCallFor } from '../../llm/modelCall';
import { mergeRelationshipMemoryCollections, rateRelationshipMemory, type MemoryPlayer } from '../../archive/relationshipMemory';
import { nextMemoriesToSort, sortMemories } from '../../archive/relationshipMemoryThemes';
import { offlineStorage } from '../../storage';

/** Nothing waits on a rating, so it gets time for a slow start or a rate limit. */
const RATING_TIMEOUT_MS = 60_000;

/** The player character: their ledger entry, else the name on the character sheet. */
export function memoryPlayer(ledger: readonly NPCEntry[], context: GameContext): MemoryPlayer | null {
    const entry = ledger.find(n => n.isPC);
    if (entry) return { name: entry.name, aliases: entry.aliases };
    const name = context.characterProfile?.identity?.name?.trim();
    return name ? { name, aliases: '' } : null;
}

/** Records in the background what the NPCs in a finished scene will remember of it. */
export function queueRelationshipMemory(args: {
    state: TurnState; campaignId: string; sceneId: string; archivedAt: number;
    sceneText: string; presentIds: readonly string[]; npcLedger: NPCEntry[];
}): void {
    const { state, campaignId, sceneId, archivedAt, npcLedger } = args;
    const provider = state.getUtilityEndpoint?.() ?? state.getFreshSummarizerProvider?.();
    const present = npcLedger.filter(n => args.presentIds.includes(n.id) && !n.isPC && !n.archived);
    if (state.context.relationshipMemory !== true || !tierAllows(state.settings.aiTier, 'relationshipMemory') || !provider?.endpoint || present.length === 0) return;
    const player = memoryPlayer(npcLedger, state.context);
    const modelCall = modelCallFor(provider);

    backgroundQueue.push('Relationship-Memory', async () => {
        const known = await offlineStorage.relationships.get(campaignId);
        const fresh = await rateRelationshipMemory(
            sceneId, args.sceneText,
            { presentNames: [...present.map(n => n.name), ...(player ? [player.name] : [])], onStageNpcs: present, playerCharacter: player },
            request => modelCall({ ...request, timeoutMs: RATING_TIMEOUT_MS }),
            [...known.npcToMc, ...known.npcToNpc],
        );
        for (const fault of fresh.faults) console.warn(`[RelationshipMemory] Scene ${sceneId}: ${fault.message}`);
        if (fresh.npcToMc.length + fresh.npcToNpc.length === 0) return;
        // A scene rolled back meanwhile leaves its number to a new scene; the time tells them apart.
        const scene = (await offlineStorage.archive.getIndex(campaignId)).find(e => e.sceneId === sceneId);
        if (!scene || scene.timestamp !== archivedAt) return;
        await offlineStorage.relationships.update(campaignId, now => mergeRelationshipMemoryCollections(now.npcToMc, now.npcToNpc, fresh));
    }).catch(e => console.warn('[RelationshipMemory] Rating failed:', e));

    // Memories without a theme (hand-written, or the model left it out) get one here.
    backgroundQueue.push('Relationship-Themes', async () => {
        const batch = nextMemoriesToSort((await offlineStorage.relationships.get(campaignId)).npcToMc, present.map(n => n.id));
        if (batch.length === 0) return;
        const sorted = await sortMemories(batch, modelCall);
        const text = (r: typeof batch[number]) => JSON.stringify(r);
        const byText = new Map([...sorted].map(([record, found]) => [text(record), found]));
        await offlineStorage.relationships.update(campaignId, now => ({
            ...now,
            npcToMc: now.npcToMc.map(r => ({ ...r, ...byText.get(text(r)) })),
        }));
    }).catch(e => console.warn('[RelationshipMemory] Sorting failed:', e));
}
