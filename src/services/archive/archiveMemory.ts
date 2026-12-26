import { NON_NAME_WORDS, computePairIdf, computeTagIdf, countOpenHooksByPerson, deriveActiveTags, scoreOpenHooks, scorePersonTagPairs, scoreSceneTags } from './sceneTags';
import type { ArchiveIndexEntry, ArchiveScene, ChatMessage, NPCEntry, SemanticFact } from '../../types';
import type { SearchHit } from '../embedding/vectorSearch';
import { countTokens } from '../infrastructure';
import { offlineStorage } from '../storage';

/**
 * archiveMemory.ts
 *
 * T4 Memory — Index-based retrieval over lossless .archive.md content.
 *
 * Hybrid recall: IDF-weighted keyword ranking fused with embedding ranking via RRF.
 * Keywords are down-weighted by IDF so common terms count less than rare distinctive ones.
 * Embeddings and keywords are two independent rankers fused by Reciprocal Rank Fusion.
 */

// ─── IDF Computation ───

let _idfCache: { sig: string; idf: Record<string, number> } | null = null;

function indexSignature(index: ArchiveIndexEntry[]): string {
    if (index.length === 0) return '';
    const first = index[0].sceneId;
    const last = index[index.length - 1].sceneId;
    const tsLast = index[index.length - 1].timestamp;
    return `${index.length}:${first}:${last}:${tsLast}`;
}

export function computeArchiveIdf(index: ArchiveIndexEntry[]): Record<string, number> {
    const sig = indexSignature(index);
    if (_idfCache && _idfCache.sig === sig) return _idfCache.idf;

    const N = index.length;
    const df: Record<string, number> = {};

    for (const entry of index) {
        const seen = new Set<string>();
        const kwStrengths = entry.keywordStrengths ?? {};
        const npcStrengths = entry.npcStrengths ?? {};
        if (Object.keys(kwStrengths).length > 0 || Object.keys(npcStrengths).length > 0) {
            for (const kw of Object.keys(kwStrengths)) {
                const k = kw.toLowerCase();
                if (!seen.has(k)) { seen.add(k); df[k] = (df[k] || 0) + 1; }
            }
            for (const npc of Object.keys(npcStrengths)) {
                const k = npc.toLowerCase();
                if (!seen.has(k)) { seen.add(k); df[k] = (df[k] || 0) + 1; }
            }
        } else {
            for (const kw of entry.keywords) {
                const k = kw.toLowerCase();
                if (!seen.has(k)) { seen.add(k); df[k] = (df[k] || 0) + 1; }
            }
            for (const npc of entry.npcsMentioned) {
                const k = npc.toLowerCase();
                if (!seen.has(k)) { seen.add(k); df[k] = (df[k] || 0) + 1; }
            }
        }
    }

    const idf: Record<string, number> = {};
    for (const [term, count] of Object.entries(df)) {
        idf[term] = Math.log(1 + (N - count + 0.5) / (count + 0.5));
    }

    _idfCache = { sig, idf };
    return idf;
}

export function clearIdfCache(): void {
    _idfCache = null;
}

// ─── Keyword Relevance Scoring ───

type ScoreResult = {
    keywordRelevance: number;
    recency: number;
    importance: number;
};

