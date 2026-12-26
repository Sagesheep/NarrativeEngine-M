import type { DistanceBand, TravelMode } from '../../types';

/** Nearest first. A grid is a third of a day on foot, as on desktop's map. */
export const DISTANCE_BANDS: readonly { id: DistanceBand; minGrids: number; maxGrids: number }[] = [
    { id: 'adjacent', minGrids: 0, maxGrids: 0 },
    { id: 'nearby', minGrids: 1, maxGrids: 2 },
    { id: 'local', minGrids: 3, maxGrids: 6 },
    { id: 'regional', minGrids: 7, maxGrids: 15 },
    { id: 'far', minGrids: 16, maxGrids: 30 },
    { id: 'distant', minGrids: 31, maxGrids: 60 },
    { id: 'remote', minGrids: 61, maxGrids: 120 },
    { id: 'farthest', minGrids: 121, maxGrids: Infinity },
];

export const TRAVEL_MODES: readonly { id: TravelMode; label: string; phrase: string; gridsPerDay: number }[] = [
    { id: 'foot', label: 'On foot', phrase: 'on foot', gridsPerDay: 3 },
    { id: 'cart', label: 'Cart', phrase: 'by cart', gridsPerDay: 5 },
    { id: 'horseback', label: 'Horseback', phrase: 'on horseback', gridsPerDay: 8 },
    { id: 'boat', label: 'Boat', phrase: 'by boat', gridsPerDay: 10 },
    { id: 'flying', label: 'Flying', phrase: 'by air', gridsPerDay: 20 },
];

const bandOf = (band: DistanceBand) => DISTANCE_BANDS.find(b => b.id === band) ?? DISTANCE_BANDS[0];
export const modeOf = (mode: TravelMode | undefined) => TRAVEL_MODES.find(m => m.id === mode) ?? TRAVEL_MODES[0];
export const isBand = (value: unknown): value is DistanceBand => DISTANCE_BANDS.some(b => b.id === value);

export function dayRange(band: DistanceBand, mode: TravelMode = 'foot'): { min: number; max: number } {
    const { minGrids, maxGrids } = bandOf(band);
    const speed = modeOf(mode).gridsPerDay;
    return { min: Math.ceil(minGrids / speed), max: Math.ceil(maxGrids / speed) };
}

/** "same area", "1 day", "3–5 days", "41+ days". */
export function formatDays(band: DistanceBand, mode: TravelMode = 'foot'): string {
    const { min, max } = dayRange(band, mode);
    if (max === 0) return 'same area';
    if (max === Infinity) return `${min}+ days`;
    if (min === max) return min === 1 ? '1 day' : `${min} days`;
    return `${min}–${max} days`;
}

/** How many days this journey takes. Always the same for the same distance and mode. */
export function journeyDays(band: DistanceBand, mode: TravelMode): number {
    const { minGrids, maxGrids } = bandOf(band);
    if (maxGrids === 0) return 0;
    const grids = Number.isFinite(maxGrids) ? Math.round((minGrids + maxGrids) / 2) : Math.round(minGrids * 1.25);
    return Math.max(1, Math.ceil(grids / modeOf(mode).gridsPerDay));
}
