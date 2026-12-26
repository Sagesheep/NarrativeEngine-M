/**
 * NPC triggers: "when this comes up, they do that".
 *
 * They used to be written as gestures ("her fingers tighten on the folder") lifted from
 * the last few replies, and every one was sent on every turn, so the story model copied
 * them back word for word. A trigger now says what the character does or decides, and is
 * sent only when its keyword comes up.
 */
import type { LLMProvider, NPCBehavioralTrigger, NPCEntry } from '../../types';
import {
    ANCHOR_BEFORE_INPUT, INPUT_DELIMITER, JSON_ONLY_FOOTER, TTRPG_PERSONA_GM_ASSISTANT, joinPromptSections,
} from '../infrastructure';
import { llmParseJson } from './npcShared';

/** Shared by every prompt that writes triggers. */
export const TRIGGER_RULES = `TRIGGER RULES:
- "keyword": one or two plain words people would really say or that the narration would use when it comes up ("authority", "late father", "money"). Never a description of a situation, and never the name of someone they see every day.
- "shift": what this character then DOES or DECIDES: what they insist on, avoid, offer, hide, refuse or change their mind about. One plain sentence that holds in any scene.
- Never write gestures, posture, facial expressions, tone of voice, pauses, or props and furniture from a scene. Do not just name a mood.
- Base it on who they are and what they have been through, not on how a recent scene was worded.
GOOD: {"keyword": "authority", "shift": "Defends the decision itself, but backs down if shown a real risk to someone."}
BAD: {"keyword": "being challenged in front of others", "shift": "Her fingers tighten on the folder and her voice drops half a degree."}`;

export function parseTriggers(raw: unknown): NPCBehavioralTrigger[] {
    if (!Array.isArray(raw)) return [];
    return raw
        .filter((t): t is Record<string, unknown> => !!t && typeof t === 'object')
        .map(t => ({ keyword: String(t.keyword ?? '').trim(), shift: String(t.shift ?? '').trim() }))
        .filter(t => t.keyword && t.shift);
}

/** Scripts written without spaces between words, where a word boundary cannot be tested. */
const UNSPACED_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** Whether a keyword comes up in the text, as a whole word (plurals and simple verb endings count).
 *  "persona / awakening" and "persona, awakening" mean either one. */
export function triggerFires(keyword: string, text: string): boolean {
    return keyword.split(/[/,;|]/).map(k => k.trim().toLowerCase()).filter(Boolean).some(word => {
        if (UNSPACED_SCRIPT.test(word)) return text.toLowerCase().includes(word);
        const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
        return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?:['’]?s|es|d|ed|ing)?(?![\\p{L}\\p{N}])`, 'iu').test(text);
    });
}

/** Triggers saved before the rules above, or by an old backup: not known to be gesture-free. */
export function hasOldTriggers(npc: NPCEntry): boolean {
    return !npc.isPC && !npc.triggersReviewed && !!npc.behavioralTriggers?.length;
}

/**
 * Rewrite old triggers once, in one background call. Every trigger is kept in meaning: one
 * that already describes a choice (hand-written, or from a lore file) comes back as it was.
 * An NPC the model skips stays as it is and is tried again after a later turn.
 */
export async function rewriteOldTriggers(
    provider: LLMProvider,
    npcs: NPCEntry[],
    updateNPCStore: (id: string, updates: Partial<NPCEntry>) => void,
    getNpc?: (id: string) => NPCEntry | undefined,
): Promise<void> {
    const latest = (npc: NPCEntry) => getNpc ? getNpc(npc.id) : npc;
    const due = npcs.map(latest).filter((n): n is NPCEntry => !!n && hasOldTriggers(n));
    if (due.length === 0) return;

    const records = due.map((npc, i) => [
        `[NPC ${i + 1}: ${npc.name}]`,
        `Personality: ${npc.personality || npc.disposition || 'Unknown'}`,
        `Goals: ${npc.wants?.long || npc.goals || 'Unknown'}`,
        'Triggers:',
        ...npc.behavioralTriggers!.map(t => `- "${t.keyword}" → ${t.shift}`),
    ].join('\n')).join('\n\n');
    const prompt = joinPromptSections(
        `${TTRPG_PERSONA_GM_ASSISTANT} Rewrite the saved triggers of these NPCs so they follow the rules below.`,
        TRIGGER_RULES,
        `HOW TO REWRITE:
- Return one trigger for each one given, in the same order. Merge two only if they say the same thing.
- If a trigger already says what the character does or decides, keep its wording exactly.
- Otherwise work out what the gesture shows about the character, and write the choice behind it.
- Shorten a long keyword to the word most likely to be said.`,
        `OUTPUT FORMAT — a single JSON object:
{"npcs": [{"npc": 1, "behavioralTriggers": [{"keyword": "String", "shift": "String"}]}]}`,
        JSON_ONLY_FOOTER, ANCHOR_BEFORE_INPUT, INPUT_DELIMITER,
        records,
    );

    const parsed = await llmParseJson<{ npcs?: unknown }>(provider, prompt, 'NPC Trigger Rewrite', 'npc-drives');
    if (!Array.isArray(parsed?.npcs)) return;
    for (const item of parsed.npcs as Array<Record<string, unknown> | null>) {
        const npc = due[Number(item?.npc) - 1];
        const triggers = parseTriggers(item?.behavioralTriggers);
        if (!npc || triggers.length === 0) continue;
        // Edited, re-imported or rolled back while the call ran: the newer text wins.
        if (JSON.stringify(latest(npc)?.behavioralTriggers) !== JSON.stringify(npc.behavioralTriggers)) continue;
        updateNPCStore(npc.id, { behavioralTriggers: triggers, triggersReviewed: true });
        console.log(`[NPC Triggers] Rewrote ${triggers.length} old trigger(s) for ${npc.name}`);
    }
}
