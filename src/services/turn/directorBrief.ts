// Director Brief — one LLM call on pro/max that manages the flow of the story: it
// reads the rhythm of the last scenes and the open threads (`directorScene.ts`) and
// hands the GM one move for the next turn, plus at most one continuity correction.
// Light by default; Bold lets it bring in new complications. Port of mainApp.
//
// Graceful on timeout/cancel/parse-failure/any error: returns null and the turn
// continues without a Brief.
//
// Computed once per user input: a module-level cache keyed
// `(campaignId, userMessage, lastAssistant, bold)`. The last GM reply is part of the
// key because the same message sent twice ("Continue.") is a different turn. A
// swipe/regenerate with the same user input reuses the cached Brief. Cleared on
// campaign switch.
//
// Provider: the auxiliary endpoint if the preset has one, else the story endpoint.

import type { ChatMessage, NPCEntry, TimelineEvent, LLMProvider } from '../../types';
import { llmCall, UtilityTimeoutError } from '../../utils/llmCall';
import { countTokens } from '../infrastructure/tokenizer';
import { fillTemplate, getPromptTemplate } from '../prompts/promptRegistry';

// ── Tunables ────────────────────────────────────────────────────────────────

const DIRECTOR_BRIEF_TIMEOUT_MS = 120_000;
const TRACKING_LABEL = 'director-brief';

// npcSummary token cap. countTokens is the codebase's js-tiktoken counter — used
// here only for the cap, not for the prompt budget. It was 120: replayed over a
// 578-scene campaign, that left out every NPC present on 154 of 522 turns.
const NPC_SUMMARY_TOKEN_CAP = 600;
const NPC_FIELD_MAX_CHARS = 160;
const RECENT_EVENTS_COUNT = 5;

// ── Once-per-input cache ────────────────────────────────────────────────────
interface CacheEntry {
    campaignId: string;
    userMessage: string;
    lastAssistant: string;
    bold: boolean;
    brief: string | null;
}

let cache: CacheEntry | null = null;

/** Clear the once-per-input Director Brief cache.
 *  Called on campaign switch (invariant 7) and exposed for tests. */
export function clearDirectorBriefCache(): void {
    cache = null;
}

/** Test-only: inspect the cache entry. Returns undefined when no entry is cached. */
export function peekDirectorBriefCache(): CacheEntry | null {
    return cache;
}

// ── NPC summary + recent events (spec §6) ───────────────────────────────────

/**
 * Build a compact NPC summary (name, role/relation one-liner, what they want) from
 * the ledger, capped at NPC_SUMMARY_TOKEN_CAP. Given scene NPCs, only those are
 * listed: the Director must not be tempted to bring in whoever is first in the
 * ledger. With no scene list at all, the ledger order fills the budget. Never the
 * player character.
 *
 * The "role/relation one-liner" is assembled from the existing NPCEntry text
 * fields (`disposition`, `faction`, `storyRelevance`) plus the pcRelation band.
 * We don't synthesize prose — the Director LLM gets the raw nouns and writes its
 * own directives.
 */
export function buildNpcSummary(
    npcLedger: NPCEntry[],
    onStageNpcIds: string[] | undefined,
    tokenCap: number = NPC_SUMMARY_TOKEN_CAP,
): string {
    if (npcLedger.length === 0) return '(no NPCs in ledger)';
    const onStageSet = new Set(onStageNpcIds ?? []);
    const onStage = npcLedger.filter(n => onStageSet.has(n.id) && !n.archived && !n.isPC);
    const offStage = npcLedger.filter(n => !onStageSet.has(n.id) && !n.archived && !n.isPC);
    if (onStageNpcIds && onStage.length === 0) return '(nobody besides the player character)';
    const ordered = onStage.length > 0 ? onStage : offStage;

    const lines: string[] = [];
    let used = 0;
    for (const npc of ordered) {
        const line = formatNpcLine(npc);
        // Per-line token estimate. countTokens is accurate but we cap the whole
        // summary, so a cheap heuristic on the joined string would also work —
        // using the real counter keeps the cap honest.
        const lineTokens = countTokens(line);
        if (used + lineTokens > tokenCap) break;
        lines.push(line);
        used += lineTokens;
    }
    return lines.length === 0 ? '(NPC ledger present but no on-stage NPCs fit the budget)' : lines.join('\n');
}

