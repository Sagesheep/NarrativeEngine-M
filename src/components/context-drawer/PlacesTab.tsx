import { useState } from 'react';
import { MapPin, Plus, Sparkles, Trash2, ChevronDown, ChevronRight, Loader2, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { appConfirm } from '../ConfirmSheet';
import { toast } from '../Toast';
import { uid } from '../../utils/uid';
import { DISTANCE_BANDS, TRAVEL_MODES, formatDays, journeyDays } from '../../services/location/distance';
import { resolvePlace } from '../../services/location/locationParser';
import { depart, placeName } from '../../services/location/travel';
import { takeTravelStep } from '../../services/turn/travelStep';
import { fillPlace } from '../../services/turn/postTurn/locationStage';
import { TravelBar } from '../chat/TravelBar';
import type { DistanceBand, LocationEntry, TravelMode } from '../../types';

const INPUT = 'w-full bg-surface border border-border rounded px-3 py-2 text-[16px] md:text-sm text-text-primary focus:border-terminal outline-none min-h-[44px]';
const BUTTON = 'min-h-[44px] px-3 text-xs uppercase tracking-wider rounded border border-terminal/40 text-terminal disabled:opacity-40 flex items-center justify-center gap-1.5';

/** Edits the list as it is now, so a scan that finishes meanwhile isn't undone. */
function editPlaces(edit: (places: LocationEntry[]) => LocationEntry[]) {
    const { context, updateContext } = useAppStore.getState();
    updateContext({ locationLedger: edit(context.locationLedger ?? []) });
}
const patchPlace = (id: string, patch: Partial<LocationEntry>) => editPlaces(list => list.map(l => (l.id === id ? { ...l, ...patch } : l)));

/** Links two places, or with no band unlinks them, in both directions. */
function setLink(aId: string, bId: string, band: DistanceBand | null) {
    const link = (l: LocationEntry, other: string) => {
        const note = l.connections.find(c => c.toId === other)?.note;
        const rest = l.connections.filter(c => c.toId !== other);
        return { ...l, connections: band ? [...rest, { toId: other, band, ...(note ? { note } : {}) }] : rest };
    };
    editPlaces(list => list.map(l => (l.id === aId ? link(l, bId) : l.id === bId ? link(l, aId) : l)));
}

export function PlacesTab() {
    const context = useAppStore(s => s.context);
    const updateContext = useAppStore(s => s.updateContext);
    const activeCampaignId = useAppStore(s => s.activeCampaignId);
    const [openId, setOpenId] = useState<string | null>(null);
    const [newName, setNewName] = useState('');
    const places = context.locationLedger ?? [];
    const suggestions = context.locationSuggestions ?? [];

    if (!activeCampaignId) return <div className="p-6 text-center text-text-dim text-xs uppercase tracking-wider">No active campaign.</div>;

    const addPlace = (raw: string, connectedTo?: string) => {
        const name = raw.trim();
        if (!name) return;
        const existing = resolvePlace(name, places);
        if (existing) { setOpenId(existing.id); toast.info(`"${existing.name}" is already on the list`); return; }
        const id = `loc_${uid()}`;
        editPlaces(list => [...list, { id, name, aliases: '', broadLocation: '', features: [], connections: [], description: '', source: 'manual' }]);
        const near = connectedTo && resolvePlace(connectedTo, places);
        if (near) setLink(id, near.id, 'adjacent');
        setNewName('');
        setOpenId(id);
    };
    const dismiss = (name: string) => updateContext({ locationSuggestions: suggestions.filter(s => s.name !== name) });

    return (
        <div className="px-4 py-4 space-y-4">
            <p className="text-xs text-text-dim leading-relaxed">
                Where your character is, and how far places are from each other. New places are added from the GM's 📍 line; the GM is told this each turn.
            </p>

            <section className="grid grid-cols-[1fr_6rem] gap-2">
                <label className="text-[10px] text-text-dim uppercase tracking-wider">You are at
                    <select className={INPUT} disabled={!!context.travel} value={context.currentPlaceId ?? ''}
                        onChange={e => updateContext({ currentPlaceId: e.target.value || null, currentFeature: null })}>
                        <option value="">Not set</option>
                        {places.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                </label>
                <label className="text-[10px] text-text-dim uppercase tracking-wider">Day
                    <input className={INPUT} type="number" inputMode="numeric" min={1} placeholder="–" value={context.worldDay ?? ''}
                        onChange={e => { const n = parseInt(e.target.value, 10); updateContext({ worldDay: Number.isFinite(n) && n > 0 ? n : undefined }); }} />
                </label>
                {context.currentFeature && !context.travel && <p className="col-span-2 text-xs text-text-dim">In: {context.currentFeature}</p>}
            </section>

            <TravelBar />

            {suggestions.length > 0 && (
                <section className="space-y-1">
                    <h3 className="text-[11px] text-terminal uppercase tracking-wider font-bold">Mentioned in the story</h3>
                    {suggestions.map(s => (
                        <div key={s.name} className="flex items-center gap-2 border-b border-border/40">
                            <div className="flex-1 min-w-0 text-sm text-text-primary">{s.name}
                                {s.context && <div className="text-[10px] text-text-dim truncate">{s.context}</div>}
                            </div>
                            <button type="button" aria-label={`Add ${s.name}`} className="p-3 text-terminal" onClick={() => { addPlace(s.name, s.connectedTo); dismiss(s.name); }}><Plus size={16} /></button>
                            <button type="button" aria-label={`Dismiss ${s.name}`} className="p-3 text-text-dim" onClick={() => dismiss(s.name)}><X size={16} /></button>
                        </div>
                    ))}
                </section>
            )}

            <form className="flex gap-2" onSubmit={e => { e.preventDefault(); addPlace(newName); }}>
                <input className={INPUT} aria-label="New place name" placeholder="Add a place" value={newName} onChange={e => setNewName(e.target.value)} />
                <button type="submit" className={BUTTON} disabled={!newName.trim()}><Plus size={14} /> Add</button>
            </form>

            <section className="space-y-2">
                {places.length === 0 && <p className="text-xs text-text-dim">No places yet.</p>}
                {places.map(p => (
                    <div key={p.id} className="border border-border rounded bg-void">
                        <button type="button" aria-expanded={openId === p.id} onClick={() => setOpenId(openId === p.id ? null : p.id)}
                            className="w-full flex items-center gap-2 px-3 min-h-[48px] text-left">
                            {openId === p.id ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                            <span className="flex-1 min-w-0 truncate text-sm text-text-primary">{p.name}</span>
                            {p.id === context.currentPlaceId && !context.travel && <span className="flex items-center gap-1 text-[10px] text-terminal uppercase"><MapPin size={12} /> here</span>}
                        </button>
                        {openId === p.id && <PlaceEditor place={p} places={places} campaignId={activeCampaignId} onDeleted={() => setOpenId(null)} />}
                    </div>
                ))}
            </section>
        </div>
    );
}

function PlaceEditor({ place, places, campaignId, onDeleted }: { place: LocationEntry; places: LocationEntry[]; campaignId: string; onDeleted: () => void }) {
    const context = useAppStore(s => s.context);
    const [featureText, setFeatureText] = useState(place.features.join(', '));
    const busy = useAppStore(s => s.pipelinePhase !== 'idle');
    const [moving, setMoving] = useState(false);
    const [filling, setFilling] = useState(false);
    const [linkTo, setLinkTo] = useState('');
    const link = place.connections.find(c => c.toId === context.currentPlaceId);
    const [chosenBand, setBand] = useState<DistanceBand>('regional');
    const band = link?.band ?? chosenBand;
    const mode: TravelMode = context.travelMode ?? 'foot';
    const canTravel = !!context.currentPlaceId && context.currentPlaceId !== place.id && !context.travel;
    const days = journeyDays(band, mode);

    const travel = async () => {
        setMoving(true);
        try {
            if (await takeTravelStep(now => depart(now, place.id, band, mode))) toast.success(days > 1 ? `On the road to ${place.name}` : `Arrived at ${place.name}`);
        } finally { setMoving(false); }
    };

    const fill = async () => {
        const provider = useAppStore.getState().getActiveUtilityEndpoint();
        if (!provider?.endpoint) { toast.error('Set a Utility AI in your preset first.'); return; }
        setFilling(true);
        try {
            if (await fillPlace(campaignId, place.id, provider)) {
                setFeatureText(useAppStore.getState().context.locationLedger?.find(l => l.id === place.id)?.features.join(', ') ?? '');
                toast.success(`Filled in ${place.name}`);
            } else toast.info('The recent story adds nothing new about this place.');
        } catch { toast.error('Could not fill in this place.'); }
        finally { setFilling(false); }
    };

    const remove = async () => {
        if (!await appConfirm({ title: 'Delete place', body: `Delete "${place.name}" and its links?`, confirmLabel: 'Delete', danger: true })) return;
        const { context: now, updateContext } = useAppStore.getState();
        updateContext({
            locationLedger: (now.locationLedger ?? []).filter(l => l.id !== place.id).map(l => ({ ...l, connections: l.connections.filter(c => c.toId !== place.id) })),
            ...(now.currentPlaceId === place.id ? { currentPlaceId: null, currentFeature: null } : {}),
            ...(now.travel && [now.travel.fromId, now.travel.toId].includes(place.id) ? { travel: null } : {}),
        });
        onDeleted();
    };

    const field = (label: string, key: 'name' | 'broadLocation' | 'aliases' | 'status', placeholder: string) => (
        <label className="block text-[10px] text-text-dim uppercase tracking-wider">{label}
            <input className={INPUT} placeholder={placeholder} value={place[key] ?? ''} onChange={e => patchPlace(place.id, { [key]: e.target.value })} />
        </label>
    );

    return (
        <div className="px-3 pb-3 space-y-3 border-t border-border/40 pt-3">
            {canTravel && (
                <div className="border border-terminal/30 rounded p-3 space-y-2">
                    <div className="grid grid-cols-2 gap-2">
                        <select className={INPUT} aria-label="How you travel" value={mode} onChange={e => useAppStore.getState().updateContext({ travelMode: e.target.value as TravelMode })}>
                            {TRAVEL_MODES.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
                        </select>
                        <select className={INPUT} aria-label="Distance" value={band} disabled={!!link} onChange={e => setBand(e.target.value as DistanceBand)}>
                            {DISTANCE_BANDS.map(b => <option key={b.id} value={b.id}>{formatDays(b.id, mode)}</option>)}
                        </select>
                    </div>
                    <button type="button" className={`${BUTTON} w-full`} disabled={busy || moving} onClick={() => void travel()}>
                        <MapPin size={14} /> {days === 0 ? 'Go here' : `Travel here · ${days} day${days === 1 ? '' : 's'}`}
                    </button>
                </div>
            )}
            {field('Name', 'name', 'Name')}
            {field('Part of', 'broadLocation', 'Region, city or district')}
            <label className="block text-[10px] text-text-dim uppercase tracking-wider">Description
                <textarea className={INPUT} rows={3} value={place.description} onChange={e => patchPlace(place.id, { description: e.target.value })} />
            </label>
            {field('Status', 'status', 'For example: burned down')}
            <label className="block text-[10px] text-text-dim uppercase tracking-wider">Rooms and features
                <input className={INPUT} placeholder="Separate with commas" value={featureText} onChange={e => setFeatureText(e.target.value)}
                    onBlur={() => patchPlace(place.id, { features: featureText.split(',').map(f => f.trim()).filter(Boolean) })} />
            </label>
            {field('Other names', 'aliases', 'Separate with commas')}

            <div className="space-y-1">
                <div className="text-[10px] text-text-dim uppercase tracking-wider">Distances, on foot</div>
                {place.connections.map(c => (
                    <div key={c.toId} className="flex items-center gap-2">
                        <span className="flex-1 min-w-0 truncate text-sm text-text-primary">{placeName(places, c.toId)}</span>
                        <select className={`${INPUT} !w-32`} aria-label={`Distance to ${placeName(places, c.toId)}`} value={c.band} onChange={e => setLink(place.id, c.toId, e.target.value as DistanceBand)}>
                            {DISTANCE_BANDS.map(b => <option key={b.id} value={b.id}>{formatDays(b.id)}</option>)}
                        </select>
                        <button type="button" aria-label={`Remove link to ${placeName(places, c.toId)}`} className="p-3 text-text-dim" onClick={() => setLink(place.id, c.toId, null)}><X size={14} /></button>
                    </div>
                ))}
                {places.some(l => l.id !== place.id && !place.connections.some(c => c.toId === l.id)) && (
                    <select className={INPUT} aria-label="Link another place" value={linkTo} onChange={e => { if (e.target.value) setLink(place.id, e.target.value, 'adjacent'); setLinkTo(''); }}>
                        <option value="">Link another place…</option>
                        {places.filter(l => l.id !== place.id && !place.connections.some(c => c.toId === l.id)).map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
                    </select>
                )}
            </div>

            <div className="flex gap-2">
                <button type="button" className={`${BUTTON} flex-1`} disabled={filling} onClick={() => void fill()}>
                    {filling ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />} Fill in with AI
                </button>
                <button type="button" aria-label={`Delete ${place.name}`} className="min-h-[44px] px-4 rounded border border-danger/30 text-danger" onClick={() => void remove()}><Trash2 size={14} /></button>
            </div>
        </div>
    );
}
