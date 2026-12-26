/**
 * Who the player is playing. Any ledger entry can be the player character (a canon
 * character included), but only one at a time: taking one over hands the previous one
 * back to the AI as an ordinary NPC with their record intact.
 */

import type { CharacterProfileState, NPCEntry } from '../../types';

const key = (s: string | undefined) => (s ?? '').trim().toLowerCase();

/** Leaves `pcId` as the only player character. Same array back when nothing changed. */
export function withSinglePC(ledger: NPCEntry[], pcId: string): NPCEntry[] {
    if (!ledger.some(n => n.isPC && n.id !== pcId)) return ledger;
    return ledger.map(n => (n.isPC && n.id !== pcId ? { ...n, isPC: false } : n));
}

/** The entry with exactly this name, if any. */
export function findSameName(name: string | undefined, ledger: NPCEntry[]): NPCEntry | undefined {
    const k = key(name);
    return k ? ledger.find(n => key(n.name) === k) : undefined;
}

/** An entry that may be the same person: one name is just the other's first name. */
export function findSimilarName(name: string | undefined, ledger: NPCEntry[]): NPCEntry | undefined {
    const k = key(name);
    if (!k) return undefined;
    return ledger.find(n => {
        const other = key(n.name);
        if (!other || other === k) return false;
        return other.split(/\s+/)[0] === k || k.split(/\s+/)[0] === other;
    });
}

/** Whether the Character Profile already describes this character. */
function profileIsAbout(profile: CharacterProfileState | undefined, pc: Pick<NPCEntry, 'name' | 'aliases'>): boolean {
    const name = key(profile?.identity?.name);
    if (!name) return false;
    const names = [pc.name, ...(pc.aliases ?? '').split(',')].map(key).filter(Boolean);
    return names.some(n => n === name || n.split(/\s+/)[0] === name || name.split(/\s+/)[0] === n);
}

/**
 * Whether taking over `pc` must restart the Character Profile, because its traits
 * describe somebody else. A profile with no name is kept unless another character was
 * being played.
 */
export function profileNeedsReset(
    profile: CharacterProfileState | undefined,
    pc: Pick<NPCEntry, 'name' | 'aliases'>,
    previousPC: NPCEntry | undefined,
): boolean {
    const hasContent = !!profile && (!!key(profile.identity?.name) || (profile.activeTraits?.length ?? 0) > 0 || !!profile.stats);
    if (!hasContent || profileIsAbout(profile, pc)) return false;
    return !!previousPC || !!key(profile?.identity?.name);
}

/** The Character Profile for a newly taken-over character. */
export function profileForPC(profile: CharacterProfileState | undefined, pc: Pick<NPCEntry, 'name' | 'archetype'>, reset: boolean): CharacterProfileState {
    if (reset || !profile) return { identity: { name: pc.name, archetype: pc.archetype }, activeTraits: [] };
    return {
        ...profile,
        identity: { ...profile.identity, name: profile.identity?.name || pc.name, archetype: profile.identity?.archetype ?? pc.archetype },
    };
}
