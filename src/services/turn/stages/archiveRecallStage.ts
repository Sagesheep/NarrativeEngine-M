import type { ArchiveChapter, ArchiveScene, ChatMessage } from '../../../types';
import type { SearchHit } from '../../embedding/vectorSearch';
import type { TurnState, UtilityLLM } from '../turnTypes';
import type { PlannerResult } from './plannerStage';
import { retrieveArchiveMemory, fetchArchiveScenes, fetchRecallScenes, recallShortForm, recallWithChapterFunnel } from '../../archive';
import { getDivergenceSceneIds, EMPTY_REGISTER } from '../../campaign-state';
import { countTokens } from '../../infrastructure';
import { applyRecallPicks, runRecallPicker, PICKER_CANDIDATES } from '../../archive/recallPicker';
import { tierAllows } from '../aiTier';

// How long to wait for the chapter funnel before falling back to flat recall.
// On timeout the funnel is aborted (so its remaining validation calls stop
// spending) and flat recall runs instead — never a turn with zero archive
// memory (AUDIT F1).
const FUNNEL_RACE_TIMEOUT_MS = 5000;

/** Scenes to recall once they have one-line definitions: past the first, each costs ~50 tokens. */
const MAX_RECALL_WITH_SHORT_LINES = 8;

/** Scenes whose text the writer still sees in the chat history, by their scene markers. */
export function scenesInHistory(messages: readonly ChatMessage[], condensedUpToIndex: number | undefined): Set<string> {
    return new Set(messages.slice((condensedUpToIndex ?? -1) + 1)
        .filter(m => m.name === 'scene-marker')
        .map(m => m.content.replace(/^Scene\s+/, '').trim()));
}

/**
 * Archive recall: chapter funnel (raced against a timeout) → flat-recall fallback
 * → pinned-chapter injection. Returns the assembled scenes. Recall is sized to
 * the world budget it must live in so a full recall can't overflow and get
 * dropped whole by trimWorldBlocks (AUDIT F5). Behavior-identical extraction —
 * the Promise.race semantics and in-place pinned mutation are reproduced exactly.
 */
