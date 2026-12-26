/**
 * Per-step model and timeout control (port of mainApp's stepRouting + callTimeouts).
 *
 * Each AI step is known by its tracking label ("chapter-seal", "director-brief", ...).
 * A preset can send any step to a slot of the player's choosing (`AIPreset.stepRoutes`),
 * and `settings.callTimeoutOverrides` gives a step its own time limit. Both are applied
 * in `llmCall`, so no call site needs to know. The story reply is routed where the turn
 * is sent, because the message format depends on the provider.
 *
 * A step with no route, or routed to a slot with no model, keeps the model its code picked.
 */
import type { LLMProvider, RouteSlot, StepRoutes } from '../../types';

export const ROUTE_SLOTS: readonly RouteSlot[] = ['story', 'summarizer', 'utility', 'auxiliary', 'custom1', 'custom2'];

export const STORY_STEP = 'story-generation';

export type AiStep = {
    label: string;
    name: string;
    group: string;
    /** Set when the step has a fixed limit in code; the rest use the shared timeouts or none. */
    defaultSeconds?: number;
};

const CONTEXT = 'Before the reply';
const SCANS = 'After the reply';
const NPCS = 'NPCs';
const ARCHIVE = 'Archive & chapters';
const TOOLS = 'Tools you start';

export const AI_STEPS: readonly AiStep[] = [
    { label: STORY_STEP, name: 'Story reply', group: 'Story' },
    { label: 'planner', name: 'Search planner', group: CONTEXT },
    { label: 'recommender', name: 'Context recommender', group: CONTEXT },
    { label: 'recall-picker', name: 'Old scene picker', group: CONTEXT, defaultSeconds: 8 },
    { label: 'expandQuery', name: 'Query expansion', group: CONTEXT },
    { label: 'rerank-scene', name: 'Scene rerank', group: CONTEXT },
    { label: 'rerank-lore', name: 'Lore rerank', group: CONTEXT },
    { label: 'chapter-check', name: 'Chapter check', group: CONTEXT },
    { label: 'director-brief', name: 'Director', group: CONTEXT, defaultSeconds: 120 },
    { label: 'character-intro', name: 'Character intro', group: CONTEXT },
    { label: 'scene-stakes-classify', name: 'Scene stakes', group: SCANS, defaultSeconds: 30 },
    { label: 'scene-notebook', name: 'Scene notebook', group: SCANS },
    { label: 'scene-event-extract', name: 'Scene notes', group: SCANS, defaultSeconds: 180 },
    { label: 'importance-rating', name: 'Importance rating', group: SCANS },
    { label: 'profile-scan', name: 'Character profile scan', group: SCANS },
    { label: 'inventory-scan', name: 'Inventory scan', group: SCANS },
    { label: 'location-scan', name: 'Places scan', group: SCANS, defaultSeconds: 180 },
    { label: 'location-enrich', name: 'Fill in a place', group: SCANS, defaultSeconds: 180 },
    { label: 'timeskip-narration', name: 'Timeskip narration', group: SCANS },
    { label: 'arc-spawn', name: 'New story arc', group: SCANS },
    { label: 'witness-capture', name: 'Witness capture', group: NPCS },
    { label: 'npc-detect', name: 'NPC name check', group: NPCS },
    { label: 'npc-create', name: 'New NPC profile', group: NPCS },
    { label: 'npc-update', name: 'NPC update', group: NPCS },
    { label: 'npc-drives', name: 'NPC wants and personality', group: NPCS },
    { label: 'npc-edit', name: 'NPC edit you asked for', group: NPCS },
    { label: 'npc-stance', name: 'How NPCs stand toward you', group: NPCS, defaultSeconds: 45 },
    { label: 'relationship-memory', name: 'What NPCs remember', group: NPCS, defaultSeconds: 60 },
    { label: 'relationship-themes', name: 'Sort NPC memories', group: NPCS, defaultSeconds: 60 },
    { label: 'npc-review', name: 'NPC review', group: NPCS, defaultSeconds: 86_400 },
    { label: 'chapter-seal', name: 'Chapter facts', group: ARCHIVE },
    { label: 'chapter-summary', name: 'Chapter summary', group: ARCHIVE },
    { label: 'book-breaks', name: 'Book breaks', group: ARCHIVE, defaultSeconds: 300 },
    { label: 'book-summary', name: 'Book summary', group: ARCHIVE, defaultSeconds: 300 },
    { label: 'fact-dedup', name: 'Fact dedupe', group: ARCHIVE, defaultSeconds: 86_400 },
    { label: 'fact-clusterer', name: 'Fact clusters', group: ARCHIVE, defaultSeconds: 86_400 },
    { label: 'promise-reviewer', name: 'Promise review', group: ARCHIVE, defaultSeconds: 600 },
    { label: 'state-key-assigner', name: 'Fact labels', group: ARCHIVE, defaultSeconds: 600 },
    { label: 'deep-archive-probes', name: 'Deep search: questions', group: ARCHIVE },
    { label: 'deep-archive-chapters', name: 'Deep search: chapters', group: ARCHIVE },
    { label: 'deep-archive-verify', name: 'Deep search: check', group: ARCHIVE },
    { label: 'deep-archive-summarize', name: 'Deep search: summary', group: ARCHIVE },
    { label: 'deep-archive-summarize-part', name: 'Deep search: long summary', group: ARCHIVE },
    { label: 'deep-archive-combine', name: 'Deep search: merge', group: ARCHIVE },
    { label: 'ask-gm', name: 'Ask GM', group: TOOLS },
    { label: 'ask-gm-handoff', name: 'Ask GM note for the story', group: TOOLS, defaultSeconds: 120 },
    { label: 'web-search-query', name: 'Online search: query', group: TOOLS, defaultSeconds: 45 },
    { label: 'web-search-digest', name: 'Online search: results', group: TOOLS, defaultSeconds: 45 },
    { label: 'lore-check', name: 'Lore check', group: TOOLS },
    { label: 'lore-rewrite', name: 'Lore rewrite', group: TOOLS },
    { label: 'lore-keywords', name: 'Lore keywords', group: TOOLS },
    { label: 'rule-keywords', name: 'Rule keywords', group: TOOLS },
    { label: 'pc-create', name: 'Character creation', group: TOOLS },
    { label: 'troublemaker', name: 'Troublemaker', group: TOOLS },
    { label: 'tag-generation', name: 'Event tags', group: TOOLS },
    { label: 'fact-edit', name: 'Fact rewrite', group: TOOLS },
];

