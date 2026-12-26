/**
 * Archive stage — extracted from turnPostProcess.ts (W10).
 * Index patching, NPC validation, auto-enable character profile.
 */

import type { ArchiveIndexEntry, NPCEntry, WitnessSource } from '../../../types';
import type { TurnState, TurnCallbacks } from '../turnTypes';
import { tierAllows, NPC_UPDATE_COOLDOWN } from '../aiTier';
import { api } from '../../apiClient';
import { updateExistingNPCs, backfillNPCDrives, populateAgencyFields } from '../../chatEngine';
import { extractNPCNames, classifyNPCNames, validateNPCCandidates, filterUpdatableNPCs, isAgencyEligible, completeShortWant, drawShortWants, hasOldTriggers, rewriteOldTriggers } from '../../npc';
import { backgroundQueue } from '../../infrastructure';
import { rateImportance } from '../../archive';
import { analyzeScene } from '../../archive/sceneAnalysis';
import { closeHookPatches, hooksNamedInText, openHooks } from '../../archive/sceneTags';
import { parsePresentHeader, resolveNPCIds, auxWitnessFallback, tryWithFallback } from './witnessStage';

export function queueIndexPatch(state: TurnState, callbacks: TurnCallbacks, appendedSceneId: string | undefined, displayInput: string, lastAssistantContent: string, npcLedger: NPCEntry[], activeCampaignId: string): void {
    if (!appendedSceneId) return;
    const sceneId = appendedSceneId;
    const userText = displayInput;
    const gmText = lastAssistantContent;
    const npcLedgerSnap = npcLedger;
    const cid = activeCampaignId;
    const summarizerProvider = state.getFreshSummarizerProvider?.();
    const storyProvider = state.getFreshProvider();
    const headerNames = parsePresentHeader(gmText);
    // A 👥 field is trusted as written, even when it names nobody on the ledger;
    // the fallbacks below run only when the reply has no 👥 field at all.
    const headerIds = headerNames === null ? null : resolveNPCIds(headerNames, npcLedgerSnap);
    backgroundQueue.push('Index-Patch', async () => {
        // Only what this job decides; saved in one step at the end, because other jobs change the index meanwhile.
        const patch: Partial<ArchiveIndexEntry> = {};
        const index = await api.archive.getIndex(cid);
        const entry = index.find(e => e.sceneId === sceneId);
        if (!entry) return;
        const ratingProvider = summarizerProvider ?? storyProvider;
        if (ratingProvider && tierAllows(state.settings.aiTier, 'importanceRating')) {
            try {
                const recentMsgs = state.getMessages();
                const llmImportance = await tryWithFallback('ImportanceRater',
                    () => rateImportance(ratingProvider, userText, gmText, recentMsgs),
                    () => storyProvider ? rateImportance(storyProvider, userText, gmText, recentMsgs) : Promise.resolve(3));
                if (llmImportance !== entry.importance) patch.importance = llmImportance;
            } catch (e) { console.warn('[TurnPostProcess] Importance rating failed:', e); }
        }
        if (headerIds !== null) {
            patch.npcsWitnessed = headerIds.length > 0 ? headerIds : undefined;
            patch.witnessSource = 'header';
        } else {
            let resolvedIds: string[] = []; let source: WitnessSource = 'empty';
            const extractionProvider = state.getExtractionProvider?.();
            if (tierAllows(state.settings.aiTier, 'witnessAux') && extractionProvider?.endpoint) {
                try { const auxIds = await auxWitnessFallback(gmText, npcLedgerSnap, extractionProvider); if (auxIds.length > 0) { resolvedIds = auxIds; source = 'aux_fallback'; } } catch { }
            }
            if (resolvedIds.length === 0) {
                const bodyNames = extractNPCNames(gmText);
                const { existingNpcs } = classifyNPCNames(bodyNames, npcLedgerSnap);
                resolvedIds = existingNpcs.map(n => n.id);
                source = resolvedIds.length > 0 ? 'body_fallback' : 'empty';
            }
            patch.npcsWitnessed = resolvedIds.length > 0 ? resolvedIds : undefined;
            patch.witnessSource = source;
        }
        callbacks.setArchiveIndex(await api.archive.patchIndex(cid, () => [{ sceneId, ...patch }]));
    }).catch((e) => console.warn('[TurnPostProcess] Index-Patch queue push failed:', e));
}

