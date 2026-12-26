/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { LocationEntry } from '../../../types';
import {
    applyLocationOps,
    resolvePlace,
    mergeLocationScanLedger,
} from '../locationParser';

// ── Helpers ──────────────────────────────────────────────────────────────

function makeEntry(overrides: Partial<LocationEntry> = {}): LocationEntry {
    return {
        id: `loc_${Math.random().toString(36).slice(2, 7)}`,
        name: 'Academy',
        aliases: 'the academy, NA',
        broadLocation: 'Konoha',
        features: ['Class A', 'training yard'],
        connections: [],
        description: 'A ninja training school.',
        source: 'llm',
        ...overrides,
    };
}

const baseRaw = (overrides: any = {}) => ({
    current: { place: 'unclear', feature: null },
    newPlaces: [],
    updates: [],
    ...overrides,
});

// ── applyLocationOps ───────────────────────────────────────────────────

describe('applyLocationOps', () => {
    beforeEach(() => vi.clearAllMocks());

    it('alias resolution: case-insensitive + loose match moves pointer', () => {
        const academy = makeEntry({ id: 'loc_a', name: 'Ninja Academy', aliases: 'the academy, NA' });
        const ledger = [academy];
        const out = applyLocationOps(baseRaw({ current: { place: 'THE ACADEMY', feature: null } }), ledger, null);
        expect(out.currentPlaceId).toBe('loc_a');
    });

    it('single-token loose match: "academy" matches "Ninja Academy"', () => {
        const academy = makeEntry({ id: 'loc_a', name: 'Ninja Academy', aliases: '' });
        const out = applyLocationOps(baseRaw({ current: { place: 'academy', feature: 'Class B' } }), [academy], null);
        expect(out.currentPlaceId).toBe('loc_a');
        expect(out.currentFeature).toBe('Class B');
    });

    it('"unclear" leaves the pointer and ledger untouched (no lastSeenScene touch)', () => {
        const academy = makeEntry({ id: 'loc_a' });
        const out = applyLocationOps(baseRaw({ current: { place: 'unclear', feature: null } }), [academy], 'loc_a');
        expect(out.currentPlaceId).toBe('loc_a'); // unchanged
    });

    it('"unclear" preserves the current feature as well as the place pointer', () => {
        const academy = makeEntry({ id: 'loc_a' });
        const out = applyLocationOps(baseRaw(), [academy], 'loc_a', 'Class A');
        expect(out.currentPlaceId).toBe('loc_a');
        expect(out.currentFeature).toBe('Class A');
    });
    it('parse-garbage (non-object) → unchanged', () => {
        const academy = makeEntry({ id: 'loc_a' });
        const out = applyLocationOps(null as any, [academy], 'loc_a');
        expect(out.currentPlaceId).toBe('loc_a');
        expect(out.ledger).toEqual([academy]);
    });

    it('a non-matching place string (not "unclear"/"new") falls back to unclear → keep last pointer', () => {
        const academy = makeEntry({ id: 'loc_a' });
        const out = applyLocationOps(baseRaw({ current: { place: 'Mars Base', feature: null } }), [academy], 'loc_a');
        expect(out.currentPlaceId).toBe('loc_a'); // unchanged
    });

    it('new place lands in suggestions, NOT the ledger', () => {
        const academy = makeEntry({ id: 'loc_a' });
        const out = applyLocationOps(baseRaw({
            current: { place: 'unclear', feature: null },
            newPlaces: [{ name: 'Hidden Cave', connectedTo: 'Academy', context: 'a dark cave' }],
        }), [academy], null);
        expect(out.suggestions).toHaveLength(1);
        expect(out.suggestions[0].name).toBe('Hidden Cave');
        expect(out.ledger).toHaveLength(1); // unchanged — never auto-added
    });

    it('suggestion cap of 2 — drops extras', () => {
        const out = applyLocationOps(baseRaw({
            current: { place: 'unclear', feature: null },
            newPlaces: [
                { name: 'Place1' }, { name: 'Place2' }, { name: 'Place3' }, { name: 'Place4' },
            ],
        }), [], null);
        expect(out.suggestions).toHaveLength(2);
    });

    it('suggestions skip names already in the ledger (name OR alias)', () => {
        const academy = makeEntry({ id: 'loc_a', name: 'Academy', aliases: 'the academy' });
        const out = applyLocationOps(baseRaw({
            current: { place: 'unclear', feature: null },
            newPlaces: [{ name: 'Academy' }, { name: 'the academy' }, { name: 'New Place' }],
        }), [academy], null);
        expect(out.suggestions).toHaveLength(1);
        expect(out.suggestions[0].name).toBe('New Place');
    });

    it('feature dedupe is case-insensitive + capped at 20', () => {
        const academy = makeEntry({ id: 'loc_a', features: ['Class A'] });
        const lots = Array.from({ length: 25 }, (_, i) => `Feature ${i + 1}`);
        const out = applyLocationOps(baseRaw({
            current: { place: 'Academy', feature: null },
            updates: [{ place: 'Academy', addFeatures: ['CLASS A', ...lots] }], // CLASS A is a dup
        }), [academy], null);
        const entry = out.ledger.find(l => l.id === 'loc_a')!;
        // Original (1) + 25 new - 1 dup = 25, then capped at 20
        expect(entry.features.length).toBe(20);
        expect(entry.features.some(f => f === 'CLASS A')).toBe(false); // dup not added
    });

    it('connection dedupe + bidirectional mirroring (A→B also adds B→A)', () => {
        const a = makeEntry({ id: 'loc_a', name: 'Academy', connections: [] });
        const b = makeEntry({ id: 'loc_b', name: 'Barracks', connections: [] });
        const out = applyLocationOps(baseRaw({
            current: { place: 'Academy', feature: null },
            updates: [{ place: 'Academy', addConnections: ['Barracks'] }],
        }), [a, b], null);
        const aOut = out.ledger.find(l => l.id === 'loc_a')!;
        const bOut = out.ledger.find(l => l.id === 'loc_b')!;
        expect(aOut.connections.some(c => c.toId === 'loc_b')).toBe(true);
        expect(bOut.connections.some(c => c.toId === 'loc_a')).toBe(true);
    });

    it('connection cap of 8 per entry', () => {
        const a = makeEntry({ id: 'loc_a', name: 'Academy', connections: [] });
        const others = Array.from({ length: 10 }, (_, i) =>
            makeEntry({ id: `loc_o${i}`, name: `Other${i}`, connections: [] })
        );
        const out = applyLocationOps(baseRaw({
            current: { place: 'Academy', feature: null },
            updates: [{ place: 'Academy', addConnections: others.map(o => o.name) }],
        }), [a, ...others], null);
        const aOut = out.ledger.find(l => l.id === 'loc_a')!;
        expect(aOut.connections.length).toBe(8);
    });

    it('connection updates can only target existing entries — unknown name is ignored', () => {
        const a = makeEntry({ id: 'loc_a', name: 'Academy', connections: [] });
        const out = applyLocationOps(baseRaw({
            current: { place: 'Academy', feature: null },
            updates: [{ place: 'Academy', addConnections: ['Nonexistent Place'] }],
        }), [a], null);
        const aOut = out.ledger.find(l => l.id === 'loc_a')!;
        expect(aOut.connections).toHaveLength(0);
    });

    it('"new" as current.place keeps the last known pointer (does not move to a suggestion)', () => {
        const a = makeEntry({ id: 'loc_a', name: 'Academy' });
        const out = applyLocationOps(baseRaw({
            current: { place: 'new', feature: null },
            newPlaces: [{ name: 'Fresh Place' }],
        }), [a], 'loc_a');
        expect(out.currentPlaceId).toBe('loc_a'); // unchanged
        expect(out.suggestions).toHaveLength(1);
    });

    it('empty current.place string is treated as unclear (keeps last pointer)', () => {
        const a = makeEntry({ id: 'loc_a', name: 'Academy' });
        const out = applyLocationOps(baseRaw({ current: { place: '', feature: null } }), [a], 'loc_a');
        expect(out.currentPlaceId).toBe('loc_a');
    });

    it('does not mutate the input ledger (pure function)', () => {
        const a = makeEntry({ id: 'loc_a', name: 'Academy', features: ['Class A'], connections: [] });
        const snapshot = JSON.stringify(a);
        applyLocationOps(baseRaw({
            current: { place: 'Academy', feature: null },
            updates: [{ place: 'Academy', addFeatures: ['Class B'], addConnections: [] }],
        }), [a], null);
        expect(JSON.stringify(a)).toBe(snapshot);
    });
});

