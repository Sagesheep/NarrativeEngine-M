/** Travel, one press per day (mainApp's journey without its map). No model call: each press posts a line the GM reads. */
import type { ChatMessage, DistanceBand, GameContext, LocationEntry, TravelMode, TravelState } from '../../types';
import { uid } from '../../utils/uid';
import { journeyDays, modeOf } from './distance';

type Step = { patch: Partial<GameContext>; message: ChatMessage };

export const placeName = (ledger: readonly LocationEntry[] | undefined, id: string | null | undefined) =>
    ledger?.find(l => l.id === id)?.name ?? 'an unknown place';

const line = (content: string): ChatMessage => ({ id: uid(), role: 'system', name: 'travel', content, timestamp: Date.now() });

function arrive(context: GameContext, toId: string, worldDay: number | undefined): Step {
    const day = worldDay === undefined ? '' : `Day ${worldDay} · `;
    return {
        patch: { travel: null, currentPlaceId: toId, currentFeature: null, ...(worldDay === undefined ? {} : { worldDay }) },
        message: line(`${day}arrived at ${placeName(context.locationLedger, toId)}`),
    };
}

/** Moves the journey one day on, or ends it. */
export function continueTravel(context: GameContext, travel: TravelState): Step {
    const worldDay = (context.worldDay ?? 1) + 1;
    const next = { ...travel, day: travel.day + 1 };
    if (next.day >= next.totalDays) return arrive(context, travel.toId, worldDay);
    return {
        patch: { travel: next, worldDay },
        message: line(`Day ${worldDay} · on the road to ${placeName(context.locationLedger, travel.toId)}, day ${next.day} of ${next.totalDays}`),
    };
}

/** Sets out from the current place. The first press already covers the first day. */
export function depart(context: GameContext, toId: string, band: DistanceBand, mode: TravelMode): Step | null {
    const fromId = context.currentPlaceId;
    const ledger = context.locationLedger ?? [];
    if (!fromId || fromId === toId || context.travel || !ledger.some(l => l.id === toId)) return null;
    const link = (entry: LocationEntry, id: string) =>
        entry.connections.some(c => c.toId === id) ? entry : { ...entry, connections: [...entry.connections, { toId: id, band }] };
    const locationLedger = ledger.map(l => (l.id === fromId ? link(l, toId) : l.id === toId ? link(l, fromId) : l));
    const totalDays = journeyDays(band, mode);
    const step = totalDays === 0 ? arrive(context, toId, context.worldDay) : continueTravel(context, { fromId, toId, mode, day: 0, totalDays });
    return { ...step, patch: { ...step.patch, locationLedger, travelMode: mode } };
}

export function stopTravel(context: GameContext, travel: TravelState): Step {
    return { patch: { travel: null }, message: line(`Journey to ${placeName(context.locationLedger, travel.toId)} ${modeOf(travel.mode).phrase} abandoned.`) };
}
