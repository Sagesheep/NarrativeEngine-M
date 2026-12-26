import { describe, expect, it } from 'vitest';
import type { CharacterProfileState, NPCEntry } from '../../types';
import { mergeLoreNPCs } from './npcCanon';
import { findSameName, findSimilarName, profileForPC, profileNeedsReset, withSinglePC } from './playerCharacter';
import { dedupeNPCLedger } from '../../store/slices/npcSlice';

const npc = (id: string, name: string, over: Partial<NPCEntry> = {}) => ({ id, name, aliases: '', ...over }) as NPCEntry;
const profile = (name?: string): CharacterProfileState => ({ identity: { name }, activeTraits: [{ text: 'Owes Mitsuru' }] as never });

describe('taking over a character', () => {
    it('hands the previous player character back as an NPC, record intact', () => {
        const out = withSinglePC([npc('a', 'Makoto', { isPC: true, personality: 'Quiet' }), npc('b', 'Akihiko Sanada', { isPC: true })], 'b');
        expect(out.map(n => n.isPC)).toEqual([false, true]);
        expect(out[0].personality).toBe('Quiet');
        expect(withSinglePC(out, 'b')).toBe(out);
    });

    it('restarts a profile that describes somebody else, and keeps one that is theirs', () => {
        const old = npc('a', 'Makoto', { isPC: true });
        const aki = npc('b', 'Akihiko Sanada');
        expect(profileNeedsReset(profile('Makoto'), aki, old)).toBe(true);
        expect(profileNeedsReset(profile('Makoto'), aki, undefined)).toBe(true);
        expect(profileNeedsReset(profile(), aki, old)).toBe(true);
        expect(profileNeedsReset(profile(), aki, undefined)).toBe(false);
        expect(profileNeedsReset(profile('Akihiko'), aki, undefined)).toBe(false);
        expect(profileNeedsReset({ identity: {}, activeTraits: [] }, aki, old)).toBe(false);
        expect(profileForPC(profile('Makoto'), aki, true)).toEqual({ identity: { name: 'Akihiko Sanada', archetype: undefined }, activeTraits: [] });
        expect(profileForPC(profile(), aki, false).activeTraits).toHaveLength(1);
    });

    it('finds an entry that is already this person', () => {
        const ledger = [npc('b', 'Akihiko Sanada')];
        expect(findSameName(' akihiko sanada ', ledger)?.id).toBe('b');
        expect(findSameName('Akihiko', ledger)).toBeUndefined();
        expect(findSimilarName('Akihiko', ledger)?.id).toBe('b');
        expect(findSimilarName('Akihiko Mori', ledger)).toBeUndefined();
    });
});

describe('the player character is never lost to a merge', () => {
    it('survives a lore re-import unchanged, with no NPC copy', () => {
        const pc = npc('pc', 'Akihiko Sanada', { isPC: true, canon: true, personality: 'Mine' });
        const out = dedupeNPCLedger(mergeLoreNPCs([pc], [npc('l1', 'Akihiko Sanada', { personality: 'Lore' }), npc('l2', 'Mitsuru Kirijo')]));
        expect(out.map(n => n.id)).toEqual(['pc', 'l2']);
        expect(out[0]).toBe(pc);
    });

    it('keeps the player character over an exact duplicate in either order, and both on a first-name match', () => {
        const pc = npc('pc', 'Akihiko', { isPC: true });
        expect(dedupeNPCLedger([pc, npc('x', 'Akihiko')]).map(n => n.id)).toEqual(['pc']);
        expect(dedupeNPCLedger([npc('x', 'Akihiko'), pc]).map(n => n.id)).toEqual(['pc']);
        expect(dedupeNPCLedger([npc('x', 'Akihiko Sanada'), pc]).map(n => n.id)).toEqual(['x', 'pc']);
        expect(dedupeNPCLedger([npc('x', 'Akihiko Sanada'), npc('y', 'Akihiko')]).map(n => n.id)).toEqual(['x']);
    });
});