export async function archiveRecallStage(params: {
    state: TurnState;
    finalInput: string;
    messages: ChatMessage[];
    semanticArchiveHits: SearchHit[];
    semanticArchiveIds: string[] | undefined;
    plannerFilters: PlannerResult['filters'] | undefined;
    /** Books the planner picked — one of the book-shortlist signals. */
    plannerBookIds?: string[];
    utilityLLM: UtilityLLM;
}): Promise<{ scenes: ArchiveScene[] }> {
    const { state, finalInput, messages, semanticArchiveHits, semanticArchiveIds, plannerFilters, plannerBookIds, utilityLLM } = params;
    const { settings, archiveIndex, npcLedger, activeCampaignId, chapters, semanticFacts } = state;
    const pinnedBooks = (state.books ?? []).filter(b => state.pinnedBookIds?.includes(b.bookId));

    let archiveResult = { scenes: [] as ArchiveScene[], usedTokens: 0 };

    // Size the recall fetch to the world budget it has to live in, so a full
    // recall can't overflow and get dropped whole by trimWorldBlocks (AUDIT F5).
    // Use the non-deep world factor (0.40) — deepContextSummary isn't known yet,
    // and a conservative estimate is the safe side here.
    const contextLimit = settings.contextLimit || 8192;
    const rulesReserve = Math.max(50, Math.floor(contextLimit * (settings.rulesBudgetPct ?? 0.10)));
    const worldBudgetEstimate = Math.floor((contextLimit - rulesReserve) * 0.40);
    const archiveRecallBudget = Math.max(600, Math.min(3000, worldBudgetEstimate));

    // Single source of truth for flat recall — used as the funnel's fallback
    // (on both timeout and error) and as the no-funnel path. Divergence-scene
    // forcing and planner filters are applied here.
    const semanticForRecall = semanticArchiveHits.length > 0 ? semanticArchiveHits : semanticArchiveIds;
    const divergenceIds = getDivergenceSceneIds(state.divergenceRegister ?? EMPTY_REGISTER);
    const inHistory = scenesInHistory(messages, state.condenser?.condensedUpToIndex);
    const search = (maxScenes?: number) => retrieveArchiveMemory(
        archiveIndex, finalInput, messages, npcLedger, maxScenes, semanticFacts, undefined, semanticForRecall, divergenceIds, plannerFilters, inHistory,
    );
    const flatRecallFallback = async (): Promise<ArchiveScene[]> => {
        let ids = search(archiveIndex.some(e => recallShortForm(e)) ? MAX_RECALL_WITH_SHORT_LINES : undefined);
        const picker = utilityLLM.endpoint();
        if (ids.length > 0 && picker?.endpoint && tierAllows(settings.aiTier, 'recallPicker')) {
            const byId = new Map(archiveIndex.map(e => [e.sceneId, e]));
            const candidates = search(PICKER_CANDIDATES).flatMap(sceneId => {
                const line = recallShortForm(byId.get(sceneId));
                return line ? [{ sceneId, line }] : [];
            });
            const lastReply = [...messages].reverse().find(m => m.role === 'assistant')?.content ?? '';
            const picks = candidates.length < 2 ? null
                : await runRecallPicker({ userMessage: finalInput, lastReply, candidates, provider: picker });
            if (picks) ids = applyRecallPicks(ids, picks);
        }
        return fetchRecallScenes(activeCampaignId!, ids, archiveRecallBudget, archiveIndex);
    };

    if (tierAllows(settings.aiTier, 'archiveFunnel') && chapters.length > 0 && activeCampaignId) {
        const funnelAbort = new AbortController();
        try {
            const utilityEndpoint = utilityLLM.endpoint();
            if (!utilityEndpoint) throw new Error('No utility endpoint');
            const funnelPromise = recallWithChapterFunnel(
                activeCampaignId, chapters, archiveIndex, finalInput, messages, npcLedger, semanticFacts, archiveRecallBudget, utilityEndpoint, undefined, semanticForRecall, funnelAbort.signal,
                divergenceIds, plannerFilters, state.books,
                { pinnedBookIds: pinnedBooks.map(b => b.bookId), plannerBookIds },
            );
            let fallbackTimeoutId: ReturnType<typeof setTimeout>;
            const fallbackPromise = new Promise<{ scenes: string; usedTokens: number } | null>(resolve => {
                fallbackTimeoutId = setTimeout(resolve, FUNNEL_RACE_TIMEOUT_MS) as unknown as ReturnType<typeof setTimeout>;
            }).then(() => null);

            const result = await Promise.race([
                funnelPromise.finally(() => clearTimeout(fallbackTimeoutId)),
                fallbackPromise
            ]);
            if (result) {
                archiveResult = { scenes: [] as ArchiveScene[], usedTokens: result.usedTokens };
                const sceneMatches = (result.scenes as string).match(/--- SCENE (\d+) ---\n([\s\S]*?)(?=\n--- SCENE \d+ ---|$)/g);
                if (sceneMatches) {
                    archiveResult.scenes = sceneMatches.map(match => {
                        const idMatch = match.match(/--- SCENE (\d+) ---/);
                        const content = match.replace(/--- SCENE \d+ ---\n/, '').trim();
                        return { sceneId: idMatch ? idMatch[1] : '', content, tokens: countTokens(content) };
                    });
                }
            } else {
                // Funnel lost the race (slow utility endpoint). Abort it so its
                // remaining validation calls stop spending, then fall back to flat
                // recall so the turn still has archive memory (AUDIT F1).
                funnelAbort.abort();
                console.warn(`[Funnel] lost ${FUNNEL_RACE_TIMEOUT_MS}ms race — falling back to flat recall`);
                archiveResult = { scenes: await flatRecallFallback(), usedTokens: 0 };
            }
        } catch (err) {
            funnelAbort.abort();
            console.warn('[Funnel] failed — falling back to flat recall:', err);
            if (activeCampaignId) {
                archiveResult = { scenes: await flatRecallFallback(), usedTokens: 0 };
            }
        }
    } else if (archiveIndex.length > 0 && activeCampaignId) {
        // Covers: (a) no chapters yet, (b) archiveFunnel tier-gated — fall through to engine flat-recall
        archiveResult = { scenes: await flatRecallFallback(), usedTokens: 0 };
    }

    const archiveRecall = archiveResult.scenes.length > 0 ? archiveResult.scenes : undefined;

    // ── Pinned Chapter / Book Injection ──
    // Chapter pins last one turn; book pins stay until unpinned. Only scenes that
    // match this turn (keyword or vector) come in, so a standing book pin adds
    // nothing on a turn that has nothing to do with it.
    if ((state.pinnedChapterIds.length > 0 || pinnedBooks.length > 0) && activeCampaignId) {
        const alreadyCoveredIds = new Set((archiveRecall ?? []).map(s => s.sceneId));

        const pinnedRanges: [string, string][] = [
            ...state.pinnedChapterIds
                .map(id => state.chapters.find(c => c.chapterId === id))
                .filter((c): c is ArchiveChapter => !!c)
                .map(c => c.sceneRange),
            ...pinnedBooks.map(b => b.sceneRange),
        ];

        if (pinnedRanges.length > 0) {
            try {
                const scoredIds = retrieveArchiveMemory(
                    archiveIndex, finalInput, messages, npcLedger,
                    undefined, semanticFacts, pinnedRanges, semanticArchiveHits.length > 0 ? semanticArchiveHits : semanticArchiveIds,
                    divergenceIds, plannerFilters, inHistory
                ).filter(id => !alreadyCoveredIds.has(id));

                if (scoredIds.length > 0) {
                    // Pinned scenes share the world budget with the recall above —
                    // give them what recall left, not an independent 35% of the whole
                    // context (which used to push the combined block past the world
                    // budget and get it dropped, AUDIT F5).
                    const recallUsed = archiveResult.scenes.reduce((sum, s) => sum + (s.tokens ?? 0), 0);
                    const pinnedBudget = Math.max(0, worldBudgetEstimate - recallUsed);
                    const pinnedScenes = pinnedBudget > 150
                        ? await fetchArchiveScenes(activeCampaignId, scoredIds, pinnedBudget)
                        : [];
                    archiveResult.scenes = [...(archiveResult.scenes ?? []), ...pinnedScenes];
                    console.log(`[Pin] Injected ${pinnedScenes.length} scored scenes from ${pinnedRanges.length} pinned chapter/book range(s)`);
                }
            } catch (err) {
                console.warn('[Pin] Failed to fetch pinned scenes:', err);
            }
        }
        if (state.pinnedChapterIds.length > 0) state.clearPinnedChapters();
    }

    return { scenes: archiveResult.scenes };
}
