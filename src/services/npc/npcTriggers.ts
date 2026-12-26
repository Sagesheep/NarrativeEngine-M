/**
 * NPC triggers: "when this comes up, they do that".
 *
 * They used to be written as gestures ("her fingers tighten on the folder") lifted from
 * the last few replies, and every one was sent on every turn, so the story model copied
 * them back word for word. A trigger now says what the character does or decides, and is
 * sent only when the context recommender picks it for this turn; without that call (Lite,
 * no utility model, an error) it is sent when its keyword comes up.
 */
import type { LLMProvider, NPCBehavioralTrigger, NPCEntry } from '../../types';
import {
    ANCHOR_BEFORE_INPUT, INPUT_DELIMITER, JSON_ONLY_FOOTER, TTRPG_PERSONA_GM_ASSISTANT, joinPromptSections,
} from '../infrastructure';
import { llmParseJson } from './npcShared';
import { storyWordsOnly } from '../../utils/engineTags';

/** Shared by every prompt that writes triggers. */
export const TRIGGER_RULES = `TRIGGER RULES:
- "when": the situation that sets it off, as a short phrase starting with "when" ("when someone questions a decision they made"). Specific enough to happen now and then, not in every scene.
- "keyword": a backup for "when": one or two plain words people would really say or that the narration would use when it comes up ("authority", "late father", "money"). Never a description of a situation, and never the name of someone they see every day.
- "shift": what this character then DOES or DECIDES: what they insist on, avoid, offer, hide, refuse or change their mind about. One plain sentence that holds in any scene.
- Never write gestures, posture, facial expressions, tone of voice, pauses, or props and furniture from a scene. Do not just name a mood.
- Base it on who they are and what they have been through, not on how a recent scene was worded.
GOOD: {"when": "when their authority is questioned", "keyword": "authority", "shift": "Defends the decision itself, but backs down if shown a real risk to someone."}
BAD: {"when": "when talking to others", "keyword": "being challenged in front of others", "shift": "Her fingers tighten on the folder and her voice drops half a degree."}`;

export function parseTriggers(raw: unknown): NPCBehavioralTrigger[] {
    if (!Array.isArray(raw)) return [];
    return raw
        .filter((t): t is Record<string, unknown> => !!t && typeof t === 'object')
        .map(t => {
            const when = String(t.when ?? '').trim();
            return { ...(when ? { when } : {}), keyword: String(t.keyword ?? '').trim(), shift: String(t.shift ?? '').trim() };
        })
        .filter(t => (t.when || t.keyword) && t.shift);
}

/** One reaction the recommender may pick: `index` is its place in the NPC's trigger list. */
export type OfferedReaction = { npc: NPCEntry; index: number };

const MAX_REACTING_NPCS = 12;

/** The reactions that could happen in the next reply: those of the NPCs who are present, or
 *  whom the player just named. */
export function offerReactions(ledger: NPCEntry[], onStageNpcIds: string[], userMessage: string, holdOldTriggers: boolean): OfferedReaction[] {
    const onStage = new Set(onStageNpcIds);
    const text = storyWordsOnly(userMessage);
    const named = (npc: NPCEntry) => [npc.name, ...(npc.aliases || '').split(',')].some(n => !!n?.trim() && triggerFires(n, text));
    return ledger
        .filter(npc => !npc.isPC && npc.behavioralTriggers?.length && !(holdOldTriggers && hasOldTriggers(npc)))
        .filter(npc => onStage.has(npc.id) || named(npc))
        .sort((a, b) => Number(onStage.has(b.id)) - Number(onStage.has(a.id)))
        .slice(0, MAX_REACTING_NPCS)
        .flatMap(npc => npc.behavioralTriggers!.map((_, index) => ({ npc, index })));
}

/** Reactions sent per turn, at most one per NPC: more, and everyone performs in every reply. */
const MAX_REACTIONS = 2;

/** npcId → picked trigger indexes. Undefined when the model gave no list, so keywords decide. */
export function parsePickedReactions(raw: unknown, offered: OfferedReaction[]): Record<string, number[]> | undefined {
    if (!Array.isArray(raw)) return undefined;
    const picked: Record<string, number[]> = {};
    for (const item of raw) {
        const ref = typeof item === 'string' ? item : (item as { id?: unknown } | null)?.id;
        const match = /^R(\d+)$/i.exec(String(ref ?? '').trim());
        const reaction = match ? offered[Number(match[1]) - 1] : undefined;
        if (!reaction || picked[reaction.npc.id]) continue;
        picked[reaction.npc.id] = [reaction.index];
        if (Object.keys(picked).length === MAX_REACTIONS) break;
    }
    return picked;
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
        ...npc.behavioralTriggers!.map(t => `- "${t.when || t.keyword}" → ${t.shift}`),
    ].join('\n')).join('\n\n');
    const prompt = joinPromptSections(
        `${TTRPG_PERSONA_GM_ASSISTANT} Rewrite the saved triggers of these NPCs so they follow the rules below.`,
        TRIGGER_RULES,
        `HOW TO REWRITE:
- Return one trigger for each one given, in the same order. Merge two only if they say the same thing.
- If a "shift" already says what the character does or decides, keep its wording exactly.
- Otherwise work out what the gesture shows about the character, and write the choice behind it.
- Turn the old keyword into the "when" situation, and shorten it to the word most likely to be said for "keyword".`,
        `OUTPUT FORMAT — a single JSON object:
{"npcs": [{"npc": 1, "behavioralTriggers": [{"when": "String", "keyword": "String", "shift": "String"}]}]}`,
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