/** One background call per scene: its one-line definition, events, tags and story hooks.
 *  Recall, the Director and relationship memory all read what it saves. */
export function queueSceneAnalysis(state: TurnState, callbacks: TurnCallbacks, sceneId: string, displayInput: string, gmText: string, activeCampaignId: string): void {
    const provider = state.getFreshSummarizerProvider?.() ?? state.getFreshProvider();
    if (!provider || !tierAllows(state.settings.aiTier, 'sceneAnalysis')) return;
    backgroundQueue.push('Scene-Analysis', async () => {
        const sceneText = `${displayInput}\n\n${gmText}`;
        const known = openHooks((await api.archive.getIndex(activeCampaignId)).filter(e => e.sceneId !== sceneId));
        const analysis = await analyzeScene(provider, sceneText, sceneId, { openHooks: hooksNamedInText(known, sceneText) });
        if (!analysis) return;
        callbacks.setArchiveIndex(await api.archive.patchIndex(activeCampaignId, index => {
            const entry = index.find(e => e.sceneId === sceneId);
            if (!entry) return []; // the scene was rolled back meanwhile
            return [{
                sceneId,
                // Events from the chapter seal are better informed, so they are never replaced.
                ...(!entry.events?.length && analysis.events.length > 0 ? { events: analysis.events } : {}),
                tags: analysis.tags,
                hooks: analysis.hooks,
                ...(analysis.definition ? { definition: analysis.definition } : {}),
            }, ...closeHookPatches(index, analysis.resolvedHookIds, sceneId)];
        }));
    }).catch((e) => console.warn('[TurnPostProcess] Scene analysis failed:', e));
}

