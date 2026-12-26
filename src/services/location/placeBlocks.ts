import type { GameContext, LocationEntry } from '../../types';
import { DISTANCE_BANDS, dayRange, formatDays, modeOf } from './distance';
import { placeName } from './travel';

const BLOCK_CHAR_CAP = 900;
const MAX_TRAVEL_FACTS = 3;

/** Where the player character is, for the final prompt message. '' when nothing is known. */
export function buildLocationBlock(context: GameContext): string {
    const ledger = context.locationLedger ?? [];
    const day = context.worldDay === undefined ? '' : `Day: ${context.worldDay}`;
    const { travel } = context;
    if (travel) {
        const to = placeName(ledger, travel.toId);
        return ['[LOCATION]', day,
            `On the road: ${placeName(ledger, travel.fromId)} → ${to} ${modeOf(travel.mode).phrase}, day ${travel.day} of ${travel.totalDays}.`,
            `The scene stays on this stretch of road. Do not skip ahead or arrive at ${to}; the player decides when the journey goes on.`,
        ].filter(Boolean).join('\n');
    }
    const place = ledger.find(l => l.id === context.currentPlaceId);
    if (!place) return day ? `[LOCATION]\n${day}` : '';

    const at = `At: ${place.name}${place.broadLocation ? ` (${place.broadLocation})` : ''}${context.currentFeature ? ` — ${context.currentFeature}` : ''}${place.status ? ` — ${place.status}` : ''}`;
    const near = place.connections.flatMap(c => {
        const other = ledger.find(l => l.id === c.toId);
        return other ? [`${other.name} (${formatDays(c.band)}${c.band === 'adjacent' ? '' : ' on foot'}${c.note ? `, ${c.note}` : ''})`] : [];
    });
    const features = [...place.features];
    const build = () => ['[LOCATION]', day, at, place.description,
        near.length > 0 ? `Nearby: ${near.join(', ')}` : '',
        features.length > 0 ? `Known rooms/features: ${features.join(', ')}` : '',
    ].filter(Boolean).join('\n');
    let block = build();
    while (block.length > BLOCK_CHAR_CAP && (features.pop() ?? near.pop())) block = build();
    return block.slice(0, BLOCK_CHAR_CAP);
}

/** Travel times the Director holds the story to: the nearest places that take at least a day. */
export function buildTravelFacts(context: GameContext): string[] {
    const ledger: LocationEntry[] = context.locationLedger ?? [];
    const { travel, worldDay } = context;
    if (travel) return [`The player character is on the road to ${placeName(ledger, travel.toId)}, day ${travel.day} of ${travel.totalDays}, and has not arrived.`];
    const here = ledger.find(l => l.id === context.currentPlaceId);
    if (!here || worldDay === undefined) return [];
    const order = (band: string) => DISTANCE_BANDS.findIndex(b => b.id === band);
    return here.connections
        .filter(c => dayRange(c.band).min > 0 && ledger.some(l => l.id === c.toId))
        .sort((a, b) => order(a.band) - order(b.band))
        .slice(0, MAX_TRAVEL_FACTS)
        .map(c => `${here.name} → ${placeName(ledger, c.toId)} takes ${formatDays(c.band)} on foot. Today is day ${worldDay}; on foot, arrival is impossible before day ${worldDay + dayRange(c.band).min}.`);
}
