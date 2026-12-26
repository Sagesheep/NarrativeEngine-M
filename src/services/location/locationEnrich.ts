/** Fills in an empty place from the recent chat. It only fills gaps: nothing the player wrote is replaced. */
import type { ChatMessage, LocationEntry } from '../../types';
import { extractJsonRobust } from '../infrastructure/jsonExtract';
import type { ModelCall } from '../llm/modelCall';
import { renderPrompt } from '../prompts/promptRegistry';
import { DISTANCE_BANDS, formatDays, isBand } from './distance';
import { MAX_CONNECTIONS, MAX_FEATURES, resolvePlace } from './locationParser';

type RawEnrich = { description?: unknown; broadLocation?: unknown; aliases?: unknown; features?: unknown; connections?: unknown };

const text = (v: unknown, cap: number) => (typeof v === 'string' ? v.trim().slice(0, cap) : '');

/** The safe part of a model's answer, as changes to `entry`. */
export function sanitizeEnrichPatch(raw: RawEnrich, entry: LocationEntry, ledger: LocationEntry[]): Partial<LocationEntry> {
    const patch: Partial<LocationEntry> = {};
    const description = text(raw.description, 400);
    if (description && !entry.description) patch.description = description;
    const broadLocation = text(raw.broadLocation, 60);
    if (broadLocation && !entry.broadLocation) patch.broadLocation = broadLocation;
    const aliases = text(Array.isArray(raw.aliases) ? raw.aliases.filter(a => typeof a === 'string').join(', ') : raw.aliases, 120);
    if (aliases && !entry.aliases && aliases.toLowerCase() !== entry.name.toLowerCase()) patch.aliases = aliases;

    const features = [...entry.features];
    for (const f of Array.isArray(raw.features) ? raw.features : []) {
        const feature = text(f, 60);
        const taken = [entry.name, ...features].some(x => x.toLowerCase() === feature.toLowerCase());
        if (feature && !taken && features.length < MAX_FEATURES) features.push(feature);
    }
    if (features.length > entry.features.length) patch.features = features;

    const connections = [...entry.connections];
    for (const c of Array.isArray(raw.connections) ? raw.connections : []) {
        const name = typeof c === 'string' ? c : c?.place;
        if (typeof name !== 'string') continue;
        const other = ledger.find(p => p.id === name) ?? resolvePlace(name, ledger);
        if (!other || other.id === entry.id || connections.some(x => x.toId === other.id) || connections.length >= MAX_CONNECTIONS) continue;
        connections.push({ toId: other.id, band: isBand(c?.band) ? c.band : 'adjacent' });
    }
    if (connections.length > entry.connections.length) patch.connections = connections;
    return patch;
}

export async function enrichLocation(entry: LocationEntry, ledger: LocationEntry[], messages: ChatMessage[], modelCall: ModelCall): Promise<RawEnrich | null> {
    const { content } = await modelCall({
        prompt: renderPrompt('world.location-enrich', {
            placeName: entry.name,
            existingDetails: JSON.stringify({ description: entry.description, broadLocation: entry.broadLocation, features: entry.features }),
            knownPlaces: ledger.filter(l => l.id !== entry.id).map(l => JSON.stringify({ id: l.id, name: l.name })).join('\n') || '(none)',
            chat: messages.slice(-10).map(m => `[${m.role.toUpperCase()}]: ${m.content}`).join('\n\n'),
            distanceBands: DISTANCE_BANDS.map(b => `${b.id} = ${formatDays(b.id)}`).join('; '),
        }),
        priority: 'low',
        trackingLabel: 'location-enrich',
        timeoutMs: 180_000,
    });
    const { value, parseOk } = extractJsonRobust<RawEnrich | null>(content, null);
    return parseOk && value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}
