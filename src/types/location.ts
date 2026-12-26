// Places the story has visited (port of mainApp's location ledger, without its map).

/** How far apart two places are. Nearest first in DISTANCE_BANDS (services/location/distance.ts). */
export type DistanceBand = 'adjacent' | 'nearby' | 'local' | 'regional' | 'far' | 'distant' | 'remote' | 'farthest';
export type TravelMode = 'foot' | 'cart' | 'horseback' | 'boat' | 'flying';

export type LocationConnection = { toId: string; band: DistanceBand; note?: string };

export type LocationEntry = {
    id: string;
    name: string;
    /** Comma-separated, like NPCEntry.aliases. */
    aliases: string;
    /** The region, city or district it is in. */
    broadLocation: string;
    /** Rooms and sub-areas. */
    features: string[];
    connections: LocationConnection[];
    description: string;
    /** What has changed about it, such as "burned down". */
    status?: string;
    source: 'llm' | 'manual';
};

/** A place the story named that is not on the list; the player adds or dismisses it. */
export type LocationSuggestion = { name: string; connectedTo?: string; context?: string; firstSeen: number };

/** A journey under way. One press of Continue is one day. */
export type TravelState = { fromId: string; toId: string; mode: TravelMode; day: number; totalDays: number };
