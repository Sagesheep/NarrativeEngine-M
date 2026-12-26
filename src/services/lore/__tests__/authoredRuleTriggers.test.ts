import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../storage/embeddingStorage', () => ({
    EMBEDDING_VERSION: 4,
    embeddingStorage: {
        getAll: vi.fn(() => Promise.resolve([])),
        getAllWithVersion: vi.fn(() => Promise.resolve([])),
        deleteByTypeAndId: vi.fn(() => Promise.resolve()),
        store: vi.fn(() => Promise.resolve()),
    },
}));
vi.mock('../../embedding/embeddingScheduler', () => ({
    enqueueProgressiveWithExistingCheck: vi.fn(() => Promise.resolve()),
}));
vi.mock('../../../utils/llmCall', () => ({
    llmCall: vi.fn(() => Promise.resolve('{"primary":["invented"],"secondary":["narrowing"]}')),
}));

import { chunkLoreFile } from '../loreChunker';
import { deriveDefaultMeta, indexRules } from '../rulesIndexer';
import { retrieveRelevantRules } from '../rulesRetriever';
import { llmCall } from '../../../utils/llmCall';
import type { ChatMessage, LLMProvider, RuleChunkMeta } from '../../../types';

const RULES = `### [CHUNK: RULES -- Calendar Operating Contract]
<!-- rag: keyword, triggers: calendar, schedule, priority: 10 -->
Keep one **dated record** of the calendar.

### [CHUNK: RULES -- Team Agency]
<!-- rag: keyword, triggers: combat, ambush, priority: 9 -->
Allies choose for themselves.

### Grappling Contests
A creature can attempt to grapple a target within reach.`;

const DICE = '\n[DICE OUTCOMES: COMBAT=(19 → Triumph) | KNOWLEDGE=(13 → Success)]';
const chunks = chunkLoreFile(RULES, 'rule');
const [calendar, team, grapple] = chunks;
const ids = (input: string, meta?: Record<string, RuleChunkMeta>, history: ChatMessage[] = []) =>
    retrieveRelevantRules(chunks, meta, input, 5000, history).map(c => c.id);
/** Saved before the fix: authored triggers mixed with title and bold words. */
const staleMeta = (over: Partial<RuleChunkMeta> = {}): RuleChunkMeta => ({
    id: calendar.id, activationModes: ['keyword'], triggerKeywords: ['calendar', 'schedule', 'contract', 'dated record'],
    secondaryKeywords: [], priority: 10, keywordsUserEdited: false, ...over,
});

describe('rule matching — dice line', () => {
    it('ignores the engine dice line in the input and in history', () => {
        const past = { id: 'm1', role: 'user', content: `I sit down.${DICE}`, timestamp: 1 } as ChatMessage;
        expect(ids(`Run scene${DICE}`, undefined, [past])).not.toContain(team.id);
    });

    it('still matches the same word when the story uses it', () => {
        expect(ids(`I brace for combat${DICE}`)).toContain(team.id);
    });
});

describe('rule matching — authored triggers', () => {
    it('does not add title or bold words to authored triggers', () => {
        expect(deriveDefaultMeta(calendar).triggerKeywords).toEqual(['calendar', 'schedule']);
    });

    it('still derives keywords for a chunk without authored triggers', () => {
        expect(deriveDefaultMeta(grapple).triggerKeywords).toContain('grappl');
    });

    it('ignores title words held in an older save', () => {
        expect(ids('he reads the contract terms', { [calendar.id]: staleMeta() })).not.toContain(calendar.id);
        expect(ids('she checks the schedule', { [calendar.id]: staleMeta() })).toContain(calendar.id);
    });

    it('keeps keywords the player edited', () => {
        const meta = { [calendar.id]: staleMeta({ keywordsUserEdited: true }) };
        expect(ids('he reads the contract terms', meta)).toContain(calendar.id);
    });
});

describe('indexRules — authored triggers', () => {
    beforeEach(() => vi.clearAllMocks());

    it('repairs older saves, keeping modes, and leaves player edits alone', async () => {
        const repaired = await indexRules('c1', RULES, { [calendar.id]: staleMeta({ activationModes: ['keyword', 'vector'] }) }, undefined, false);
        expect(repaired.chunkMeta[calendar.id].triggerKeywords).toEqual(['calendar', 'schedule']);
        expect(repaired.chunkMeta[calendar.id].activationModes).toEqual(['keyword', 'vector']);

        const edited = staleMeta({ keywordsUserEdited: true });
        const kept = await indexRules('c1', RULES, { [calendar.id]: edited }, undefined, false);
        expect(kept.chunkMeta[calendar.id]).toEqual(edited);
    });

    it('never asks the model to extend a short authored list', async () => {
        const provider = { endpoint: 'http://x', modelName: 'm' } as LLMProvider;
        const { chunkMeta } = await indexRules('c1', RULES, undefined, provider, true);
        expect(chunkMeta[calendar.id].triggerKeywords).toEqual(['calendar', 'schedule']);
        const prompts = vi.mocked(llmCall).mock.calls.map(c => String(c[1]));
        expect(prompts.some(p => p.includes('Calendar Operating Contract'))).toBe(false);
    });
});