/** Format one NPC as a single compact line for the Director prompt. */
function formatNpcLine(npc: NPCEntry): string {
    const parts: string[] = [npc.name];
    if (npc.disposition) parts.push(clip(npc.disposition));
    if (npc.faction) parts.push(`faction: ${clip(npc.faction)}`);
    if (npc.storyRelevance) parts.push(clip(npc.storyRelevance));
    const rel = resolvePcRelationBand(npc);
    if (rel) parts.push(`PC relation: ${rel}`);
    const goal = pickActiveGoalText(npc);
    if (goal) parts.push(`goal: ${clip(goal)}`);
    const want = [npc.wants?.long, npc.wants?.medium?.[0]].find(w => typeof w === 'string' && w.trim());
    if (want && want !== goal) parts.push(`wants: ${clip(want)}`);
    return `- ${parts.join('; ')}`;
}

function clip(text: string): string {
    return text.length <= NPC_FIELD_MAX_CHARS ? text : `${text.slice(0, NPC_FIELD_MAX_CHARS - 1).trimEnd()}…`;
}

/** Map pcRelation (-3..+3) to a one-word band for the Director; fall back to affinity. */
function resolvePcRelationBand(npc: NPCEntry): string | null {
    const r = typeof npc.pcRelation === 'number' && Number.isFinite(npc.pcRelation)
        ? npc.pcRelation
        : affinityToBand(npc.affinity);
    if (r === null) return null;
    if (r <= -3) return 'hostile';
    if (r <= -2) return 'cool';
    if (r <= -1) return 'wary';
    if (r === 0) return 'neutral';
    if (r === 1) return 'friendly';
    if (r === 2) return 'close';
    return 'devoted';
}

function affinityToBand(affinity: number | undefined): number | null {
    if (typeof affinity !== 'number' || !Number.isFinite(affinity)) return null;
    if (affinity <= 15) return -3;
    if (affinity <= 30) return -2;
    if (affinity <= 45) return -1;
    if (affinity <= 55) return 0;
    if (affinity <= 70) return 1;
    if (affinity <= 85) return 2;
    return 3;
}

/** Pick the highest-priority active goal text for the NPC (med before long; first before rest). */
function pickActiveGoalText(npc: NPCEntry): string | null {
    const goals = npc.goalRecords;
    if (!goals || goals.length === 0) return null;
    const active = goals.filter(g => g.state === 'active');
    if (active.length === 0) return null;
    const med = active.find(g => g.horizon === 'med');
    return (med ?? active[0]).text;
}

/**
 * Build a compact "recent events" block from the last ~5 timeline events.
 * The built-in prompt no longer uses this (`buildStorySoFar` replaced it), but a
 * campaign's own Director text may hold the `{{recentEvents}}` slot.
 */
export function buildRecentEvents(
    timeline: TimelineEvent[] | undefined,
    count: number = RECENT_EVENTS_COUNT,
): string {
    if (!timeline || timeline.length === 0) return '(no recent timeline events)';
    const recent = timeline.slice(-count);
    return recent
        .map(e => `- [${e.sceneId}] ${e.subject} ${e.predicate} ${e.object}: ${e.summary}`)
        .join('\n');
}

// ── Prompt assembly ─────────────────────────────────────────────────────────
/** Where the Bold rule goes in an edited prompt with no slot for it. */
const DIRECTOR_OUTPUT_MARKER = 'OUTPUT exactly this, nothing else:';

/** Moves offered in the output format. COMPLICATE is defined by the Bold rule, so only Bold lists it. */
const LIGHT_MOVES = 'HOLD | PRESS | TURN | PAY OFF | CUT';
const BOLD_MOVES = `${LIGHT_MOVES} | COMPLICATE`;

/** Render the Director prompt in force with the slot values inlined. */
export function renderDirectorPrompt(input: {
    dossierText: string;
    lastAssistant: string;
    userMessage: string;
    npcSummary: string;
    recentEvents: string;
    worldFacts?: string[];
    storySoFar?: string;
    openThreads?: string;
    pastMoves?: string;
    playerCharacter?: string;
    /** The `directorBold` block: may bring in new complications. Default light. */
    bold?: boolean;
}): string {
    const own = getPromptTemplate('turn.director');
    const strength = getPromptTemplate(input.bold ? 'turn.director-bold' : 'turn.director-light');
    // A campaign's older edited prompt has no strength slot. Bold is an explicit
    // choice, so it is added anyway; light leaves that text as its author wrote it.
    const base = !input.bold || own.includes('{{strength}}')
        ? own
        : own.includes(DIRECTOR_OUTPUT_MARKER)
            ? own.replace(DIRECTOR_OUTPUT_MARKER, () => `{{strength}}\n\n${DIRECTOR_OUTPUT_MARKER}`)
            : `${own}\n\n{{strength}}`;
    return fillTemplate(base, {
        dossier: input.dossierText || '(none)',
        lastGmTurn: input.lastAssistant,
        playerInput: input.userMessage,
        activeNpcs: input.npcSummary,
        recentEvents: input.recentEvents,
        worldFacts: input.worldFacts?.length ? input.worldFacts.join('\n') : '(none)',
        storySoFar: input.storySoFar || '(nothing recorded yet)',
        openThreads: input.openThreads || '(none recorded)',
        pastMoves: input.pastMoves || '(none yet)',
        playerCharacter: input.playerCharacter || "(not named here: the one whose actions the player's message describes)",
        strength,
        moveNames: input.bold ? BOLD_MOVES : LIGHT_MOVES,
    });
}

