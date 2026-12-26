import type { GameContext, LocationEntry, LocationSuggestion } from '../../../types';
import { backgroundQueue } from '../../infrastructure';
import { modelCallFor } from '../../llm/modelCall';
import { enrichLocation, sanitizeEnrichPatch } from '../../location/locationEnrich';
import { anchorSceneLocation } from '../../location/locationHeader';
import { mergeLocationScanLedger, resolvePlace, scanLocation } from '../../location/locationParser';
import { storeAccess } from '../../ports/store';
import { tierAllows } from '../aiTier';
import type { TurnState } from '../turnTypes';

const MAX_SUGGESTIONS = 20;

const position = (c: GameContext) => JSON.stringify([c.currentPlaceId ?? null, c.worldDay ?? null, c.travel ? [c.travel.toId, c.travel.day] : null]);

/** Changes the places as they are now, if that campaign is still open. */
function change(campaignId: string, edit: (context: GameContext) => Partial<GameContext> | null): void {
    const store = storeAccess().getState();
    if (store.activeCampaignId !== campaignId) return;
    const patch = edit(store.context);
    if (patch) store.updateContext(patch);
}

/** Moves the player character to where the committed reply's 📍 header says the scene is. */
export function trackSceneLocation(state: TurnState, campaignId: string, reply: string): void {
    let created: LocationEntry | undefined;
    change(campaignId, now => {
        // Replies commit late. If the player moved since this one was written, their move wins.
        if (position(state.context) !== position(now)) return null;
        const ledger = now.locationLedger ?? [];
        const { outcome, created: fresh } = anchorSceneLocation(reply, ledger, now.travel ? null : now.currentPlaceId ?? null);
        if (outcome.kind === 'none' || outcome.kind === 'unknown') return null;
        if (now.travel) {
            // A camp or a stretch of road is not a place. Reaching a known one ends the journey.
            if (outcome.kind !== 'resolved' || fresh || outcome.placeId === now.travel.fromId) return null;
            return { travel: null, currentPlaceId: outcome.placeId, currentFeature: outcome.feature };
        }
        created = fresh;
        const placeId = outcome.kind === 'resolved' ? outcome.placeId : now.currentPlaceId;
        const { feature } = outcome;
        const places = fresh ? [...ledger, fresh] : ledger;
        return {
            currentPlaceId: placeId, currentFeature: feature,
            ...(fresh || outcome.appendFeature
                ? { locationLedger: places.map(l => (outcome.appendFeature && feature && l.id === placeId ? { ...l, features: [...l.features, feature] } : l)) }
                : {}),
            ...(fresh ? { locationSuggestions: (now.locationSuggestions ?? []).filter(s => !resolvePlace(s.name, [fresh])) } : {}),
        };
    });
    const provider = state.getFreshSummarizerProvider?.() ?? state.getFreshProvider();
    if (created && provider && tierAllows(state.settings.aiTier, 'locationScan')) void fillPlace(campaignId, created.id, provider).catch(() => {});
}

/** Lets a model describe a place from the recent chat. Resolves to whether anything was filled in. */
export function fillPlace(campaignId: string, placeId: string, provider: Parameters<typeof modelCallFor>[0]): Promise<boolean> {
    let filled = false;
    return backgroundQueue.push('Place-Fill', async () => {
        const { context, messages, activeCampaignId } = storeAccess().getState();
        const entry = context.locationLedger?.find(l => l.id === placeId);
        if (!entry || activeCampaignId !== campaignId) return;
        const raw = await enrichLocation(entry, context.locationLedger!, messages, modelCallFor(provider));
        if (!raw) return;
        change(campaignId, now => {
            const ledger = now.locationLedger ?? [];
            const live = ledger.find(l => l.id === placeId);
            const patch = live && sanitizeEnrichPatch(raw, live, ledger);
            if (!patch || Object.keys(patch).length === 0) return null;
            filled = true;
            // A link goes both ways.
            const back = new Map((patch.connections ?? []).map(c => [c.toId, c.band]));
            return { locationLedger: ledger.map(l => {
                if (l.id === placeId) return { ...l, ...patch };
                const band = back.get(l.id);
                return band && !l.connections.some(c => c.toId === placeId) ? { ...l, connections: [...l.connections, { toId: placeId, band }] } : l;
            }) };
        });
    }).then(() => filled, e => { console.warn('[Places] Fill failed:', e); throw e; });
}

/** Adds rooms and links the recent chat established, and suggests new places. */
export async function scanPlaces(campaignId: string, messages: Parameters<typeof scanLocation>[0], provider: Parameters<typeof modelCallFor>[0]): Promise<void> {
    const before = storeAccess().getState().context;
    const baseline = before.locationLedger ?? [];
    const scan = await scanLocation(messages, baseline, before.currentPlaceId ?? null, before.currentFeature ?? null, modelCallFor(provider));
    change(campaignId, now => {
        const live = now.locationLedger ?? [];
        const known = now.locationSuggestions ?? [];
        const isNew = (s: LocationSuggestion) => !resolvePlace(s.name, live) && !known.some(k => k.name.toLowerCase() === s.name.toLowerCase());
        // Only a campaign with no known position yet takes it from the scan; otherwise the header decides.
        const start = !now.currentPlaceId && !now.travel && scan.currentPlaceId ? { currentPlaceId: scan.currentPlaceId, currentFeature: scan.currentFeature } : {};
        return {
            ...start,
            locationLedger: mergeLocationScanLedger(baseline, scan.ledger, live),
            locationSuggestions: [...known, ...scan.suggestions.filter(isNew)].slice(-MAX_SUGGESTIONS),
        };
    });
}