function scoreEntry(
    entry: ArchiveIndexEntry,
    contextText: string,
    contextActivations: Record<string, number>,
    totalScenes: number,
    idf: Record<string, number>
): ScoreResult {
    const sceneNum = parseInt(entry.sceneId, 10) || 0;
    const turnsSince = totalScenes - sceneNum;
    const halfLife = Math.max(40, 0.2 * totalScenes);
    const recency = Math.pow(0.5, Math.max(0, turnsSince) / halfLife);

    const importance = entry.importance ?? 5;

    let keywordRelevance = 0;
    const kwStrengths = entry.keywordStrengths ?? {};
    for (const [keyword, strength] of Object.entries(kwStrengths)) {
        if (contextActivations[keyword]) {
            const idfWeight = idf[keyword] ?? 1;
            keywordRelevance += contextActivations[keyword] * strength * idfWeight;
        }
    }
    const npcStrengths = entry.npcStrengths ?? {};
    for (const [npc, strength] of Object.entries(npcStrengths)) {
        // The index stores display names ("Rin Holmes"); activations and IDF key on lowercase.
        const key = npc.toLowerCase();
        if (contextActivations[key]) {
            const idfWeight = idf[key] ?? 1;
            keywordRelevance += contextActivations[key] * strength * 1.5 * idfWeight;
        }
    }

    if (entry.events && entry.events.length > 0) {
        let eventActivation = 0;
        for (const event of entry.events) {
            const eventImportanceScale = (event.importance ?? 5) / 10;
            let perEvent = 0;
            for (const name of (event.characters ?? [])) {
                const key = name.toLowerCase();
                if (contextActivations[key]) {
                    const idfWeight = idf[key] ?? 1;
                    perEvent += contextActivations[key] * 1.5 * idfWeight;
                }
            }
            for (const fieldNames of [event.locations ?? [], event.items ?? [], event.concepts ?? []]) {
                for (const name of fieldNames) {
                    const key = name.toLowerCase();
                    if (contextActivations[key]) {
                        const idfWeight = idf[key] ?? 1;
                        perEvent += contextActivations[key] * 1.0 * idfWeight;
                    }
                }
            }
            eventActivation += perEvent * eventImportanceScale;
        }
        keywordRelevance += Math.min(15, eventActivation);
    }

    if (Object.keys(kwStrengths).length === 0 && Object.keys(npcStrengths).length === 0 && !(entry.events && entry.events.length > 0)) {
        for (const kw of entry.keywords) {
            const k = kw.toLowerCase();
            if (contextText.includes(k)) {
                const exactMatch = new RegExp(`\\b${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
                const idfWeight = idf[k] ?? 1;
                keywordRelevance += (exactMatch.test(contextText) ? 2 : 0.5) * idfWeight;
            }
        }
        for (const npc of entry.npcsMentioned) {
            const k = npc.toLowerCase();
            if (contextText.includes(k)) {
                const idfWeight = idf[k] ?? 1;
                keywordRelevance += 3 * idfWeight;
            }
        }
    }

    return { keywordRelevance, recency, importance };
}

/**
 * Extract graded context activations from the current conversation.
 * Returns a map of keyword -> activation weight (0-1).
 * User message = 1.0, last 3 assistant messages = 0.7, last 10 messages = 0.3.
 */
export function extractContextActivations(
    userMessage: string,
    recentMessages: ChatMessage[],
    npcLedger?: NPCEntry[]
): Record<string, number> {
    const activations: Record<string, number> = {};

    // 2-char minimum to capture short NPC names common in fantasy settings (e.g. "Xi", "Ka", "Al")
    const userWords = userMessage.toLowerCase().match(/[a-z]{2,}/g) || [];
    for (const word of userWords) activations[word] = 1.0;

    const userProperNouns = userMessage.match(/[A-Z][A-Za-z]{1,}(?:\s[A-Z][A-Za-z]{1,})*/g) || [];
    for (const noun of userProperNouns) activations[noun.toLowerCase()] = 1.0;

    const recentWindow = recentMessages.slice(-30);
    for (let i = 0; i < recentWindow.length; i++) {
        const msg = recentWindow[i];
        const turnsBack = recentWindow.length - 1 - i;
        const weight = Math.max(0.15, Math.pow(0.92, turnsBack));
        const words = (msg.content || '').toLowerCase().match(/[a-z]{2,}/g) || [];
        const properNouns = (msg.content || '').match(/[A-Z][A-Za-z]{1,}(?:\s[A-Z][A-Za-z]{1,})*/g) || [];
        for (const word of words) {
            if (!activations[word] || activations[word] < weight) activations[word] = weight;
        }
        for (const noun of properNouns) {
            const k = noun.toLowerCase();
            if (!activations[k] || activations[k] < weight) activations[k] = weight;
        }
    }

    if (npcLedger) {
        // Only NPCs named in the current exchange count. Activating the whole ledger gave
        // every scene with any known NPC a match, whoever this turn was actually about.
        const activateNpcs = (text: string, weight: number) => {
            for (const npc of namedNpcs(text, npcLedger)) {
                const name = npc.name.toLowerCase();
                activations[name] = Math.max(activations[name] ?? 0, weight);
                for (const alias of (npc.aliases ?? '').split(',').map(a => a.trim().toLowerCase()).filter(Boolean)) {
                    activations[alias] = Math.max(activations[alias] ?? 0, weight);
                }
            }
        };
        const last3Gm = recentMessages.filter(m => m.role === 'assistant').slice(-3);
        activateNpcs(last3Gm.map(m => m.content || '').join('\n'), 0.7);
        activateNpcs(userMessage, 1.0);
    }

    return activations;
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Ledger NPCs named as whole words in `text`, in any capitalisation: full name, alias,
 *  or a single name word ("Rin" for "Rin Holmes"). */
export function namedNpcs(text: string, ledger: readonly NPCEntry[]): NPCEntry[] {
    if (!text) return [];
    const named = (term: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(term)}(?![\\p{L}\\p{N}])`, 'iu').test(text);
    return ledger.filter(npc => {
        if (typeof npc.name !== 'string' || npc.name.trim() === '') return false;
        const terms = [
            npc.name.trim(),
            ...(npc.aliases ?? '').split(',').map(a => a.trim()),
            ...npc.name.split(/\s+/).filter(word => word.length >= 3 && !NON_NAME_WORDS.has(word.toLowerCase())),
        ].filter(term => term.length >= 2);
        return terms.some(named);
    });
}

// Small on purpose: on a long campaign most scenes carry a divergence entry, so anything
// bigger than a tie-breaker would rank the mark above what the scene is actually about.
export const DIVERGENCE_RELEVANCE_BONUS = 0.5;

/**
 * Expand context activations using semantic fact relationships.
 * If context mentions "Malachar" and a fact says "X killed_by Malachar",
 * then "x" also gets activated (weaker weight).
 */
export function expandActivationsWithFacts(
    activations: Record<string, number>,
    facts?: SemanticFact[]
): Record<string, number> {
    if (!facts || facts.length === 0) return activations;

    const expanded = { ...activations };

    for (const fact of facts) {
        const sLower = fact.subject.toLowerCase();
        const oLower = fact.object.toLowerCase();
        if (expanded[sLower] && !expanded[oLower]) {
            expanded[oLower] = expanded[sLower] * 0.5;
        }
        if (expanded[oLower] && !expanded[sLower]) {
            expanded[sLower] = expanded[oLower] * 0.5;
        }
    }

    return expanded;
}

// ─── RRF Fusion ───

export function fuseRecall(
    keywordRanked: string[],
    embeddingRanked: string[],
    k = 60,
    keywordWeight = 1.0,
    embeddingWeight = 1.0
): string[] {
    const allIds = new Set<string>([...keywordRanked, ...embeddingRanked]);
    if (allIds.size === 0) return [];
    if (keywordRanked.length === 0) return embeddingRanked;
    if (embeddingRanked.length === 0) return keywordRanked;

    const scores = new Map<string, number>();

    for (const id of allIds) {
        let score = 0;
        const kwRank = keywordRanked.indexOf(id);
        if (kwRank !== -1) score += keywordWeight / (k + kwRank + 1);
        const embRank = embeddingRanked.indexOf(id);
        if (embRank !== -1) score += embeddingWeight / (k + embRank + 1);
        scores.set(id, score);
    }

    return Array.from(scores.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([id]) => id);
}

function computeDynamicMax(keywordRanked: string[], embeddingRanked: string[], maxScenes?: number): number {
    if (maxScenes !== undefined) return maxScenes;
    const keywordSet = new Set(keywordRanked);
    let consensus = 0;
    for (const id of embeddingRanked) {
        if (keywordSet.has(id)) consensus++;
    }
    if (consensus >= 3) return 5;
    if (consensus >= 1) return 4;
    return 3;
}

/**
 * Search the archive index using IDF-weighted keyword scoring fused with
 * embedding ranking via Reciprocal Rank Fusion (RRF).
 */
export function retrieveArchiveMemory(
    index: ArchiveIndexEntry[],
    userMessage: string,
    recentMessages: ChatMessage[],
    npcLedger?: NPCEntry[],
    maxScenes?: number,
    semanticFacts?: SemanticFact[],
    sceneRanges?: [string, string][],
    semanticCandidateIds?: string[] | SearchHit[],
    divergenceSceneIds?: Set<string>,
    filters?: { characters?: string[]; locations?: string[]; items?: string[]; concepts?: string[]; eventTypes?: string[] },
    /** Scenes still in the chat history the writer sees; recalling them wastes the budget. */
    excludeSceneIds?: ReadonlySet<string>,
): string[] {
    if (!index || index.length === 0) {
        console.log('[Archive Retrieval] Index is empty — no recall.');
        return [];
    }

    const contextText = [
        userMessage,
        ...recentMessages.slice(-3).map(m => m.content || '')
    ].join('\n').toLowerCase();

    let contextActivations = extractContextActivations(userMessage, recentMessages, npcLedger);
    contextActivations = expandActivationsWithFacts(contextActivations, semanticFacts);

    let scopedIndex = index;
    if (sceneRanges && sceneRanges.length > 0) {
        scopedIndex = index.filter(entry => {
            const sceneNum = parseInt(entry.sceneId, 10);
            return sceneRanges.some(([start, end]) => {
                const s = parseInt(start, 10);
                const e = parseInt(end, 10);
                return sceneNum >= s && sceneNum <= e;
            });
        });
    }

    if (excludeSceneIds?.size) scopedIndex = scopedIndex.filter(entry => !excludeSceneIds.has(entry.sceneId));

    const activeTags = deriveActiveTags(index, userMessage);
    const tagIdf = computeTagIdf(index);
    const pairIdf = computePairIdf(index);
    const hookCounts = countOpenHooksByPerson(index);
    const idf = computeArchiveIdf(index);
    const totalScenes = scopedIndex.length;

    const scored = scopedIndex.map(entry => {
        const scoredEntry = scoreEntry(
            entry, contextText, contextActivations, totalScenes, idf
        );
        const { recency, importance } = scoredEntry;
        let { keywordRelevance } = scoredEntry;
        keywordRelevance += scoreSceneTags(entry, activeTags, tagIdf);
        keywordRelevance += scorePersonTagPairs(entry, activeTags, contextActivations, pairIdf);
        keywordRelevance += scoreOpenHooks(entry, contextActivations, hookCounts);
        // A nudge, not a pass: only for scenes that already match this turn. The divergence
        // register itself reaches the writer separately, whichever scenes are recalled.
        if (keywordRelevance > 0 && divergenceSceneIds?.has(entry.sceneId)) keywordRelevance += DIVERGENCE_RELEVANCE_BONUS;

        let filterBoost = 1.0;
        if (filters && entry.events && entry.events.length > 0) {
            const matched = entry.events.some(ev => {
                if (filters.eventTypes && filters.eventTypes.includes(ev.eventType)) return true;
                if (filters.characters && ev.characters?.some(c => filters.characters!.some(f => c.toLowerCase().includes(f.toLowerCase())))) return true;
                if (filters.locations && ev.locations?.some(l => filters.locations!.some(f => l.toLowerCase().includes(f.toLowerCase())))) return true;
                if (filters.items && ev.items?.some(i => filters.items!.some(f => i.toLowerCase().includes(f.toLowerCase())))) return true;
                if (filters.concepts && ev.concepts?.some(c => filters.concepts!.some(f => c.toLowerCase().includes(f.toLowerCase())))) return true;
                return false;
            });
            if (matched) filterBoost = 1.5;
        }

        return {
            sceneId: entry.sceneId,
            keywordRelevance,
            tiebreak: (0.1 * recency) + (0.05 * importance),
            filterBoost,
        };
    });

    const keywordRelevant = scored
        .filter(s => s.keywordRelevance > 0)
        .sort((a, b) => {
            const aScore = a.keywordRelevance * a.filterBoost + a.tiebreak;
            const bScore = b.keywordRelevance * b.filterBoost + b.tiebreak;
            return bScore - aScore;
        });
    const keywordRanked = keywordRelevant.map(s => s.sceneId);

    const scopedSceneIds = scopedIndex.length < index.length
        ? new Set(scopedIndex.map(e => e.sceneId))
        : null;

    let embeddingRanked: string[];
    if (Array.isArray(semanticCandidateIds) && semanticCandidateIds.length > 0) {
        if (typeof semanticCandidateIds[0] === 'object' && semanticCandidateIds[0] !== null && 'score' in (semanticCandidateIds[0] as SearchHit)) {
            const hits = (semanticCandidateIds as SearchHit[])
                .filter(h => !scopedSceneIds || scopedSceneIds.has(h.id))
                .sort((a, b) => b.score - a.score)
                .map(h => h.id);
            embeddingRanked = hits;
        } else {
            const ids = (semanticCandidateIds as string[]).filter(id => !scopedSceneIds || scopedSceneIds.has(id));
            embeddingRanked = ids;
        }
    } else {
        embeddingRanked = [];
    }

    const fused = fuseRecall(keywordRanked, embeddingRanked);
    const dynamicMax = computeDynamicMax(keywordRanked, embeddingRanked, maxScenes);

    const result = fused.slice(0, dynamicMax);

    console.log(
        `[Archive Retrieval] Hybrid: ${keywordRanked.length} keyword hits, ${embeddingRanked.length} embedding hits, ` +
        `consensus → max ${dynamicMax}. Top: [${result.join(', ')}]`
    );

    return result;
}

/**
 * Fetch full verbatim scene content from the server for a set of scene IDs.
 *
 * Inclusion is decided by **rank order** (the order of `sceneIds` as passed in,
 * which comes from `retrieveArchiveMemory`'s relevance ranking). The token budget
 * is filled greedily from highest-rank to lowest-rank, so a high-ranked scene is
 * never dropped just because it has a later scene number. Once selected, scenes
 * are sorted chronologically for readable injection.
 */
export async function fetchArchiveScenes(
    campaignId: string,
    sceneIds: string[],
    tokenBudget = 3000,
    excludeSceneIds?: Set<string>
): Promise<ArchiveScene[]> {
    if (sceneIds.length === 0) return [];

    try {
        const raw = await offlineStorage.archive.getScenes(campaignId, sceneIds);

        const deduped = excludeSceneIds ? raw.filter(s => !excludeSceneIds.has(s.sceneId)) : raw;

        // Build a map for O(1) lookup so we can walk in rank order
        const byId = new Map(deduped.map(s => [s.sceneId, s] as const));

        // Walk sceneIds in rank order (highest relevance first) and fill the budget
        const selected: ArchiveScene[] = [];
        let usedTokens = 0;

        for (const id of sceneIds) {
            const scene = byId.get(id);
            if (!scene) continue; // not fetched (missing or excluded)

            const tokens = countTokens(scene.content);
            if (usedTokens + tokens > tokenBudget) {
                // Truncate if meaningful space remains; either way stop — lower-ranked
                // scenes are even less likely to fit
                const remaining = tokenBudget - usedTokens;
                if (remaining > 150) {
                    const maxChars = Math.floor(remaining * 4);
                    const truncated = scene.content.slice(0, maxChars) + '\n[...scene truncated for context budget...]';
                    selected.push({ sceneId: scene.sceneId, content: truncated, tokens: remaining });
                    usedTokens += remaining;
                }
                break;
            }
            selected.push({ sceneId: scene.sceneId, content: scene.content, tokens });
            usedTokens += tokens;
        }

        // Sort chronologically for readable injection (does not affect which scenes were chosen)
        selected.sort((a, b) => parseInt(a.sceneId) - parseInt(b.sceneId));

        console.log(
            `[Archive Retrieval] Fetched ${selected.length}/${raw.length} scenes ` +
            `(${usedTokens} tokens used of ${tokenBudget} budget).`
        );

        return selected;
    } catch (err) {
        console.warn('[Archive Retrieval] Error fetching scenes:', err);
        return [];
    }
}

/** Extra tokens a short line costs in the recall block beyond its own text (bullet, witness label). */
const SHORT_LINE_OVERHEAD_TOKENS = 12;

/**
 * The one-line form of a scene for the recall block: its AI-written definition, or,
 * for a scene archived before definitions existed, its extracted events.
 */
export function recallShortForm(entry: ArchiveIndexEntry | undefined): string | undefined {
    if (!entry) return undefined;
    if (entry.definition?.trim()) return entry.definition.trim();
    const events = (entry.events ?? []).map(e => e.text.trim()).filter(Boolean);
    return events.length > 0 ? events.join(' ') : undefined;
}

/**
 * Recall in two forms, so the budget reaches far more scenes than full text alone
 * (a median scene is ~1,275 tokens, so 3,000 tokens of full text held under two).
 *
 * `sceneIds` is best-first. The best scene is always given in full (cut to fit if it
 * is huge). Every other scene gets the room its short line needs reserved; then, in
 * rank order, a scene is given in full if it still fits whole, otherwise as its short
 * line. A scene with no short form is given in full or not at all, as before. With
 * no short forms anywhere this is exactly `fetchArchiveScenes`. Returned oldest first.
 */
export function fetchRecallScenes(
    campaignId: string,
    sceneIds: string[],
    tokenBudget: number,
    index: readonly ArchiveIndexEntry[],
): Promise<ArchiveScene[]> {
    const byId = new Map(index.map(e => [e.sceneId, e]));
    const shortForms = new Map<string, string>();
    for (const id of sceneIds) {
        const line = recallShortForm(byId.get(id));
        if (line) shortForms.set(id, line);
    }
    if (shortForms.size === 0) return fetchArchiveScenes(campaignId, sceneIds, tokenBudget);
    return fetchMixedRecallScenes(campaignId, sceneIds, tokenBudget, shortForms);
}

async function fetchMixedRecallScenes(
    campaignId: string,
    sceneIds: string[],
    tokenBudget: number,
    shortForms: ReadonlyMap<string, string>,
): Promise<ArchiveScene[]> {
    try {
        const raw = await offlineStorage.archive.getScenes(campaignId, sceneIds);
        const contentById = new Map(raw.map(s => [s.sceneId, s]));
        const ranked = sceneIds
            .map(id => contentById.get(id))
            .filter((s): s is { sceneId: string; content: string } => Boolean(s));
        if (ranked.length === 0) return [];

        const lineCost = (sceneId: string): number => {
            const line = shortForms.get(sceneId);
            return line ? countTokens(line) + SHORT_LINE_OVERHEAD_TOKENS : 0;
        };
        let reserved = ranked.slice(1).reduce((sum, s) => sum + lineCost(s.sceneId), 0);
        let used = 0;
        const selected: ArchiveScene[] = [];

        ranked.forEach((scene, i) => {
            const ownLine = i === 0 ? 0 : lineCost(scene.sceneId);
            reserved -= ownLine;
            const room = tokenBudget - used - reserved;
            const tokens = countTokens(scene.content);
            if (tokens <= room) {
                selected.push({ sceneId: scene.sceneId, content: scene.content, tokens, form: 'full' });
                used += tokens;
            } else if (i === 0 && room > 150) {
                const content = scene.content.slice(0, Math.floor(room * 4)) + '\n[...scene truncated for context budget...]';
                selected.push({ sceneId: scene.sceneId, content, tokens: room, form: 'full' });
                used += room;
            } else if (ownLine > 0 && ownLine <= tokenBudget - used - reserved) {
                selected.push({ sceneId: scene.sceneId, content: shortForms.get(scene.sceneId)!, tokens: ownLine, form: 'short' });
                used += ownLine;
            }
        });

        const full = selected.filter(s => s.form === 'full').length;
        console.log(
            `[Archive Retrieval] Recall: ${full} full + ${selected.length - full} short of ${ranked.length} ` +
            `(${used} tokens of ${tokenBudget} budget).`
        );
        return selected.sort((a, b) => parseInt(a.sceneId) - parseInt(b.sceneId));
    } catch (err) {
        console.warn('[Archive Retrieval] Error fetching scenes:', err);
        return [];
    }
}
