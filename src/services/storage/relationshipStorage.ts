import { get as idbGet, set as idbSet, update as idbUpdate } from 'idb-keyval';
import type { RelationshipMemoryRecord } from '../../types';
import { pruneRelationshipMemoriesForScenes } from '../archive/relationshipMemory';
import { k } from './_helpers';

export type RelationshipMemories = { npcToMc: RelationshipMemoryRecord[]; npcToNpc: RelationshipMemoryRecord[] };

const key = (cid: string) => k(cid, 'relationship_memories');
const EMPTY: RelationshipMemories = { npcToMc: [], npcToNpc: [] };

export const relationshipStorage = {
    async get(cid: string): Promise<RelationshipMemories> {
        return (await idbGet<RelationshipMemories>(key(cid))) ?? EMPTY;
    },

    async set(cid: string, memories: RelationshipMemories): Promise<void> {
        await idbSet(key(cid), memories);
    },

    /** Reads, changes and saves in one step, so two background ratings can't drop each other's memories. */
    async update(cid: string, change: (current: RelationshipMemories) => RelationshipMemories): Promise<void> {
        await idbUpdate<RelationshipMemories>(key(cid), current => change(current ?? EMPTY));
    },

    /** Forgets what was recorded in scenes that left the archive. Hand-written memories stay. */
    async pruneScenes(cid: string, isRemoved: (sceneNumber: number) => boolean): Promise<void> {
        if (!(await idbGet(key(cid)))) return;
        await relationshipStorage.update(cid, current => pruneRelationshipMemoriesForScenes(current, isRemoved));
    },

    /** Two NPCs became one: the memories of and about the removed one go to the one that stays. */
    async moveNpc(cid: string, fromId: string, toId: string): Promise<void> {
        if (!(await idbGet(key(cid)))) return;
        const move = (list: RelationshipMemoryRecord[]) => list
            .map(r => ({ ...r, subject: r.subject === fromId ? toId : r.subject, target: r.target === fromId ? toId : r.target }))
            .filter(r => r.subject !== r.target);
        await relationshipStorage.update(cid, c => ({ npcToMc: move(c.npcToMc), npcToNpc: move(c.npcToNpc) }));
    },
};
