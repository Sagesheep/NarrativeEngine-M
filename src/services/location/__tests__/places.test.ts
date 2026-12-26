import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, GameContext, LocationEntry } from '../../../types';
import type { TurnState } from '../../turn/turnTypes';
import { setStoreAccess } from '../../ports/store';
import { pickTurnContext } from '../../storage/turnSnapshotStorage';
import { buildPayload } from '../../payload/payloadBuilder';
import { DISTANCE_BANDS, formatDays, journeyDays } from '../distance';
import { sanitizeEnrichPatch } from '../locationEnrich';
import { anchorSceneLocation } from '../locationHeader';
import { buildLocationBlock, buildTravelFacts } from '../placeBlocks';
import { continueTravel, depart, stopTravel } from '../travel';

const llmCall = vi.hoisted(() => vi.fn());
vi.mock('../../../utils/llmCall', async importOriginal => ({ ...await importOriginal<object>(), llmCall }));
import { fillPlace, scanPlaces, trackSceneLocation } from '../../turn/postTurn/locationStage';

const place = (id: string, name: string, over: Partial<LocationEntry> = {}): LocationEntry => ({ id, name, aliases: '', broadLocation: '', features: [], connections: [], description: '', source: 'manual', ...over });
const inn = place('inn', 'Red Inn', { broadLocation: 'Vale', features: ['Cellar'], connections: [{ toId: 'keep', band: 'regional' }] });
const keep = place('keep', 'Old Keep', { connections: [{ toId: 'inn', band: 'regional' }] });
const ctx = (over: Partial<GameContext> = {}) => ({ locationLedger: [inn, keep], currentPlaceId: 'inn', ...over }) as GameContext;
const header = (v: string) => `📍 [Location] ${v} | 👥 [Present] none`;

let store: { context: GameContext; activeCampaignId: string; messages: ChatMessage[]; updateContext: (p: Partial<GameContext>) => void };
const turn = (context: GameContext, aiTier = 'pro') => ({ context, settings: { aiTier }, getFreshProvider: () => ({ endpoint: 'https://x', modelName: 'm' }) }) as unknown as TurnState;
const open = (context: GameContext) => {
    store = { context, activeCampaignId: 'c', messages: [{ id: 'm', role: 'user', content: 'hi', timestamp: 1 }], updateContext: p => { store.context = { ...store.context, ...p }; } };
    setStoreAccess({ getState: () => store as never, setState: () => {} });
};
const provider = { endpoint: 'https://x', modelName: 'm' } as never;

beforeEach(() => { llmCall.mockReset(); llmCall.mockResolvedValue('{}'); });

describe('distances', () => {
    it('reads as days, and faster travel is never slower', () => {
        expect(DISTANCE_BANDS.map(b => formatDays(b.id))).toEqual(['same area', '1 day', '1–2 days', '3–5 days', '6–10 days', '11–20 days', '21–40 days', '41+ days']);
        for (const b of DISTANCE_BANDS) {
            expect(journeyDays(b.id, 'flying')).toBeLessThanOrEqual(journeyDays(b.id, 'foot'));
            expect(Number.isFinite(journeyDays(b.id, 'foot'))).toBe(true);
        }
        expect(journeyDays('adjacent', 'foot')).toBe(0);
    });
});