// ── Output parsing ──────────────────────────────────────────────────────────

/**
 * Parse the Director's `WRITER BRIEF` output. Tolerant: strips <think> tags,
 * trims, and accepts any text that contains the `WRITER BRIEF` header. Returns
 * null on parse failure (the turn proceeds without a Brief).
 */
export function parseDirectorBrief(raw: string): string | null {
    if (!raw) return null;
    const cleaned = raw.replace(/<think[\s\S]*?<\/think>/gi, '').trim();
    if (!cleaned) return null;
    // The spec mandates the output starts with `WRITER BRIEF`. We accept it
    // anywhere in the cleaned text — some local models prepend a stray newline
    // or a "Here is..." preamble that the <think> strip didn't catch. The
    // important invariant is that the BRIEF block reaches the GM verbatim.
    const idx = cleaned.search(/WRITER BRIEF/i);
    if (idx === -1) return null;
    return cleaned.slice(idx).trim();
}

// ── Provider resolution ─────────────────────────────────────────────────────

/**
 * The auxiliary endpoint if the preset has one, else the story endpoint. The resolver
 * is called even without a story provider: an auxiliary-only preset still runs it.
 */
export function resolveDirectorProvider(
    storyProvider: LLMProvider | undefined,
    getAuxiliary?: () => LLMProvider | undefined,
): LLMProvider | undefined {
    // Call the auxiliary resolver unconditionally. A preset with only an
    // auxiliary endpoint (no story endpoint) still resolves a Director provider.
    const aux = getAuxiliary?.();
    if (aux?.modelName) return aux;
    return storyProvider;
}

// ── Public entry point ──────────────────────────────────────────────────────

export interface DirectorBriefInput {
    /** Story endpoint (the orchestrator's resolved provider). Required. */
    provider: LLMProvider | undefined;
    /** Watchdog dossier text from `buildWatchdogDossier(...).dossierText`. */
    dossierText: string;
    /** The last assistant message content (the GM turn being audited). */
    lastAssistant: string;
    /** The user's input for the upcoming turn. */
    userMessage: string;
    /** NPC ledger from `state.npcLedger`. */
    npcLedger: NPCEntry[];
    /** On-stage NPC ids from `state.onStageNpcIds`. */
    onStageNpcIds?: string[];
    /** Timeline events from `state.timeline`. */
    timeline?: TimelineEvent[];
    /** Hard-world facts supplied by upstream systems for the Director to audit
     * against. Rendered verbatim into VERIFIED FACTS. Generic by design — travel
     * is the first caller, not the only one. */
    worldFacts?: string[];
    /** The last scenes and how they felt (`buildStorySoFar`). */
    storySoFar?: string;
    /** Unfinished business (`buildOpenThreads`). */
    openThreads?: string;
    /** The Director's own last briefs (`buildPastMoves`). */
    pastMoves?: string;
    /** The player character's name; the Director never steers them. */
    playerCharacter?: string;
    /** The `directorBold` block. Off: pacing and existing threads only. */
    bold?: boolean;
    /** Campaign id for the once-per-input cache key. */
    campaignId: string | null;
    /** Auxiliary-endpoint resolver (mirrors `getFreshAuxiliaryProvider`). */
    getAuxiliaryProvider?: () => LLMProvider | undefined;
    /** Optional abort signal from the turn's AbortController. */
    signal?: AbortSignal;
}

/**
 * Run the Director: one blocking LLM call that produces a Writer Brief for the
 * GM. Returns `null` on timeout/abort/parse-failure/any error — the turn
 * continues without a Brief in those cases.
 *
 * WO-04b §1 / WO-04c §1: the graceful-failure boundary covers provider
 * resolution, NPC summary construction, recent-event construction, prompt
 * rendering, the LLM call, AND parsing. Any exception from any of those
 * stages returns `null` and never escapes the service — the Director must
 * never fail the turn, including programmer-error paths in parsing. Preserves
 * the existing no-warning behavior for an explicitly aborted outer signal;
 * other errors may log once.
 *
 * Once-per-input: a second call with the same cache key returns
 * the cached result without re-invoking the LLM. The cache is cleared on
 * campaign switch (invariant 7) — call `clearDirectorBriefCache()` from the
 * campaign-switch path, or rely on the lazy clear when the campaignId changes.
 *
 * WO-04b §5 / WO-04c §3 cache contract: successful parses AND ordinary
 * parse-failure `null` results are cached; timeout, abort, no-provider, thrown
 * preflight failures, AND thrown parser exceptions are NOT cached (a swipe
 * retry on the same input may succeed once the throw is resolved).
 */