export const MAX_CALL_TIMEOUT_SECONDS = 86_400;

/** Keep only known slots keyed by a non-empty label. */
export function normalizeStepRoutes(value: unknown): StepRoutes {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const out: StepRoutes = {};
    for (const [label, slot] of Object.entries(value as Record<string, unknown>)) {
        if (label && ROUTE_SLOTS.includes(slot as RouteSlot)) out[label] = slot as RouteSlot;
    }
    return out;
}

/** Keep only whole-second limits in range, keyed by a non-empty label. */
export function normalizeCallTimeoutOverrides(value: unknown): Record<string, number> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const out: Record<string, number> = {};
    for (const [label, seconds] of Object.entries(value as Record<string, unknown>)) {
        if (!label || typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) continue;
        out[label] = Math.min(MAX_CALL_TIMEOUT_SECONDS, Math.max(1, Math.round(seconds)));
    }
    return out;
}

let routeSource: (label: string) => LLMProvider | undefined = () => undefined;
let timeoutSource: () => Record<string, number> | undefined = () => undefined;
let noteSource: () => Record<string, string> | undefined = () => undefined;

/** Wired once by the store. */
export function setStepControlSources(
    route: (label: string) => LLMProvider | undefined,
    timeouts: () => Record<string, number> | undefined,
    notes: () => Record<string, string> | undefined = () => undefined,
): void {
    routeSource = route;
    timeoutSource = timeouts;
    noteSource = notes;
}

/** The routed slot's provider when the active preset moves this step, else `provider` unchanged. */
export function routeProvider<T extends LLMProvider | undefined>(label: string | undefined, provider: T): T {
    return (label ? (routeSource(label) as T) : undefined) ?? provider;
}

/** The player's limit for this step in ms, else what the code asked for (undefined = no limit). */
export function resolveCallTimeout(label: string | undefined, requestedMs: number | undefined): number | undefined {
    const seconds = label ? timeoutSource()?.[label] : undefined;
    return seconds ? seconds * 1000 : requestedMs;
}

/** The prompt with the player's own instructions for this step at its end. */
export function withStepNote(label: string | undefined, prompt: string): string {
    const note = label ? noteSource()?.[label]?.trim() : '';
    return note ? `${prompt}\n\n[THE PLAYER'S OWN INSTRUCTIONS FOR THIS TASK — follow them, and keep the output format asked for above]\n${note}` : prompt;
}
