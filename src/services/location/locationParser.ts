/**
 * The periodic location scan (port of mainApp's locationParser.ts): a model reads the
 * recent chat and reports rooms, links between known places, and new places. New places
 * are only suggested. Model output is never trusted: applyLocationOps checks all of it.
 */

import type { ChatMessage, LocationEntry, LocationSuggestion } from '../../types';
import type { ModelCall } from '../llm/modelCall';
import { renderPrompt } from '../prompts/promptRegistry';

export type LocationScanResult = {
    ledger: LocationEntry[];            // updated ledger (features/connections merged into existing entries)
    currentPlaceId: string | null;      // resolved id, or unchanged input value when 'unclear'
    currentFeature: string | null;
    suggestions: LocationSuggestion[];  // NEW places — never auto-added
};

// ── Model output shape (parsed, then validated by applyLocationOps) ────────
type RawCurrent = { place: string; feature: string | null };
type RawNewPlace = { name: string; broadLocation?: string; connectedTo?: string; context?: string };
type RawUpdate = { place: string; addFeatures?: string[]; addConnections?: string[] };
type RawScan = {
    current: RawCurrent;
    newPlaces?: RawNewPlace[];
    updates?: RawUpdate[];
};

const MAX_SUGGESTIONS = 2;
export const MAX_FEATURES = 20;
export const MAX_CONNECTIONS = 8;

/** Build the "KNOWN PLACES" block for the estimator prompt. */
function buildKnownPlaces(ledger: LocationEntry[]): string {
    if (ledger.length === 0) return '(none yet)';
    return ledger.map(e => {
        const connected = e.connections
            .map(c => {
                const tgt = ledger.find(x => x.id === c.toId);
                return tgt?.name ?? '';
            })
            .filter(Boolean);
        return `{"id":"${e.id}","name":"${e.name}","aliases":"${e.aliases}","features":[${e.features.map(f => `"${f}"`).join(',')}],"connectedTo":[${connected.map(n => `"${n}"`).join(',')}]}`;
    }).join('\n');
}

/** Resolve a place-name string (case-insensitive, loose) to a ledger entry id. */
export function resolvePlace(name: string, ledger: LocationEntry[]): LocationEntry | undefined {
    const target = name.trim().toLowerCase();
    if (!target || target === 'unclear' || target === 'new') return undefined;
    // Exact name match first
    let hit = ledger.find(e => e.name.toLowerCase() === target);
    if (hit) return hit;
    // Alias exact match
    hit = ledger.find(e =>
        e.aliases.split(',').map(a => a.trim().toLowerCase()).filter(Boolean).includes(target)
    );
    if (hit) return hit;
    // Loose: name startswith / endswith target (single-token target only, to avoid false hits)
    if (target.split(/\s+/).length === 1) {
        hit = ledger.find(e => {
            const n = e.name.toLowerCase();
            return n.startsWith(target + ' ') || n.endsWith(' ' + target);
        });
        if (hit) return hit;
    }
    return undefined;
}

export async function scanLocation(
    messages: ChatMessage[],
    ledger: LocationEntry[],
    currentPlaceId: string | null,
    currentFeature: string | null,
    modelCall: ModelCall,
): Promise<LocationScanResult> {
    const recentMessages = messages.slice(-6);
    if (recentMessages.length === 0) {
        return { ledger, currentPlaceId, currentFeature, suggestions: [] };
    }

    const turns = recentMessages
        .map((m) => `[${m.role.toUpperCase()}]: ${m.content}`)
        .join('\n\n');

    const currentName = (currentPlaceId ? ledger.find(e => e.id === currentPlaceId)?.name : undefined) ?? 'unknown';

    const prompt = renderPrompt('world.location-tracker', {
        knownPlaces: buildKnownPlaces(ledger),
        currentLocation: currentName,
        chat: turns,
    });

    try {
        const result = (await modelCall({ prompt, priority: 'low', trackingLabel: 'location-scan', timeoutMs: 180_000 })).content;
        let text = result;
        const md = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
        if (md) text = md[1];
        // Extract the outermost JSON object
        const objMatch = text.match(/\{[\s\S]*\}/);
        if (!objMatch) {
            return { ledger, currentPlaceId, currentFeature, suggestions: [] };
        }
        let parsed: RawScan;
        try {
            parsed = JSON.parse(objMatch[0]);
        } catch {
            return { ledger, currentPlaceId, currentFeature, suggestions: [] };
        }
        if (!parsed || typeof parsed !== 'object') {
            return { ledger, currentPlaceId, currentFeature, suggestions: [] };
        }
        return applyLocationOps(parsed, ledger, currentPlaceId, currentFeature);
    } catch (e) {
        console.error('[LocationParser]', e);
        return { ledger, currentPlaceId, currentFeature, suggestions: [] };
    }
}

/**
 * Pure application of a parsed model response to the ledger + pointer.
 *
 * - returns current state unchanged on any invalid input shape
 * - resolves the model's `current.place` against ledger name+aliases (case-insensitive)
 * - no match and not declared NEW → treat as `unclear` → keep last pointer
 * - new places go to `suggestions` ONLY (capped at 2); never into the ledger
 * - addFeatures/addConnections only target existing entries; dedupe case-insensitively
 * - connections stored one-directionally; when adding A→B also add B→A if absent
 */
