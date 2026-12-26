import type { LLMProvider } from '../../types';
import { llmCall } from '../../utils/llmCall';
import { extractJsonRobust } from '../infrastructure/jsonExtract';

/**
 * The recall picker (port of mainApp's): a small model reads the one-line definitions
 * of the engine's best candidates and picks which scenes the GM needs now. Its picks
 * go first, so its top pick is the one recalled in full.
 */

/** How many engine candidates the picker reads (about 1,200 words of definitions). */
export const PICKER_CANDIDATES = 30;
export const PICKER_MAX_PICKS = 5;
/** The turn waits for the picker; past this it goes ahead in the engine's order. */
export const PICKER_TIMEOUT_MS = 8000;
/** A model that reasons although asked not to uses up the first try's tokens and is
 *  retried with more room; that retry needs real time, not what the first try left. */
export const PICKER_RETRY_TIMEOUT_MS = 15000;
/** How much of the GM's last reply the picker sees, from its end. */
const LAST_REPLY_CHARS = 1200;

export type PickerCandidate = { sceneId: string; line: string };

export function buildRecallPickerPrompt(userMessage: string, lastReply: string, candidates: readonly PickerCandidate[]): string {
    const reply = lastReply.length > LAST_REPLY_CHARS ? `…${lastReply.slice(-LAST_REPLY_CHARS)}` : lastReply;
    return `You choose which past scenes a game master should be reminded of before writing the next turn of a roleplay story.

THE GM'S LAST REPLY (end of it):
"""
${reply || '(none)'}
"""

WHAT THE PLAYER DOES NOW:
"""
${userMessage}
"""

PAST SCENES:
${candidates.map((c, i) => `[${i + 1}] ${c.line}`).join('\n')}

Pick the scenes the GM needs to write the next reply well: a scene the player refers to, earlier dealings with the people involved now, and promises, debts, secrets or facts that matter in this moment. Ignore scenes that only share a word or a place.
Put the most needed scene first. Pick at most ${PICKER_MAX_PICKS}. If none are needed, answer [].

Respond with a JSON array of scene numbers only, for example [4, 1]. No prose, no backticks.`;
}

/** Scene ids for the numbers the model gave: valid, unique, best first, capped. */
export function parseRecallPicks(raw: unknown, candidates: readonly PickerCandidate[]): string[] | null {
    if (!Array.isArray(raw)) return null;
    const picks: string[] = [];
    for (const value of raw) {
        const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.replace(/[^\d]/g, '')) : NaN;
        const candidate = Number.isInteger(n) ? candidates[n - 1] : undefined;
        if (candidate && !picks.includes(candidate.sceneId)) picks.push(candidate.sceneId);
        if (picks.length === PICKER_MAX_PICKS) break;
    }
    return picks;
}

/**
 * Returns the picked scene ids, best first; [] when the model says none are needed;
 * null when the call failed, timed out or answered nonsense (the caller then keeps
 * the engine's order).
 */
export async function runRecallPicker(params: {
    userMessage: string;
    lastReply: string;
    candidates: readonly PickerCandidate[];
    provider: LLMProvider;
}): Promise<string[] | null> {
    const { userMessage, lastReply, candidates, provider } = params;
    if (candidates.length === 0) return null;
    try {
        // Thinking off: a short list of numbers. A thinking endpoint left at its own effort
        // can spend the whole budget reasoning and return nothing.
        const raw = await llmCall(provider, buildRecallPickerPrompt(userMessage, lastReply, candidates), {
            temperature: 0,
            priority: 'high',
            maxTokens: 60,
            thinkingEffort: 'off',
            trackingLabel: 'recall-picker',
            timeoutMs: PICKER_TIMEOUT_MS,
            retryTimeoutMs: PICKER_RETRY_TIMEOUT_MS,
        });
        const { value, parseOk } = extractJsonRobust<unknown>(raw, null);
        const picks = parseOk ? parseRecallPicks(value, candidates) : null;
        if (picks) console.log(`[RecallPicker] Picked [${picks.join(', ')}] from ${candidates.length} candidates.`);
        return picks;
    } catch (err) {
        console.warn('[RecallPicker] Picker failed; keeping the engine\'s order:', err);
        return null;
    }
}

/**
 * The final recall order: the picker's picks first, then everything the engine
 * recalled on its own. Picks are added, never swapped in: a pick pushing out an
 * engine hit lost a right scene on the Turn Prep probes (P5s), and an extra
 * scene costs only a ~45-token brief line.
 */
export function applyRecallPicks(engineIds: readonly string[], picks: readonly string[]): string[] {
    const picked = new Set(picks);
    return [...picks, ...engineIds.filter(id => !picked.has(id))];
}