describe('travel', () => {
    it('takes one press per day and arrives after the full journey', () => {
        let now = ctx({ worldDay: 4 });
        const total = journeyDays('regional', 'foot');
        let step = depart(now, 'keep', 'regional', 'foot')!;
        now = { ...now, ...step.patch };
        let presses = 1;
        while (now.travel) {
            expect(now.currentPlaceId).toBe('inn');
            step = continueTravel(now, now.travel);
            now = { ...now, ...step.patch };
            presses++;
        }
        expect(presses).toBe(total);
        expect(now).toMatchObject({ currentPlaceId: 'keep', worldDay: 4 + total });
        expect(step.message.content).toContain('arrived at Old Keep');
    });

    it('goes at once to somewhere in the same area, without a day passing', () => {
        const step = depart(ctx({ locationLedger: [place('a', 'A'), place('b', 'B')], currentPlaceId: 'a' }), 'b', 'adjacent', 'foot')!;
        expect(step.patch).toMatchObject({ currentPlaceId: 'b', travel: null });
        expect(step.patch.worldDay).toBeUndefined();
        expect(step.patch.locationLedger![0].connections).toEqual([{ toId: 'b', band: 'adjacent' }]);
        expect(step.patch.locationLedger![1].connections).toEqual([{ toId: 'a', band: 'adjacent' }]);
    });

    it('refuses a journey with no start, to nowhere, or while already travelling', () => {
        expect(depart(ctx({ currentPlaceId: null }), 'keep', 'regional', 'foot')).toBeNull();
        expect(depart(ctx(), 'gone', 'regional', 'foot')).toBeNull();
        expect(depart(ctx({ travel: { fromId: 'inn', toId: 'keep', mode: 'foot', day: 1, totalDays: 4 } }), 'keep', 'regional', 'foot')).toBeNull();
    });

    it('stopping leaves the character where they set out', () => {
        const travel = { fromId: 'inn', toId: 'keep', mode: 'foot', day: 1, totalDays: 4 } as const;
        expect({ ...ctx({ travel }), ...stopTravel(ctx({ travel }), travel).patch }).toMatchObject({ travel: null, currentPlaceId: 'inn' });
    });
});

describe('what the GM and Director are told', () => {
    it('says nothing when no place is known, so other campaigns are unchanged', () => {
        expect(buildLocationBlock({} as GameContext)).toBe('');
        expect(buildLocationBlock(ctx({ currentPlaceId: 'gone' }))).toBe('');
        expect(buildTravelFacts({} as GameContext)).toEqual([]);
    });

    it('describes the place, what is near, and the day', () => {
        expect(buildLocationBlock(ctx({ worldDay: 3, currentFeature: 'Cellar' }))).toBe('[LOCATION]\nDay: 3\nAt: Red Inn (Vale) — Cellar\nNearby: Old Keep (3–5 days on foot)\nKnown rooms/features: Cellar');
        expect(buildTravelFacts(ctx({ worldDay: 3 }))).toEqual(['Red Inn → Old Keep takes 3–5 days on foot. Today is day 3; on foot, arrival is impossible before day 6.']);
    });

    it('drops features before it cuts the place itself', () => {
        const big = place('big', 'Citadel', { description: 'd'.repeat(700), features: Array.from({ length: 20 }, (_, i) => `Room number ${i}`) });
        const block = buildLocationBlock(ctx({ locationLedger: [big], currentPlaceId: 'big' }));
        expect(block.length).toBeLessThanOrEqual(900);
        expect(block).toContain('d'.repeat(700));
    });

    it('holds the story on the road, in the final message only', () => {
        const context = ctx({ travel: { fromId: 'inn', toId: 'keep', mode: 'horseback', day: 1, totalDays: 2 } });
        const messages = buildPayload({ settings: { contextLimit: 32000 } as never, context, history: [], userMessage: 'I ride on.' }).messages;
        const text = String(messages.at(-1)!.content);
        expect(text).toContain('On the road: Red Inn → Old Keep on horseback, day 1 of 2.');
        expect(text).toContain('Do not skip ahead or arrive at Old Keep');
        expect(messages.slice(0, -1).some(m => String(m.content).includes('[LOCATION]'))).toBe(false);
    });
});

