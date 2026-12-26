/**
 * contextMinifier.ts
 * 
 * Strips markdown formatting and compresses lore/NPC data into dense
 * semantic tags for AI consumption. Runs locally at payload-build time —
 * zero LLM tokens spent on compression.
 * 
 * Original lore files stay human-readable; this is transport-only.
 */

import type { LoreChunk, NPCEntry } from '../../types';
import { clipLine, NPC_FIELD_FLOORS, type NpcFieldLimits } from '../npc/npcFieldLimits';

/**
 * Strip markdown formatting from a block of text.
 * Removes: ### headers, **bold**, --- rules, excessive newlines, HTML comments.
 */
function stripMarkdown(text: string): string {
    return text
        .replace(/<!--[\s\S]*?-->/g, '')           // HTML comments (RAG metadata blocks)
        .replace(/^#{1,6}\s+/gm, '')               // Markdown headers (### Title → Title)
        .replace(/\*\*([^*]+)\*\*/g, '$1')          // **bold** → bold
        .replace(/\*([^*]+)\*/g, '$1')              // *italic* → italic
        .replace(/^---+$/gm, '')                    // Horizontal rules
        .replace(/^\s*\n/gm, '\n')                  // Collapse blank lines
        .replace(/\n{3,}/g, '\n')                   // Max 1 blank line
        .trim();
}

/**
 * Compress a key-value line like "Real Name: Peter Parker" into "rn:Peter Parker"
 * Handles common field labels found in world lore chunks.
 */
const FIELD_ABBREVIATIONS: Record<string, string> = {
    'real name': 'rn',
    'alias': 'a',
    'power class': 'pwr',
    'age': 'age',
    'location': 'loc',
    'affiliation': 'aff',
    'registration stance': 'reg',
    'personality': 'per',
    'key note': 'note',
    'key fact': 'note',
    'status': 'st',
    'base': 'base',
    'type': 'type',
    'profile': 'prof',
    'classification': 'cls',
    'occupation': 'occ',
    'origin': 'orig',
    'unique ability': 'ability',
    'unique abilities': 'abilities',
    'code': 'code',
    'on registration': 'reg',
    'internal culture': 'culture',
    'internal dynamic': 'dynamic',
    'context': 'ctx',
    'function': 'fn',
    'attitude': 'att',
    'role': 'role',
    'history note': 'hist',
    'nominal leader': 'lead',
    'director': 'dir',
    'attitude to new heroes': 'new_heroes',
    'slogan': 'slogan',
    'core argument': 'arg',
    'what they want': 'want',
    'what worries them': 'worry',
    'blind spots': 'blind',
    'key members': 'members',
    'their reality': 'reality',
    'what they need': 'need',
    'who': 'who',
    'their view': 'view',
};

/**
 * Compress a single line by abbreviating known field labels.
 */
function compressFieldLine(line: string): string {
    // Match "Label:" or "Label :" at start of line
    const match = line.match(/^([A-Za-z\s/]+?):\s*(.*)/);
    if (!match) return line;

    const label = match[1].trim().toLowerCase();
    const value = match[2].trim();
    const abbr = FIELD_ABBREVIATIONS[label];

    if (abbr) {
        return `${abbr}:${value}`;
    }
    return line;
}

/**
 * Minify a LoreChunk for AI consumption.
 * Strips markdown, abbreviates field labels, and collapses into compact format.
 * 
 * Before: ~180 tokens (formatted markdown with headers, bold, separators)
 * After:  ~50-70 tokens (dense key-value lines)
 */
export function minifyLoreChunk(chunk: LoreChunk): string {
    const headerRaw = stripMarkdown(chunk.header);
    // Strip the [CHUNK: TYPE] prefix for the minified output to save tokens
    const header = headerRaw.replace(/\[CHUNK:\s*[A-Z_]+[—\-\s]*\]/i, '').trim();
    const content = stripMarkdown(chunk.content);

    if (chunk.category === 'relationship') {
        // Preserve newlines for relationship maps / ERDs
        return `[${header}]\n${content}`;
    }

    const compressedLines = content
        .split('\n')
        .map(line => line.trim())
        .filter(line => line.length > 0)
        .map(compressFieldLine)
        .join(' | ');

    const prefix = chunk.category === 'faction' ? `[FACTION: ${header}]`
                 : chunk.category === 'location' ? `[LOC: ${header}]`
                 : chunk.category === 'character' ? `[NPC: ${header}]`
                 : `[${header}]`;

    return `${prefix} ${compressedLines}`;
}

/**
 * Minify an NPC entry for AI consumption.
 * Drops verbose labels and compresses into a single dense line.
 * 
 * Before: [ASH HUANG (None)] Alive | Affinity: 50/100 (Neutral) | Asian male... | Goals: ...
 * After:  [ASH_HUANG] Alive | Asian male... | panicked | Goals: ...
 *
 * Sentiment toward the PC and personality reach the LLM as WORD-BANDS via
 * the PLAY AS directive (payloadWorldContext) — never as raw numbers here. `aff:NN` was dropped (redundant with the
 * [Aff: …] band), and the free-text personality is omitted once the personality hexagon exists
 * so the model sees one personality signal, not two.
 */
export function minifyNPC(npc: NPCEntry, offStage?: boolean, goalSentElsewhere = false, limits: NpcFieldLimits = NPC_FIELD_FLOORS): string {
    const aliases = npc.aliases ? `(${npc.aliases})` : '';
    const name = npc.name.toUpperCase();
    const status = npc.status || 'Alive';
    const frozenTag = offStage ? ' [KNOWLEDGE FROZEN]' : '';

    const appearance = clipLine(npc.appearance || '?', limits.appearance);

    const personalityRaw = npc.personality || npc.disposition || '';
    const personality = npc.personalityHex
        ? ''
        : clipLine(personalityRaw || '?', limits.personality);

    // Goals are not sent when the caller already sends wants.long as GOAL (full detail):
    // the free text would repeat it. Brief NPCs get no GOAL line, so they keep goals.
    const goals = goalSentElsewhere ? '' : (npc.goals || '');

    const parts = [appearance];
    if (personality) parts.push(personality);
    if (goals) parts.push(goals);
    return `[${name}${aliases}]${frozenTag} ${status} | ${parts.join(' | ')}`;
}
