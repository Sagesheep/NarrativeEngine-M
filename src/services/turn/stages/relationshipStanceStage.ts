import type { ChatMessage, RelationshipStance } from '../../../types';
import { modelCallFor } from '../../llm/modelCall';
import {
    buildRelationshipStanceSceneContext, computeRelationshipStances, currentRelationshipSceneId, sceneKeyForRelationshipStance,
} from '../../npc/relationshipStance';
import { offlineStorage } from '../../storage';
import { memoryPlayer } from '../postTurn/relationshipStage';
import type { TurnState, UtilityLLM } from '../turnTypes';

/** How each NPC here who remembers the player stands toward them now. Never rejects. */
export async function relationshipStanceStage(args: {
    state: TurnState; finalInput: string; messages: ChatMessage[]; utilityLLM: UtilityLLM;
}): Promise<RelationshipStance[]> {
    const { state, finalInput, messages, utilityLLM } = args;
    const { context, activeCampaignId, npcLedger } = state;
    if (context.relationshipMemory !== true || !activeCampaignId || !state.onStageNpcIds?.length) return [];
    try {
        const { npcToMc } = await offlineStorage.relationships.get(activeCampaignId);
        // Someone with no memories yet has nothing to add to their normal profile.
        const onStageNpcIds = state.onStageNpcIds.filter(id => npcToMc.some(r => r.subject === id));
        if (onStageNpcIds.length === 0) return [];
        const sceneNote = context.sceneNoteActive ? context.sceneNote : '';
        const place = context.locationLedger?.find(l => l.id === context.currentPlaceId);
        const provider = utilityLLM.endpoint();
        return await computeRelationshipStances({
            campaignId: activeCampaignId,
            aiTier: state.settings.aiTier,
            npcs: npcLedger,
            onStageNpcIds,
            relationshipMemoriesNpcToMc: npcToMc,
            playerCharacter: memoryPlayer(npcLedger, context),
            sceneId: currentRelationshipSceneId(state.archiveIndex.map(e => e.sceneId)),
            sceneKey: sceneKeyForRelationshipStance({ onStageNpcIds, sceneNote, currentPlaceId: context.currentPlaceId, currentFeature: context.currentFeature }),
            sceneMood: 'logistical',
            sceneContext: buildRelationshipStanceSceneContext({ finalInput, sceneNote, currentPlace: place?.name, currentFeature: context.currentFeature, recentMessages: messages.slice(-6) }),
            messages,
            modelCall: provider?.endpoint ? modelCallFor(provider) : undefined,
        });
    } catch (err) {
        console.warn('[RelationshipStance] Skipped this turn:', err);
        return [];
    }
}
