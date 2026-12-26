// Relationship memory (port of mainApp types/campaign.ts): what each NPC remembers of the
// player character and of each other.

export type RelationshipMemorySource = 'recorded' | 'user' | 'era';

export const RELATIONSHIP_MEMORY_MOODS = [
    'tender', 'companionable', 'triumphant', 'humbling',
    'hostile', 'fraught', 'grave', 'logistical',
] as const;

export const RELATIONSHIP_MEMORY_IMPACTS = [
    'passing', 'remembered', 'formative', 'carried',
] as const;

/** What a memory is about. Two memories contradict only when they share one. Not the
 *  "theme charge" of the reading layer, which is how a room's mood stirs a memory's. */
export const RELATIONSHIP_MEMORY_THEMES = [
    'trust', 'loyalty', 'safety', 'boundaries',
    'affection', 'respect', 'control', 'values',
] as const;

/** Things that go on happening between two people, so their repeats can be counted. Habits only:
 *  a turning point (a rescue, a betrayal, a lie) must never be merged with another, so it has no
 *  entry here and is stored as `''`. */
export const RELATIONSHIP_MEMORY_KINDS = [
    'kiss', 'embrace', 'touch', 'sex', 'flirting', 'teasing', 'comfort', 'care',
    'praise', 'gift', 'shared meal', 'shared fun', 'talk', 'help', 'training',
    'fighting together', 'argument', 'insult', 'threat', 'order', 'cold shoulder', 'violence',
] as const;

export type RelationshipMemoryKind = typeof RELATIONSHIP_MEMORY_KINDS[number];
export type RelationshipMemoryTheme = typeof RELATIONSHIP_MEMORY_THEMES[number];
export type RelationshipMemoryMood = typeof RELATIONSHIP_MEMORY_MOODS[number];
export type RelationshipMemoryImpact = typeof RELATIONSHIP_MEMORY_IMPACTS[number];

export type RelationshipMemoryRecord = {
    sceneId: string;
    subject: string;
    target: string;
    mood: RelationshipMemoryMood;
    impact: RelationshipMemoryImpact;
    /** What the OTHER person did, or what happened. Shared truth — both people in the room
     *  would agree it happened. Optional in TypeScript (legacy records on disk lack it),
     *  required on write. Distinct from `outcome`, which is
     *  this subject's visible reaction. Do not merge them. */
    event?: string;
    outcome: string;
    carriedNote?: string;
    /** At most two. `[]` means none fit; missing means not sorted yet (older records). */
    themes?: RelationshipMemoryTheme[];
    /** Which habit it was, so repeats can be counted. `''` means it stands on its own; missing
     *  means not labelled yet (older records). */
    kind?: RelationshipMemoryKind | '';
    source: RelationshipMemorySource;
    subjectInferred?: boolean;
    /** Read-time only: a line standing for many old memories; never written back to the full log. */
    eraId?: string;
    /** Read-time only: how many memories an era or a counted repeat stands for. */
    absorbedCount?: number;
};

export type RelationshipMemoryFault = {
    sceneId: string;
    message: string;
    /** The whole rating failed, so nothing was recorded and the scene can be rated again. */
    ratingFailed?: boolean;
};

/** The stable slots returned by the per-NPC stance reasoning pass. */
export type RelationshipStanceSlots = {
    wantsNow: string;
    hiding: string;
    wont: string;
    inTension: string[];
    believes: string;
    manner: string;
    strain: string;
    considered: string[];
    readRoomAs: string;
};

/** A scored, displayable relationship record used by the stance tuning panel. */
export type RelationshipStanceRecord = RelationshipMemoryRecord & {
    injectionScore: number;
    line: string;
};

/** Scene-specific stance result. It is rendered below the payload cache boundary. */
export type RelationshipStance = {
    npcId: string;
    npcName: string;
    targetName: string;
    sceneId: string;
    sceneKey: string;
    statuses: string;
    nonNegotiables: string;
    tier: 'deep' | 'cheap';
    tierScore: number;
    clashCount: number;
    pinCount: number;
    forcedDeep: boolean;
    topRecords: RelationshipStanceRecord[];
    stance?: RelationshipStanceSlots;
};