export function queueNPCValidation(state: TurnState, callbacks: TurnCallbacks, extractedNames: string[], npcLedger: NPCEntry[], lastAssistantContent: string, activeCampaignId: string): void {
    if (extractedNames.length === 0 || !tierAllows(state.settings.aiTier, 'npcValidate')) return;
    backgroundQueue.push('NPC-Validate', async () => {
        const provider = state.getExtractionProvider?.() ?? state.getFreshProvider();
        const validatedNames = provider ? await validateNPCCandidates(provider, extractedNames, lastAssistantContent) : extractedNames;
        if (validatedNames.length === 0) return;
        const { newNames, existingNpcs: existingNpcsToUpdate } = classifyNPCNames(validatedNames, npcLedger);
        const allMsgs = state.getMessages();
        if (newNames.length > 0) callbacks.addNpcSuggestions?.(newNames, lastAssistantContent);
        for (const npc of existingNpcsToUpdate) {
            if (!isAgencyEligible(npc)) continue;
            const short = npc.wants?.short;
            if (!short || short.length === 0) continue;
            const trimmed = completeShortWant(npc.wants!, short[0]);
            const drawn = drawShortWants({ matureMode: state.settings.matureMode ?? false, traits: npc.traits ?? [], count: 4 });
            const replenished = [...trimmed.short];
            for (const w of drawn) { if (replenished.length >= 4) break; if (!replenished.includes(w)) replenished.push(w); }
            callbacks.updateNPC(npc.id, { wants: { ...npc.wants!, short: replenished } });
        }
        if (existingNpcsToUpdate.length > 0 && tierAllows(state.settings.aiTier, 'npcUpdate')) {
            const oldTriggers = existingNpcsToUpdate.filter(hasOldTriggers);
            const triggerProvider = oldTriggers.length > 0 ? state.getFreshSummarizerProvider?.() ?? state.getFreshProvider() : undefined;
            if (triggerProvider) backgroundQueue.push('NPC-Trigger-Rewrite', () => rewriteOldTriggers(triggerProvider, oldTriggers, callbacks.updateNPC, callbacks.getNpc)).catch((e) => console.warn('[TurnPostProcess] NPC trigger rewrite failed:', e));
            const archiveIndex = state.archiveIndex;
            const sceneNow = archiveIndex.length > 0 ? parseInt(archiveIndex[archiveIndex.length - 1].sceneId, 10) || 0 : 0;
            const cooldown = NPC_UPDATE_COOLDOWN[state.settings.aiTier ?? 'pro'];
            const onStageIds = existingNpcsToUpdate.map(n => n.id);
            const npcsEligibleForUpdate = filterUpdatableNPCs(existingNpcsToUpdate, { recentlyMentionedIds: onStageIds }).filter(npc => sceneNow - (npc.lastUpdateScene ?? -Infinity) >= cooldown);
            if (npcsEligibleForUpdate.length > 0) {
                const updateProvider = state.getFreshSummarizerProvider?.() ?? state.getFreshProvider();
                if (updateProvider) {
                    updateExistingNPCs(updateProvider, allMsgs, npcsEligibleForUpdate, callbacks.updateNPC, activeCampaignId)
                        .then(() => { for (const npc of npcsEligibleForUpdate) callbacks.updateNPC(npc.id, { lastUpdateScene: sceneNow }); })
                        .catch((e) => console.warn('[TurnPostProcess] updateExistingNPCs failed:', e));
                }
            }
            if (tierAllows(state.settings.aiTier, 'drivesBackfill')) {
                const npcsNeedingDrives = existingNpcsToUpdate.filter(n => !n.drives);
                if (npcsNeedingDrives.length > 0) {
                    const backfillProvider = state.getFreshSummarizerProvider?.() ?? state.getFreshProvider();
                    if (backfillProvider) backgroundQueue.push('NPC-Drives-Backfill', () => backfillNPCDrives(backfillProvider, allMsgs, npcsNeedingDrives, callbacks.updateNPC)).catch((e) => console.warn('[TurnPostProcess] NPC drives backfill failed:', e));
                }
                const npcsNeedingAgency = existingNpcsToUpdate.filter(n => !n.populated && isAgencyEligible(n));
                if (npcsNeedingAgency.length > 0) {
                    const agencyProvider = state.getFreshSummarizerProvider?.() ?? state.getFreshProvider();
                    if (agencyProvider) backgroundQueue.push('NPC-Agency-Fill', () => populateAgencyFields(agencyProvider, allMsgs, npcsNeedingAgency, callbacks.updateNPC, state.settings.matureMode ?? false)).catch((e) => console.warn('[TurnPostProcess] NPC agency fill failed:', e));
                }
            }
        }
    }).catch((e) => console.warn('[TurnPostProcess] NPC-Validate queue push failed:', e));
}

export function autoEnableCharacterProfile(state: TurnState, callbacks: TurnCallbacks, npcLedger: NPCEntry[]): void {
    if (state.context.characterProfileActive) return;
    if (state.context.characterProfileUserDisabled) return;
    const pc = npcLedger.find(n => n.isPC);
    if (!pc) return;
    const profile = state.context.characterProfile ?? { identity: {}, activeTraits: [] };
    const identity = profile.identity ?? {};
    const seededIdentity = { ...identity, name: identity.name || pc.name, archetype: identity.archetype ?? pc.archetype };
    callbacks.updateContext({ characterProfileActive: true, characterProfile: { ...profile, identity: seededIdentity } });
    console.log(`[B3] Auto-enabled characterProfileActive; seeded identity.name from PC "${pc.name}"`);
}
