import { describe, expect, it, vi } from 'vitest';
import { assembleWorldBlocks, trimWorldBlocks } from '../payloadWorldContext';
import { countTokens } from '../../infrastructure';
import { npcFieldLimits, NPC_FIELD_FLOORS } from '../../npc/npcFieldLimits';
import type { GameContext, LoreChunk, NPCEntry } from '../../../types';

const VOICE = 'Clipped military sentences that never waste a word, dropping into a warm southern drawl whenever she talks about her brother.';
const npc = (n: number): NPCEntry => ({
    id: `n${n}`, name: `Mira${n}`, aliases: '', appearance: 'Tall woman with a scar. '.repeat(20), disposition: '', goals: '',
    voice: VOICE, exampleOutput: 'Hold the line. '.repeat(30), wants: { short: ['find the ledger'], medium: ['clear her name '.repeat(20)], long: 'restore the house '.repeat(20) },
    hardBoundaries: ['will not abandon a wounded soldier on the field, whatever the order says'],
} as unknown as NPCEntry);

const npcBlock = (count: number, npcBudget?: number) => {
    const ledger = Array.from({ length: count }, (_, i) => npc(i));
    return assembleWorldBlocks({
        context: {} as GameContext, history: [], userMessage: ledger.map(n => n.name).join(' '), npcLedger: ledger,
        onStageNpcIds: ledger.map(n => n.id), npcBudget, addTrace: vi.fn(),
    }).find(b => b.source === 'Active NPCs')!;
};

describe('NPC text scales with the NPC budget', () => {
    it('keeps the short lengths without a budget', () => {
        expect(npcFieldLimits(0, 1)).toEqual(NPC_FIELD_FLOORS);
        expect(npcBlock(1).content).not.toContain('southern drawl');
    });

    it('sends the whole voice and boundary when there is room', () => {
        const { content } = npcBlock(1, 5000);
        expect(content).toContain(VOICE);
        expect(content).toContain('whatever the order says');
    });

    it('never costs a character who fits at the short lengths', () => {
        const short = npcBlock(6).tokens;
        for (const budget of [short, short + 40, short * 2]) {
            const block = npcBlock(6, budget);
            expect(block.tokens).toBeLessThanOrEqual(budget);
            expect(trimWorldBlocks([block], budget, vi.fn()).worldContent).toContain('MIRA5');
        }
    });
});

describe('lore under a tight budget', () => {
    it('keeps the leading entries instead of dropping the block', () => {
        const relevantLore = ['Ashford', 'Brimhold', 'Cawdor'].map((header, i) => ({
            id: `l${i}`, header, category: i === 1 ? 'faction' : 'location', content: `${header} detail. `.repeat(30), tokens: 100,
        })) as unknown as LoreChunk[];
        const block = assembleWorldBlocks({ context: {} as GameContext, history: [], userMessage: '', relevantLore, addTrace: vi.fn() })
            .find(b => b.source === 'RAG Lore')!;
        const { worldContent } = trimWorldBlocks([block], block.tokens - 20, vi.fn());
        expect(worldContent).toContain('[LOC: Ashford]');
        expect(worldContent).toContain('[FACTIONS]\n[FACTION: Brimhold]');
        expect(worldContent).not.toContain('Cawdor');
        expect(worldContent.endsWith('[END WORLD LORE]')).toBe(true);
        expect(countTokens(worldContent)).toBeLessThanOrEqual(block.tokens - 20);
    });
});