export async function runDirectorBrief(input: DirectorBriefInput): Promise<string | null> {
    // Cache check (once-per-input). Lazily clear when the campaignId changes.
    // Pure reads — cannot throw, so they sit outside the failure-total boundary.
    if (
        cache &&
        cache.campaignId === input.campaignId &&
        cache.userMessage === input.userMessage &&
        cache.lastAssistant === input.lastAssistant &&
        cache.bold === (input.bold === true)
    ) {
        return cache.brief;
    }
    if (cache && cache.campaignId !== input.campaignId) {
        cache = null;
    }

    // Failure-total boundary (WO-04b §1, WO-04c): every stage that can throw —
    // provider resolution (including a throwing getAuxiliaryProvider), NPC
    // summary construction, recent-event construction, prompt rendering, the
    // LLM call, AND parsing — lives inside this try/catch. Any exception
    // returns null and never escapes the service. The Director must never
    // fail the turn, including programmer-error paths in parsing.
    try {
        const provider = resolveDirectorProvider(input.provider, input.getAuxiliaryProvider);
        if (!provider) {
            // No provider resolved — fall back gracefully (no Brief, turn continues).
            // Not cached: a later call in the same turn (e.g. after the user picks a
            // preset) should retry.
            return null;
        }

        const npcSummary = buildNpcSummary(input.npcLedger, input.onStageNpcIds);
        const recentEvents = buildRecentEvents(input.timeline);
        const prompt = renderDirectorPrompt({
            dossierText: input.dossierText,
            lastAssistant: input.lastAssistant,
            userMessage: input.userMessage,
            npcSummary,
            recentEvents,
            worldFacts: input.worldFacts,
            storySoFar: input.storySoFar,
            openThreads: input.openThreads,
            pastMoves: input.pastMoves,
            playerCharacter: input.playerCharacter,
            bold: input.bold,
        });

        const raw = await llmCall(provider, prompt, {
            signal: input.signal,
            // The turn waits on this call, so it goes ahead of the previous turn's
            // post-commit jobs, which are queued on the same endpoint as 'low'.
            priority: 'high',
            // Thinking off, as on desktop: the brief came back the same without
            // it, in 1.7 s instead of 10.3 s (Turn Prep Experiment, 2026-10).
            thinkingEffort: 'off',
            trackingLabel: TRACKING_LABEL,
            timeoutMs: DIRECTOR_BRIEF_TIMEOUT_MS,
        });

        // Parsing rides inside the same try/catch (WO-04c §1): a thrown parser
        // exception enters the catch below, logs once (unless the outer signal
        // was explicitly aborted), returns null, and leaves the cache empty.
        const brief = parseDirectorBrief(raw);
        // WO-04b §5 / WO-04c §3: cache success AND ordinary parse-failure (the
        // `brief === null` case where the LLM returned a string with no
        // `WRITER BRIEF` header). A thrown parser exception bypasses this
        // cache write via the catch — programmer-error throws are not cached
        // (a retry on the same input would hit the same throw, but the spec
        // explicitly excludes thrown parser exceptions from the cache).
        cache = {
            campaignId: input.campaignId ?? '',
            userMessage: input.userMessage,
            lastAssistant: input.lastAssistant,
            bold: input.bold === true,
            brief,
        };
        return brief;
    } catch (err) {
        // Timeout (UtilityTimeoutError), abort, throwing getAuxiliaryProvider,
        // throwing preflight (npcSummary / recentEvents / render), any error
        // from llmCall itself, OR a thrown parser exception (WO-04c §2): log
        // and return null. Never throw into the turn.
        if (err instanceof UtilityTimeoutError) {
            console.warn(`[DirectorBrief] timeout: ${err.message}`);
        } else if (input.signal?.aborted) {
            // User abort — no warning, this is expected.
        } else {
            console.warn('[DirectorBrief] failed:', err);
        }
        // WO-04b §5 / WO-04c §2: do NOT cache on timeout/abort/preflight-throw/
        // parser-throw. A swipe retry might succeed (user EXTEND, faster model,
        // fixed preset, fixed parser bug).
        return null;
    }
}

// ── Helpers re-exported for the call site ────────────────────────────────────

/** Extract the last assistant message content from the message window. */
export function lastAssistantContent(messages: ChatMessage[]): string {
    for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i];
        if (m.role === 'assistant' && m.content) return m.content;
    }
    return '';
}

// Re-export the timeout constant for tests / orchestrator status display.
export { DIRECTOR_BRIEF_TIMEOUT_MS };