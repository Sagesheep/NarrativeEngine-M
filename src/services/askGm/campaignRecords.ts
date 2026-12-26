/** The saved facts an Ask GM question needs. All of it is found on the phone; no model call. */
import type { ChatMessage, NPCEntry } from '../../types';
import { fetchArchiveScenes, retrieveArchiveMemory } from '../archive';
import { isEmbedderReady, semanticSearch } from '../embedding';
import { buildLocationBlock } from '../location/placeBlocks';
import { resolvePlace } from '../location/locationParser';
import { chunkLoreFile, retrieveRelevantLore, searchLoreByQuery } from '../lore';
import { relationBand } from '../npc/agencyBands';
import { clipLine } from '../npc/npcFieldLimits';
import { renderPcSheet } from '../npc/pcFactMaintenance';
import type { StoreState } from '../ports/store';

const MAX_NPCS = 6;
const MAX_TRAITS = 12;
const MAX_FACTS = 8;
const MAX_SCENES = 4;
const SCENE_TOKENS = 3000;
const LORE_TOKENS = 2000;
const RECENT_MESSAGES = 4;

const WORD = /[\p{L}\p{M}\p{N}]/u;

/** Whether `name` appears in `text` as a whole word. */
function mentions(text: string, name: string): boolean {
    const needle = name.trim().toLowerCase();
    if (needle.length < 2) return false;
    const hay = text.toLowerCase();
    for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) {
        if (!WORD.test(hay[i - 1] ?? '') && !WORD.test(hay[i + needle.length] ?? '')) return true;
    }
    return false;
}

const named = (text: string, npc: NPCEntry) => [npc.name, ...(npc.aliases ?? '').split(',')].some(n => mentions(text, n));

function npcLine(npc: NPCEntry): string {
    const kit = [...(npc.signatureKit?.equipment ?? []), ...(npc.signatureKit?.abilities ?? [])].join(', ');
    const bits: [string, string | undefined, number][] = [
        ['aka', npc.aliases, 80], ['faction', npc.faction, 80], ['status', npc.status, 80],
        ['condition', npc.condition === 'healthy' ? undefined : npc.condition, 20],
        ['toward the player character', npc.pcRelation === undefined ? undefined : relationBand(npc.pcRelation), 40],
        ['appearance', npc.appearance, 200], ['personality', npc.personality || npc.disposition, 200],
        ['role', npc.storyRelevance, 200], ['goal', npc.wants?.long || npc.goals, 160], ['gear and powers', kit, 200],
    ];
    return `- ${npc.name}: ${bits.flatMap(([label, value, max]) => (clipLine(value, max) ? [`${label}: ${clipLine(value, max)}`] : [])).join('; ')}`;
}

/** Scenes the question asks for by number. */
function numberedScenes(question: string, ids: string[]): string[] {
    const wanted = new Set([...question.matchAll(/\bscenes?\s*#?(\d+)/gi)].map(m => parseInt(m[1], 10)));
    return ids.filter(id => wanted.has(parseInt(id, 10)));
}

export async function campaignRecords(store: StoreState, question: string): Promise<string> {
    const { context, npcLedger, loreChunks, archiveIndex, semanticFacts, messages, activeCampaignId } = store;
    if (!activeCampaignId) return '';
    const search = async (type: 'scene' | 'lore', limit: number) => {
        if (!isEmbedderReady()) return undefined;
        try { return await semanticSearch(activeCampaignId, [question], type, limit, 0.3) ?? undefined; }
        catch { return undefined; }
    };
    const [sceneHits, loreHits] = await Promise.all([search('scene', 20), search('lore', 12)]);

    const recent = messages.filter((m: ChatMessage) => (m.role === 'user' || m.role === 'assistant') && m.content?.trim()).slice(-RECENT_MESSAGES);
    const recentText = recent.map(m => m.content).join('\n');
    const cast = npcLedger.filter(n => !n.isPC);
    const asked = cast.filter(n => named(question, n));
    const present = cast.filter(n => !n.archived && !asked.includes(n) && (store.onStageNpcIds.includes(n.id) || named(recentText, n)));
    const terms = (question.toLowerCase().match(/\p{L}[\p{L}\p{M}'-]{2,}/gu) ?? []);
    const facts = semanticFacts
        .filter(f => terms.some(t => mentions(`${f.subject} ${f.predicate} ${f.object}`, t)))
        .sort((a, b) => b.importance - a.importance).slice(0, MAX_FACTS);
    const ledger = context.locationLedger ?? [];
    const places = ledger.filter(p => p.id !== context.currentPlaceId && [p.name, ...p.aliases.split(',')].some(n => resolvePlace(n, [p]) && mentions(question, n))).slice(0, 4);
    const traits = (context.characterProfile?.activeTraits ?? []).filter(t => !t.superseded)
        .sort((a, b) => b.importance - a.importance).slice(0, MAX_TRAITS);

    const lore = retrieveRelevantLore(loreChunks, question, LORE_TOKENS, undefined, loreHits);
    const rules = context.rulesRaw?.trim() ? searchLoreByQuery(chunkLoreFile(context.rulesRaw, 'rule'), question, LORE_TOKENS) : [];
    const ids = [...new Set([
        ...numberedScenes(question, archiveIndex.map(e => e.sceneId)),
        ...retrieveArchiveMemory(archiveIndex, question, [], npcLedger, MAX_SCENES, semanticFacts, undefined, sceneHits),
    ])].slice(0, MAX_SCENES);
    const scenes = await fetchArchiveScenes(activeCampaignId, ids, SCENE_TOKENS);

    const section = (title: string, lines: string[]) => (lines.length ? `${title}\n${lines.join('\n')}` : '');
    return [
        renderPcSheet(npcLedger.find(n => n.isPC), true),
        section('PLAYER CHARACTER FACTS', traits.map(t => `- ${t.text}`)),
        context.inventoryActive && context.inventory?.trim() ? `INVENTORY\n${context.inventory.trim()}` : '',
        buildLocationBlock(context),
        section('OTHER PLACES', places.map(p => `- ${p.name}${p.broadLocation ? ` (${p.broadLocation})` : ''}: ${clipLine(p.description, 300)}${p.status ? ` Status: ${p.status}` : ''}`)),
        section('CHARACTERS', [...asked, ...present].slice(0, MAX_NPCS).map(npcLine)),
        section('FACTS', facts.map(f => `- ${f.subject} ${f.predicate} ${f.object}`)),
        section('LORE', lore.map(c => `## ${c.header}\n${c.content}`)),
        section('RULES', rules.map(c => `## ${c.header}\n${c.content}`)),
        section('PAST SCENES', scenes.map(s => `--- Scene ${s.sceneId} ---\n${s.content}`)),
        section('THE STORY RIGHT NOW', recent.map(m => `${m.role === 'user' ? 'PLAYER' : 'GM'}: ${m.content}`)),
    ].filter(Boolean).join('\n\n');
}