describe('mergeLocationScanLedger', () => {
    it('keeps a manual edit made while a scan is in flight', () => {
        const baseline = [makeEntry({ id: 'loc_a', name: 'Academy', description: 'Old', features: [] })];
        const scanned = [{ ...baseline[0], features: ['Library'] }];
        const live = [{ ...baseline[0], description: 'Player edit' }];
        const merged = mergeLocationScanLedger(baseline, scanned, live);
        expect(merged[0].description).toBe('Player edit');
        expect(merged[0].features).toEqual(['Library']);
    });

    it('does not resurrect a place deleted while a scan is in flight', () => {
        const baseline = [makeEntry({ id: 'loc_a' })];
        const scanned = [{ ...baseline[0], features: [...baseline[0].features, 'Library'] }];
        expect(mergeLocationScanLedger(baseline, scanned, [])).toEqual([]);
    });

    it('returns the live array unchanged when the scan produced no ledger delta', () => {
        const baseline = [makeEntry({ id: 'loc_a', description: 'Old' })];
        const live = [{ ...baseline[0], description: 'Player edit' }];
        expect(mergeLocationScanLedger(baseline, baseline, live)).toBe(live);
    });
});
// ── resolvePlace (exported helper) ─────────────────────────────────────

describe('resolvePlace', () => {
    it('returns undefined for "unclear" / "new" / empty', () => {
        const ledger = [makeEntry({ name: 'Academy' })];
        expect(resolvePlace('unclear', ledger)).toBeUndefined();
        expect(resolvePlace('new', ledger)).toBeUndefined();
        expect(resolvePlace('', ledger)).toBeUndefined();
    });

    it('exact name match (case-insensitive)', () => {
        const a = makeEntry({ id: 'loc_a', name: 'Academy' });
        expect(resolvePlace('ACADEMY', [a])?.id).toBe('loc_a');
    });

    it('exact alias match', () => {
        const a = makeEntry({ id: 'loc_a', name: 'Ninja Academy', aliases: 'the academy, NA' });
        expect(resolvePlace('NA', [a])?.id).toBe('loc_a');
    });

    it('returns undefined when no match', () => {
        const a = makeEntry({ id: 'loc_a', name: 'Academy' });
        expect(resolvePlace('Mars', [a])).toBeUndefined();
    });
});

// ── connectionBand (exported helper) ───────────────────────────────────