describe('following the scene header', () => {
    it('moves the pointer and keeps a new room', () => {
        open(ctx());
        trackSceneLocation(turn(store.context), 'c', header('Old Keep — Gatehouse'));
        expect(store.context).toMatchObject({ currentPlaceId: 'keep', currentFeature: 'Gatehouse' });
        expect(store.context.locationLedger![1].features).toEqual(['Gatehouse']);
        expect(llmCall).not.toHaveBeenCalled();
    });

    it('adds a new place once, and clears its suggestion', () => {
        open(ctx({ locationSuggestions: [{ name: 'Ash Town', firstSeen: 1 }] }));
        trackSceneLocation(turn(store.context), 'c', header('Ash Town'));
        trackSceneLocation(turn(store.context), 'c', header('Ash Town'));
        expect(store.context.locationLedger!.map(l => l.name)).toEqual(['Red Inn', 'Old Keep', 'Ash Town']);
        expect(store.context.locationSuggestions).toEqual([]);
    });

    it('makes no places from prose, rooms or unknowns', () => {
        for (const text of ['I plan to go home.', header('Kitchen'), header('Unknown')]) expect(anchorSceneLocation(text, [], null).created).toBeUndefined();
    });

    it('lets a move the player made meanwhile win, and ignores another campaign', () => {
        open(ctx());
        const written = turn(store.context);
        store.updateContext({ currentPlaceId: 'keep' });
        trackSceneLocation(written, 'c', header('Red Inn'));
        expect(store.context.currentPlaceId).toBe('keep');
        trackSceneLocation(turn(store.context), 'other', header('Red Inn'));
        expect(store.context.currentPlaceId).toBe('keep');
    });

    it('stays on the road for a camp, and ends the journey at a known place', () => {
        const travel = { fromId: 'inn', toId: 'keep', mode: 'foot', day: 1, totalDays: 4 } as const;
        open(ctx({ travel }));
        for (const where of ['Forest camp', 'Road to Old Keep', 'Red Inn']) trackSceneLocation(turn(store.context), 'c', header(where));
        expect(store.context.travel).toEqual(travel);
        expect(store.context.locationLedger).toHaveLength(2);
        trackSceneLocation(turn(store.context), 'c', header('Old Keep'));
        expect(store.context).toMatchObject({ travel: null, currentPlaceId: 'keep' });
    });
});

describe('model help', () => {
    it('fills only what is empty, and links both ways', async () => {
        open(ctx({ locationLedger: [inn, keep, place('ash', 'Ash Town', { description: 'Mine.' })] }));
        llmCall.mockResolvedValue(JSON.stringify({ description: 'Theirs.', broadLocation: 'Vale', aliases: '', features: ['Well', 'well', 7], connections: [{ place: 'inn', band: 'local' }, { place: 'nowhere' }] }));
        expect(await fillPlace('c', 'ash', provider)).toBe(true);
        expect(store.context.locationLedger![2]).toMatchObject({ description: 'Mine.', broadLocation: 'Vale', features: ['Well'], connections: [{ toId: 'inn', band: 'local' }] });
        expect(store.context.locationLedger![0].connections).toContainEqual({ toId: 'ash', band: 'local' });
    });

    it('survives a malformed answer', () => {
        expect(sanitizeEnrichPatch({ description: 3, features: 'x', connections: [null, 4, {}] } as never, inn, [inn, keep])).toEqual({});
    });

    it('scans add rooms and suggestions but never move a known position', async () => {
        open(ctx());
        llmCall.mockResolvedValue(JSON.stringify({ current: { place: 'Old Keep' }, updates: [{ place: 'Red Inn', addFeatures: ['Attic'] }], newPlaces: [{ name: 'Ash Town' }] }));
        await scanPlaces('c', store.messages, provider);
        await scanPlaces('c', store.messages, provider);
        expect(store.context.currentPlaceId).toBe('inn');
        expect(store.context.locationLedger![0].features).toEqual(['Cellar', 'Attic']);
        expect(store.context.locationSuggestions).toHaveLength(1);
    });
});

it('a rewind clears a journey that had not begun', () => {
    const before = pickTurnContext({} as GameContext);
    const travel = { fromId: 'inn', toId: 'keep', mode: 'foot', day: 1, totalDays: 4 } as const;
    expect({ ...ctx({ travel, worldDay: 2 }), ...before }).toMatchObject({ travel: undefined, currentPlaceId: undefined, worldDay: undefined });
});