export function applyLocationOps(
    raw: RawScan,
    ledger: LocationEntry[],
    currentPlaceId: string | null,
    currentFeature: string | null = null,
): LocationScanResult {
    if (!raw || typeof raw !== 'object') {
        return { ledger, currentPlaceId, currentFeature, suggestions: [] };
    }
    const next = ledger.map(e => ({ ...e, features: [...e.features], connections: e.connections.map(c => ({ ...c })) }));

    // ── Resolve current place ──────────────────────────────────────────
    let newCurrentId = currentPlaceId;
    let newCurrentFeature: string | null = currentFeature;
    const cur = raw.current;
    if (cur && typeof cur === 'object' && typeof cur.place === 'string') {
        const placeStr = cur.place.trim();
        const lower = placeStr.toLowerCase();
        if (lower === 'unclear' || placeStr === '') {
            // Keep the last known place.
        } else if (lower === 'new') {
            // The model declared a NEW place but it's in newPlaces; don't move pointer.
            // Keep last known.
        } else {
            const resolvedEntry = resolvePlace(placeStr, next);
            if (resolvedEntry) {
                newCurrentId = resolvedEntry.id;
                newCurrentFeature = (typeof cur.feature === 'string' && cur.feature.trim())
                    ? cur.feature.trim()
                    : null;
            }
            // No match and not "unclear"/"new" → treat as unclear (per hard rules)
        }
    }

    // ── Apply updates (addFeatures / addConnections to existing entries) ──
    const updates = Array.isArray(raw.updates) ? raw.updates : [];
    for (const upd of updates) {
        if (!upd || typeof upd !== 'object' || typeof upd.place !== 'string') continue;
        const target = resolvePlace(upd.place, next);
        if (!target) continue; // may only target existing entries
        // Features
        if (Array.isArray(upd.addFeatures)) {
            for (const f of upd.addFeatures) {
                if (typeof f !== 'string') continue;
                const trimmed = f.trim();
                if (!trimmed) continue;
                if (target.features.length >= MAX_FEATURES) break;
                const lower = trimmed.toLowerCase();
                if (target.features.some(x => x.toLowerCase() === lower)) continue;
                target.features.push(trimmed);
            }
        }
        // Connections
        if (Array.isArray(upd.addConnections)) {
            for (const connName of upd.addConnections) {
                if (typeof connName !== 'string') continue;
                const other = resolvePlace(connName, next);
                if (!other || other.id === target.id) continue;
                if (target.connections.length >= MAX_CONNECTIONS) break;
                // Forward A→B
                if (!target.connections.some(c => c.toId === other.id)) {
                    target.connections.push({ toId: other.id, band: 'adjacent' });
                }
                // Reverse B→A (bidirectional default) — only if B has room
                if (other.connections.length < MAX_CONNECTIONS) {
                    if (!other.connections.some(c => c.toId === target.id)) {
                        other.connections.push({ toId: target.id, band: 'adjacent' });
                    }
                }
            }
        }
    }

    // ── Collect suggestions (new places — never auto-added) ───────────
    const rawNewPlaces = Array.isArray(raw.newPlaces) ? raw.newPlaces : [];
    const suggestions: LocationSuggestion[] = [];
    const seenLower = new Set<string>();
    for (const np of rawNewPlaces) {
        if (!np || typeof np !== 'object' || typeof np.name !== 'string') continue;
        const name = np.name.trim();
        if (!name) continue;
        const lower = name.toLowerCase();
        if (seenLower.has(lower)) continue;
        // Skip if already in ledger (name or alias)
        if (resolvePlace(name, next)) continue;
        if (suggestions.length >= MAX_SUGGESTIONS) break;
        seenLower.add(lower);
        suggestions.push({
            name,
            connectedTo: (typeof np.connectedTo === 'string' && np.connectedTo.trim()) ? np.connectedTo.trim() : undefined,
            context: (typeof np.context === 'string' && np.context.trim()) ? np.context.trim() : undefined,
            firstSeen: Date.now(),
        });
    }

    return {
        ledger: next,
        currentPlaceId: newCurrentId,
        currentFeature: newCurrentFeature,
        suggestions,
    };
}

/** Rebase additive scanner changes onto live state without overwriting edits made in flight. */
export function mergeLocationScanLedger(
    baseline: LocationEntry[],
    scanned: LocationEntry[],
    live: LocationEntry[],
): LocationEntry[] {
    const baselineById = new Map(baseline.map(entry => [entry.id, entry]));
    const scannedById = new Map(scanned.map(entry => [entry.id, entry]));
    let changed = false;

    const merged = live.map(entry => {
        const before = baselineById.get(entry.id);
        const after = scannedById.get(entry.id);
        if (!before || !after) return entry;

        const beforeFeatures = new Set(before.features.map(feature => feature.toLowerCase()));
        const features = [...entry.features];
        const liveFeatures = new Set(features.map(feature => feature.toLowerCase()));
        for (const feature of after.features) {
            const key = feature.toLowerCase();
            if (beforeFeatures.has(key) || liveFeatures.has(key) || features.length >= MAX_FEATURES) continue;
            features.push(feature);
            liveFeatures.add(key);
        }

        const beforeConnections = new Set(before.connections.map(connection => connection.toId));
        const connections = entry.connections.map(connection => ({ ...connection }));
        const liveConnections = new Set(connections.map(connection => connection.toId));
        for (const connection of after.connections) {
            if (beforeConnections.has(connection.toId) || liveConnections.has(connection.toId) || connections.length >= MAX_CONNECTIONS) continue;
            connections.push({ ...connection });
            liveConnections.add(connection.toId);
        }

        if (features.length === entry.features.length && connections.length === entry.connections.length) return entry;
        changed = true;
        return { ...entry, features, connections };
    });

    return changed ? merged : live;
}
