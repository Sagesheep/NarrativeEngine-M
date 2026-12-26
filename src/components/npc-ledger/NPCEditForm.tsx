import { useState, useMemo } from 'react';
import { Trash2, Save, Loader2, Sparkles, Users, ScrollText, X, ChevronUp, ChevronDown, Search } from 'lucide-react';
import type { NPCEntry, NPCBehavioralTrigger, NPCSignatureKit, DivergenceCategory, DivergenceEntry, HexAxis } from '../../types';
import { KIT_MAX_ENTRIES, KIT_ENTRY_MAXLEN, KIT_ELEMENT_MAXLEN } from '../../services/npc/signatureKit';
import { CATEGORY_LABELS } from '../../services/campaign-state';
import { useAppStore } from '../../store/useAppStore';
import { tierAllows } from '../../services/turn/aiTier';
import { RelationshipMemories } from './RelationshipMemories';
import { NPCPortraitSection } from './NPCPortraitSection';
import { TRAIT_NAMES, TRAIT_VOCAB } from '../../services/npc/agencyPools';
import { hexBand, relationBand } from '../../services/npc/agencyBands';

type Props = {
    form: Partial<NPCEntry>;
    setForm: React.Dispatch<React.SetStateAction<Partial<NPCEntry>>>;
    selectedId: string | null;
    isEditing: boolean;
    isAIUpdating: boolean;
    onEdit: () => void;
    onSave: () => void;
    onCancel: () => void;
    onDelete: (id: string, e: React.MouseEvent) => void;
    onAIUpdate: () => void;
    divergenceEntries?: DivergenceEntry[];
};

export function NPCEditForm({
    form, setForm, selectedId, isEditing, isAIUpdating,
    onEdit, onSave, onCancel, onDelete, onAIUpdate, divergenceEntries,
}: Props) {
    const [traitSearch, setTraitSearch] = useState('');
    // The full list opens on focus: on a phone, typing to discover trait names is guesswork.
    const [traitListOpen, setTraitListOpen] = useState(false);
    const [relationTargetId, setRelationTargetId] = useState('');
    const npcLedger = useAppStore(s => s.npcLedger);
    const aiPicksReactions = useAppStore(s => tierAllows(s.settings.aiTier, 'recommender') && !!s.getActiveUtilityEndpoint?.()?.endpoint);

    const traitTierMap = useMemo(() => Object.fromEntries(TRAIT_VOCAB.map(t => [t.text, t.tier])), []);

    const HEX_AXES: HexAxis[] = ['drive', 'diligence', 'boldness', 'warmth', 'empathy', 'composure'];

    const filteredTraitOptions = useMemo(() => {
        const q = traitSearch.toLowerCase();
        return TRAIT_NAMES.filter(t => t.toLowerCase().includes(q));
    }, [traitSearch]);

    const otherNpcs = useMemo(() => {
        const currentId = form.id;
        return npcLedger.filter(n => n.id !== currentId);
    }, [npcLedger, form.id]);

    if (!selectedId && !isEditing) {
        return (
            <div className="flex-1 flex flex-col items-center justify-center text-center p-8 opacity-50 bg-void">
                <Users size={64} className="mb-6 text-text-dim/30 drop-shadow-lg" />
                <p className="text-text-dim uppercase tracking-widest text-sm font-bold">No Record Selected</p>
                <p className="text-text-dim/60 text-xs mt-2 max-w-xs">Select a subject from the ledger to view their classified file, or create a new entry.</p>
            </div>
        );
    }

    const updateTrigger = (index: number, field: keyof NPCBehavioralTrigger, value: string) => {
        const triggers = [...(form.behavioralTriggers || [])];
        triggers[index] = { ...triggers[index], [field]: value };
        setForm({ ...form, behavioralTriggers: triggers, triggersReviewed: true });
    };

    const addTrigger = () => {
        setForm({ ...form, behavioralTriggers: [...(form.behavioralTriggers || []), { keyword: '', shift: '' }], triggersReviewed: true });
    };

    const removeTrigger = (index: number) => {
        const triggers = [...(form.behavioralTriggers || [])];
        triggers.splice(index, 1);
        setForm({ ...form, behavioralTriggers: triggers, triggersReviewed: true });
    };

    const updateBoundary = (field: 'hardBoundaries' | 'softBoundaries', index: number, value: string) => {
        const list = [...(form[field] || [])];
        list[index] = value;
        setForm({ ...form, [field]: list });
    };

    const addBoundary = (field: 'hardBoundaries' | 'softBoundaries') => {
        setForm({ ...form, [field]: [...(form[field] || []), ''] });
    };

    const removeBoundary = (field: 'hardBoundaries' | 'softBoundaries', index: number) => {
        const list = [...(form[field] || [])];
        list.splice(index, 1);
        setForm({ ...form, [field]: list });
    };

    // Signature Kit rows may be blank while editing; handleSave sanitizes on save.
    const setKit = (patch: Partial<NPCSignatureKit>) => {
        const kit: NPCSignatureKit = { equipment: [], abilities: [], ...form.signatureKit, ...patch };
        setForm({ ...form, signatureKit: kit });
    };
    const updateKitEntry = (channel: 'equipment' | 'abilities', index: number, value: string) => {
        const list = [...(form.signatureKit?.[channel] ?? [])];
        list[index] = value;
        setKit({ [channel]: list });
    };
    const addKitEntry = (channel: 'equipment' | 'abilities') => {
        setKit({ [channel]: [...(form.signatureKit?.[channel] ?? []), ''] });
    };
    const removeKitEntry = (channel: 'equipment' | 'abilities', index: number) => {
        const list = [...(form.signatureKit?.[channel] ?? [])];
        list.splice(index, 1);
        setKit({ [channel]: list });
    };


    return (
        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col p-4 sm:p-8">
            <div className="flex flex-col sm:flex-row sm:justify-between sm:items-start gap-3 mb-5">
                <div className="min-w-0">
                    <h2 className="text-xl font-bold text-text-primary tracking-wide uppercase break-words">
                        {isEditing && !selectedId ? (form.isPC ? 'New Character' : 'New Subject Record') : selectedId && !isEditing ? form.name : `Editing: ${form.name}`}
                    </h2>
                    <p className="text-xs text-text-dim mt-1">
                        {form.isPC ? 'You play this character. The AI describes them from this record.' : 'Classified GM Information file.'}
                    </p>
                </div>
                {!isEditing && (
                    <div className="flex items-center gap-2 shrink-0">
                        <button
                            onClick={onAIUpdate}
                            disabled={isAIUpdating || !selectedId}
                            title="Tell the AI what changed — it checks the story and proposes edits for you to confirm"
                            className="flex items-center gap-2 bg-void border border-terminal/30 px-4 md:px-3 py-2.5 md:py-1.5 text-sm md:text-xs text-terminal hover:border-terminal uppercase tracking-widest transition-colors disabled:opacity-40 disabled:cursor-not-allowed min-h-[44px] md:min-h-0"
                        >
                            {isAIUpdating ? <Loader2 size={14} className="animate-spin md:w-[12px] md:h-[12px]" /> : <Sparkles size={14} className="md:w-[12px] md:h-[12px]" />}
                            AI Update
                        </button>
                        <button
                            onClick={onEdit}
                            className="bg-void border border-border px-5 md:px-4 py-2.5 md:py-1.5 text-sm md:text-xs text-text-dim hover:text-terminal hover:border-terminal uppercase tracking-widest transition-colors min-h-[44px] md:min-h-0"
                        >
                            Edit Record
                        </button>
                    </div>
                )}
            </div>

            <div className="space-y-4 flex-1">
                {selectedId && (
                    <NPCPortraitSection npc={form as NPCEntry} isEditing={isEditing} />
                )}
                <div className="flex flex-wrap sm:flex-nowrap gap-4">
                    <div className="basis-full sm:basis-auto sm:flex-1 min-w-0">
                        <label className="block text-text-dim text-[10px] uppercase tracking-wider mb-1">Primary Designation</label>
                        <input
                            type="text"
                            value={form.name || ''}
                            onChange={e => setForm({ ...form, name: e.target.value })}
                            disabled={!isEditing}
                            placeholder="Subject Name"
                            className="w-full bg-void border border-border rounded px-3 py-2.5 md:py-2 text-[16px] md:text-sm text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-surface disabled:border-transparent focus:outline-none focus:border-terminal min-h-[48px] md:min-h-0"
                        />
                    </div>
                    <div className="flex-1 sm:flex-none sm:w-1/4 min-w-0">
                        <label className="block text-text-dim text-[10px] uppercase tracking-wider mb-1">Status</label>
                        <select
                            value={form.status || 'Alive'}
                            onChange={e => setForm({ ...form, status: e.target.value })}
                            disabled={!isEditing}
                            className="w-full bg-void border border-border rounded px-3 py-2.5 md:py-2 text-[16px] md:text-sm text-text-primary disabled:opacity-70 disabled:bg-surface disabled:border-transparent outline-none focus:border-terminal transition-colors min-h-[48px] md:min-h-0"
                        >
                            <option value="Alive">Alive</option>
                            <option value="Deceased">Deceased</option>
                            <option value="Missing">Missing</option>
                            <option value="Unknown">Unknown</option>
                            <option value="In Custody">In Custody</option>
                        </select>
                    </div>
                    <div className="flex-1 sm:flex-none sm:w-1/4 min-w-0">
                        <label className="block text-text-dim text-[10px] uppercase tracking-wider mb-1">Tier</label>
                        <select
                            value={form.tier || 'oneshot'}
                            onChange={e => setForm({ ...form, tier: e.target.value as 'recurring' | 'oneshot' | 'walkon' })}
                            disabled={!isEditing}
                            className="w-full bg-void border border-border rounded px-3 py-2.5 md:py-2 text-[16px] md:text-sm text-text-primary disabled:opacity-70 disabled:bg-surface disabled:border-transparent outline-none focus:border-terminal transition-colors min-h-[48px] md:min-h-0"
                        >
                            <option value="recurring">Recurring</option>
                            <option value="oneshot">One-shot</option>
                            <option value="walkon">Walk-on</option>
                        </select>
                    </div>
                </div>

                <div className="flex gap-4">
                    <div className="flex-1">
                        <label className="block text-text-dim text-[10px] uppercase tracking-wider mb-1">Faction / Organization</label>
                        <input
                            type="text"
                            value={form.faction || ''}
                            onChange={e => setForm({ ...form, faction: e.target.value })}
                            disabled={!isEditing}
                            placeholder="e.g. Ironspire Knights"
                            className="w-full bg-void border border-border rounded px-3 py-2.5 md:py-2 text-[16px] md:text-sm text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-surface disabled:border-transparent focus:outline-none focus:border-terminal min-h-[48px] md:min-h-0"
                        />
                    </div>
                    <div className="flex-1">
                        <label className="block text-text-dim text-[10px] uppercase tracking-wider mb-1">Known Aliases</label>
                        <input
                            type="text"
                            value={form.aliases || ''}
                            onChange={e => setForm({ ...form, aliases: e.target.value })}
                            disabled={!isEditing}
                            placeholder="Comma separated"
                            className="w-full bg-void border border-border rounded px-3 py-2.5 md:py-2 text-[16px] md:text-sm text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-surface disabled:border-transparent focus:outline-none focus:border-terminal min-h-[48px] md:min-h-0"
                        />
                    </div>
                </div>

                <div>
                    <label className="block text-terminal text-[10px] uppercase tracking-wider font-bold mb-1">Story Relevance</label>
                    <textarea
                        value={form.storyRelevance || ''}
                        onChange={e => setForm({ ...form, storyRelevance: e.target.value })}
                        disabled={!isEditing}
                        placeholder="Why does this NPC matter to the narrative?"
                        rows={2}
                        className="w-full bg-terminal/5 border border-terminal/30 rounded px-3 py-2.5 md:py-2 text-[16px] md:text-sm text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-surface disabled:border-transparent resize-none focus:outline-none focus:border-terminal min-h-[80px] md:min-h-0"
                    />
                </div>

                <div>
                    <label className="block text-text-dim text-[10px] uppercase tracking-wider mb-1">Appearance</label>
                    <textarea
                        value={form.appearance || ''}
                        onChange={e => setForm({ ...form, appearance: e.target.value })}
                        disabled={!isEditing}
                        placeholder="Physical description, distinguishing features..."
                        rows={2}
                        className="w-full bg-void border border-border rounded px-3 py-2.5 md:py-2 text-[16px] md:text-sm text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-surface disabled:border-transparent resize-none focus:outline-none focus:border-terminal min-h-[80px] md:min-h-0"
                    />
                </div>

                <div className="grid grid-cols-2 gap-4">
                    <div>
                        <label className="block text-text-dim text-[10px] uppercase tracking-wider mb-1">Default Disposition</label>
                        <input
                            type="text"
                            value={form.disposition || ''}
                            onChange={e => setForm({ ...form, disposition: e.target.value })}
                            disabled={!isEditing}
                            placeholder="Helpful, Suspicious..."
                            className="w-full bg-void border border-border rounded px-3 py-2.5 md:py-2 text-[16px] md:text-sm text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-surface disabled:border-transparent focus:outline-none focus:border-terminal min-h-[48px] md:min-h-0"
                        />
                    </div>
                    <div>
                        <label className="block text-text-dim text-[10px] uppercase tracking-wider mb-1">Affinity (0-100)</label>
                        <input
                            type="number"
                            min={0}
                            max={100}
                            value={form.affinity ?? 50}
                            onChange={e => setForm({ ...form, affinity: parseInt(e.target.value, 10) || 50 })}
                            disabled={!isEditing}
                            className="w-full bg-void border border-border rounded px-3 py-2.5 md:py-2 text-[16px] md:text-sm text-text-primary disabled:opacity-70 disabled:bg-surface disabled:border-transparent focus:outline-none focus:border-terminal min-h-[48px] md:min-h-0"
                        />
                    </div>
                </div>

                <div>
                    <label className="block text-text-dim text-[10px] uppercase tracking-wider mb-1">Core Motive / Goals</label>
                    <textarea
                        value={form.goals || ''}
                        onChange={e => setForm({ ...form, goals: e.target.value })}
                        disabled={!isEditing}
                        placeholder="What does this character ultimately want?"
                        rows={2}
                        className="w-full bg-void border border-border rounded px-3 py-2.5 md:py-2 text-[16px] md:text-sm text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-surface disabled:border-transparent resize-none focus:outline-none focus:border-terminal min-h-[80px] md:min-h-0"
                    />
                </div>

                <div className="bg-void p-4 rounded border border-border space-y-4">
                    <div className="flex items-center gap-2 text-text-primary font-bold uppercase tracking-widest text-xs">
                        Personality Profile
                    </div>

                    <div>
                        <label className="block text-text-dim text-[10px] uppercase tracking-wider mb-1">Personality</label>
                        <textarea
                            value={form.personality || ''}
                            onChange={e => setForm({ ...form, personality: e.target.value })}
                            disabled={!isEditing}
                            placeholder="Core personality traits. What drives them? How do they treat others?"
                            rows={2}
                            className="w-full bg-surface border border-border rounded px-3 py-2 text-[14px] md:text-sm text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-void disabled:border-transparent resize-none focus:outline-none focus:border-terminal"
                        />
                    </div>

                    <div>
                        <label className="block text-text-dim text-[10px] uppercase tracking-wider mb-1">Voice</label>
                        <textarea
                            value={form.voice || ''}
                            onChange={e => setForm({ ...form, voice: e.target.value })}
                            disabled={!isEditing}
                            placeholder="How does this NPC speak? Vocabulary, quirks, accent, sentence length..."
                            rows={2}
                            className="w-full bg-surface border border-border rounded px-3 py-2 text-[14px] md:text-sm text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-void disabled:border-transparent resize-none focus:outline-none focus:border-terminal"
                        />
                    </div>

                    <div>
                        <label className="block text-text-dim text-[10px] uppercase tracking-wider mb-1">Example Dialogue</label>
                        <input
                            type="text"
                            value={form.exampleOutput || ''}
                            onChange={e => setForm({ ...form, exampleOutput: e.target.value })}
                            disabled={!isEditing}
                            placeholder="One line of in-character dialogue"
                            className="w-full bg-surface border border-border rounded px-3 py-2 text-[14px] md:text-sm text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-void disabled:border-transparent focus:outline-none focus:border-terminal"
                        />
                    </div>
                </div>

                <div className="bg-void p-4 rounded border border-border space-y-3">
                    <div className="flex items-center justify-between">
                        <span className="text-text-primary font-bold uppercase tracking-widest text-xs">Drives</span>
                    </div>
                    <div>
                        <label className="block text-amber-400 text-[10px] uppercase tracking-wider mb-1">Core Want</label>
                        <input
                            type="text"
                            value={form.drives?.coreWant || ''}
                            onChange={e => setForm({ ...form, drives: { coreWant: e.target.value, sessionWant: form.drives?.sessionWant ?? '', sceneWant: form.drives?.sceneWant ?? '' } })}
                            disabled={!isEditing}
                            placeholder="A deep character truth (NOT a goal). E.g. 'to be seen as capable'"
                            className="w-full bg-surface border border-border rounded px-3 py-2 text-[14px] md:text-sm text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-void disabled:border-transparent focus:outline-none focus:border-amber-500"
                        />
                    </div>
                    <div>
                        <label className="block text-ice text-[10px] uppercase tracking-wider mb-1">Session Want</label>
                        <input
                            type="text"
                            value={form.drives?.sessionWant || ''}
                            onChange={e => setForm({ ...form, drives: { coreWant: form.drives?.coreWant ?? '', sessionWant: e.target.value, sceneWant: form.drives?.sceneWant ?? '' } })}
                            disabled={!isEditing}
                            placeholder="Arc-level objective for the current session"
                            className="w-full bg-surface border border-border rounded px-3 py-2 text-[14px] md:text-sm text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-void disabled:border-transparent focus:outline-none focus:border-ice"
                        />
                    </div>
                    <div>
                        <label className="block text-amber-300 text-[10px] uppercase tracking-wider mb-1">Scene Want</label>
                        <input
                            type="text"
                            value={form.drives?.sceneWant || ''}
                            onChange={e => setForm({ ...form, drives: { coreWant: form.drives?.coreWant ?? '', sessionWant: form.drives?.sessionWant ?? '', sceneWant: e.target.value } })}
                            disabled={!isEditing}
                            placeholder="What they want from the immediate scene"
                            className="w-full bg-surface border border-border rounded px-3 py-2 text-[14px] md:text-sm text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-void disabled:border-transparent focus:outline-none focus:border-amber-300"
                        />
                    </div>
                </div>

                {/* ── 1. Traits (searchable multi-select, max 5) ────────────────── */}
                <div className="bg-void p-4 rounded border border-border space-y-3">
                    <div className="flex items-center justify-between">
                        <span className="text-text-primary font-bold uppercase tracking-widest text-xs">Traits</span>
                        {isEditing && (
                            <span className="text-[10px] text-text-dim uppercase tracking-wider">{(form.traits || []).length}/5</span>
                        )}
                    </div>
                    {(form.traits || []).length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                            {(form.traits || []).map(trait => (
                                <span key={trait} className="inline-flex items-center gap-1 bg-surface border border-border rounded px-2 py-0.5 text-[12px] text-text-primary">
                                    {trait}
                                    <span className={`text-[9px] uppercase font-bold px-1 rounded ${traitTierMap[trait] === 'mature' ? 'bg-red-900/40 text-red-400' : 'bg-surface text-text-dim'}`}>
                                        {traitTierMap[trait] || 'default'}
                                    </span>
                                    {isEditing && (
                                        <button
                                            type="button"
                                            onClick={() => setForm({ ...form, traits: (form.traits || []).filter(t => t !== trait) })}
                                            className="tap-expand text-text-dim hover:text-danger"
                                        >
                                            <X size={12} />
                                        </button>
                                    )}
                                </span>
                            ))}
                        </div>
                    )}
                    {isEditing && (form.traits || []).length < 5 && (
                        <div className="relative">
                            <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-text-dim/50" />
                            <input
                                type="text"
                                value={traitSearch}
                                onChange={e => setTraitSearch(e.target.value)}
                                onFocus={() => setTraitListOpen(true)}
                                onBlur={() => setTraitListOpen(false)}
                                placeholder="Search traits..."
                                className="w-full bg-surface border border-border rounded pl-7 pr-3 py-1.5 text-[12px] text-text-primary placeholder:text-text-dim/50 focus:outline-none focus:border-terminal"
                            />
                            {(traitListOpen || traitSearch) && filteredTraitOptions.some(t => !(form.traits || []).includes(t)) && (
                                <div className="absolute z-20 left-0 right-0 mt-1 bg-void border border-border rounded max-h-48 overflow-y-auto shadow-lg">
                                    {filteredTraitOptions
                                        .filter(t => !(form.traits || []).includes(t))
                                        .map(t => (
                                            <button
                                                key={t}
                                                type="button"
                                                // Keep focus in the search box, so the list stays open for the tap.
                                                onMouseDown={e => e.preventDefault()}
                                                onClick={() => {
                                                    setForm({ ...form, traits: [...(form.traits || []), t] });
                                                    setTraitSearch('');
                                                }}
                                                className="w-full text-left px-3 py-2.5 md:py-1.5 text-[12px] text-text-primary hover:bg-terminal/10 flex items-center gap-2"
                                            >
                                                <span>{t}</span>
                                                <span className={`text-[9px] uppercase font-bold px-1 rounded ${traitTierMap[t] === 'mature' ? 'bg-red-900/40 text-red-400' : 'bg-surface text-text-dim'}`}>
                                                    {traitTierMap[t] || 'default'}
                                                </span>
                                            </button>
                                        ))}
                                </div>
                            )}
                        </div>
                    )}
                </div>

                {/* ── 2. Personality Hexagon ────────────────────────────────────── */}
                <div className="bg-void p-4 rounded border border-border space-y-3">
                    <div className="flex items-center justify-between">
                        <span className="text-text-primary font-bold uppercase tracking-widest text-xs">Personality Hexagon</span>
                    </div>
                    <div className="grid grid-cols-2 gap-x-4 gap-y-2">
                        {HEX_AXES.map(axis => {
                            const val = form.personalityHex?.[axis] ?? 0;
                            const clamped = Math.max(-3, Math.min(3, Math.round(val)));
                            const label = hexBand(axis, clamped);
                            return (
                                <div key={axis} className="flex flex-col gap-0.5">
                                    <label className="block text-text-dim text-[10px] uppercase tracking-wider">{axis}</label>
                                    <div className="flex items-center gap-2">
                                        <button
                                            type="button"
                                            disabled={!isEditing || clamped <= -3}
                                            onClick={() => {
                                                const hex = { ...(form.personalityHex ?? { drive: 0, diligence: 0, boldness: 0, warmth: 0, empathy: 0, composure: 0 }) };
                                                hex[axis] = clamped - 1;
                                                // A player edit to a canon hex re-bases the source anchor.
                                                setForm({ ...form, personalityHex: hex, ...(form.canon === true ? { canonHex: { ...hex } } : {}) });
                                            }}
                                            className="p-2.5 md:p-1 text-text-dim hover:text-terminal disabled:opacity-30 disabled:cursor-not-allowed"
                                        >
                                            <ChevronDown size={14} />
                                        </button>
                                        <span className="text-[12px] font-mono text-text-primary w-4 text-center">{clamped}</span>
                                        <button
                                            type="button"
                                            disabled={!isEditing || clamped >= 3}
                                            onClick={() => {
                                                const hex = { ...(form.personalityHex ?? { drive: 0, diligence: 0, boldness: 0, warmth: 0, empathy: 0, composure: 0 }) };
                                                hex[axis] = clamped + 1;
                                                // A player edit to a canon hex re-bases the source anchor.
                                                setForm({ ...form, personalityHex: hex, ...(form.canon === true ? { canonHex: { ...hex } } : {}) });
                                            }}
                                            className="p-2.5 md:p-1 text-text-dim hover:text-terminal disabled:opacity-30 disabled:cursor-not-allowed"
                                        >
                                            <ChevronUp size={14} />
                                        </button>
                                        <span className="text-[11px] text-terminal/80 ml-1">{label}</span>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>

                {/* ── 3. Wants ─────────────────────────────────────────────────── */}
                <div className="bg-void p-4 rounded border border-border space-y-3">
                    <div className="flex items-center justify-between">
                        <span className="text-text-primary font-bold uppercase tracking-widest text-xs">Wants</span>
                    </div>
                    <div>
                        <div className="flex items-center justify-between mb-1">
                            <label className="text-amber-400 text-[10px] uppercase tracking-wider">Short-term</label>
                            {isEditing && (
                                <button onClick={() => setForm({ ...form, wants: { short: [...(form.wants?.short || []), ''], medium: form.wants?.medium || [], long: form.wants?.long || '' } })} className="tap-expand text-[9px] text-terminal hover:text-terminal/80 uppercase tracking-wider">+ Add</button>
                            )}
                        </div>
                        {(form.wants?.short || []).map((w, i) => (
                            <div key={i} className="flex gap-2 items-center mb-1">
                                <input
                                    type="text"
                                    value={w}
                                    onChange={e => {
                                        const short = [...(form.wants?.short || [])];
                                        short[i] = e.target.value;
                                        setForm({ ...form, wants: { short, medium: form.wants?.medium || [], long: form.wants?.long || '' } });
                                    }}
                                    disabled={!isEditing}
                                    placeholder="e.g. rest"
                                    className="flex-1 bg-surface border border-border rounded px-2 py-1.5 text-[12px] text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-void focus:outline-none focus:border-amber-500"
                                />
                                {isEditing && <button onClick={() => {
                                    const short = (form.wants?.short || []).filter((_, idx) => idx !== i);
                                    setForm({ ...form, wants: { short, medium: form.wants?.medium || [], long: form.wants?.long || '' } });
                                }} className="text-danger/60 hover:text-danger p-1 shrink-0"><Trash2 size={11} /></button>}
                            </div>
                        ))}
                    </div>
                    <div>
                        <div className="flex items-center justify-between mb-1">
                            <label className="text-ice text-[10px] uppercase tracking-wider">Medium-term</label>
                            {isEditing && (
                                <button onClick={() => setForm({ ...form, wants: { short: form.wants?.short || [], medium: [...(form.wants?.medium || []), ''], long: form.wants?.long || '' } })} className="tap-expand text-[9px] text-terminal hover:text-terminal/80 uppercase tracking-wider">+ Add</button>
                            )}
                        </div>
                        {(form.wants?.medium || []).map((w, i) => (
                            <div key={i} className="flex gap-2 items-center mb-1">
                                <input
                                    type="text"
                                    value={w}
                                    onChange={e => {
                                        const medium = [...(form.wants?.medium || [])];
                                        medium[i] = e.target.value;
                                        setForm({ ...form, wants: { short: form.wants?.short || [], medium, long: form.wants?.long || '' } });
                                    }}
                                    disabled={!isEditing}
                                    placeholder="e.g. earn wealth"
                                    className="flex-1 bg-surface border border-border rounded px-2 py-1.5 text-[12px] text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-void focus:outline-none focus:border-ice"
                                />
                                {isEditing && <button onClick={() => {
                                    const medium = (form.wants?.medium || []).filter((_, idx) => idx !== i);
                                    setForm({ ...form, wants: { short: form.wants?.short || [], medium, long: form.wants?.long || '' } });
                                }} className="text-danger/60 hover:text-danger p-1 shrink-0"><Trash2 size={11} /></button>}
                            </div>
                        ))}
                    </div>
                    <div>
                        <label className="block text-amber-300 text-[10px] uppercase tracking-wider mb-1">Long-term Goal</label>
                        <input
                            type="text"
                            value={form.wants?.long || ''}
                            onChange={e => setForm({ ...form, wants: { short: form.wants?.short || [], medium: form.wants?.medium || [], long: e.target.value } })}
                            disabled={!isEditing}
                            placeholder="Single overarching life goal"
                            className="w-full bg-surface border border-border rounded px-3 py-2 text-[14px] md:text-sm text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-void disabled:border-transparent focus:outline-none focus:border-amber-300"
                        />
                    </div>
                </div>

                {/* ── 4. Region / Haunt ──────────────────────────────────────────── */}
                <div className="grid grid-cols-2 gap-4">
                    <div>
                        <label className="block text-text-dim text-[10px] uppercase tracking-wider mb-1">Region</label>
                        <input
                            type="text"
                            value={form.region || ''}
                            onChange={e => setForm({ ...form, region: e.target.value })}
                            disabled={!isEditing}
                            placeholder="e.g. academy"
                            className="w-full bg-void border border-border rounded px-3 py-2.5 md:py-2 text-[16px] md:text-sm text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-surface disabled:border-transparent focus:outline-none focus:border-terminal min-h-[48px] md:min-h-0"
                        />
                    </div>
                    <div>
                        <label className="block text-text-dim text-[10px] uppercase tracking-wider mb-1">Haunt</label>
                        <input
                            type="text"
                            value={form.haunt || ''}
                            onChange={e => setForm({ ...form, haunt: e.target.value })}
                            disabled={!isEditing}
                            placeholder="e.g. the garden"
                            className="w-full bg-void border border-border rounded px-3 py-2.5 md:py-2 text-[16px] md:text-sm text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-surface disabled:border-transparent focus:outline-none focus:border-terminal min-h-[48px] md:min-h-0"
                        />
                    </div>
                </div>

                {/* ── 5. PC Relation ─────────────────────────────────────────────── */}
                <div className="bg-void p-4 rounded border border-border space-y-3">
                    <div className="flex items-center justify-between">
                        <span className="text-text-primary font-bold uppercase tracking-widest text-xs">PC Relation</span>
                    </div>
                    {(() => {
                        const val = form.pcRelation ?? 0;
                        const clamped = Math.max(-3, Math.min(3, Math.round(val)));
                        const label = relationBand(clamped);
                        return (
                            <div className="flex items-center gap-3">
                                <button
                                    type="button"
                                    disabled={!isEditing || clamped <= -3}
                                    onClick={() => setForm({ ...form, pcRelation: clamped - 1 })}
                                    className="p-1.5 text-text-dim hover:text-terminal disabled:opacity-30 disabled:cursor-not-allowed"
                                >
                                    <ChevronDown size={16} />
                                </button>
                                <span className="text-sm font-mono text-text-primary w-5 text-center">{clamped}</span>
                                <button
                                    type="button"
                                    disabled={!isEditing || clamped >= 3}
                                    onClick={() => setForm({ ...form, pcRelation: clamped + 1 })}
                                    className="p-1.5 text-text-dim hover:text-terminal disabled:opacity-30 disabled:cursor-not-allowed"
                                >
                                    <ChevronUp size={16} />
                                </button>
                                <span className="text-sm text-terminal/80">{label}</span>
                            </div>
                        );
                    })()}
                </div>

                {/* ── 6. Relations (NPC↔NPC) ─────────────────────────────────────── */}
                <div className="bg-void p-4 rounded border border-border space-y-3">
                    <div className="flex items-center justify-between">
                        <span className="text-text-primary font-bold uppercase tracking-widest text-xs">NPC Relations</span>
                    </div>
                    {Object.entries(form.relations || {}).length === 0 && (
                        <p className="text-[10px] text-text-dim/40 italic">No NPC relations defined. Add one below.</p>
                    )}
                    {Object.entries(form.relations || {}).map(([targetId, value]) => {
                        const targetNpc = npcLedger.find(n => n.id === targetId);
                        const clamped = Math.max(-3, Math.min(3, Math.round(value)));
                        const label = relationBand(clamped);
                        return (
                            <div key={targetId} className="flex items-center gap-2">
                                <span className="flex-1 text-[12px] text-text-primary truncate">{targetNpc?.name || targetId}</span>
                                <button
                                    type="button"
                                    disabled={!isEditing || clamped <= -3}
                                    onClick={() => setForm({ ...form, relations: { ...(form.relations || {}), [targetId]: clamped - 1 } })}
                                    className="p-2.5 md:p-1 text-text-dim hover:text-terminal disabled:opacity-30 disabled:cursor-not-allowed"
                                >
                                    <ChevronDown size={14} />
                                </button>
                                <span className="text-[12px] font-mono text-text-primary w-4 text-center">{clamped}</span>
                                <button
                                    type="button"
                                    disabled={!isEditing || clamped >= 3}
                                    onClick={() => setForm({ ...form, relations: { ...(form.relations || {}), [targetId]: clamped + 1 } })}
                                    className="p-2.5 md:p-1 text-text-dim hover:text-terminal disabled:opacity-30 disabled:cursor-not-allowed"
                                >
                                    <ChevronUp size={14} />
                                </button>
                                <span className="text-[11px] text-terminal/80 min-w-[60px]">{label}</span>
                                {isEditing && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const { [targetId]: _, ...rest } = form.relations || {};
                                            setForm({ ...form, relations: rest });
                                        }}
                                        className="text-danger/60 hover:text-danger p-1 shrink-0"
                                    >
                                        <Trash2 size={12} />
                                    </button>
                                )}
                            </div>
                        );
                    })}
                    {isEditing && (
                        <div className="flex gap-2 items-center">
                            <select
                                value={relationTargetId}
                                onChange={e => setRelationTargetId(e.target.value)}
                                className="flex-1 bg-void border border-border rounded px-2 py-1.5 text-[12px] text-text-primary outline-none focus:border-terminal"
                            >
                                <option value="">-- Select NPC --</option>
                                {otherNpcs.map(n => (
                                    <option key={n.id} value={n.id}>{n.name}</option>
                                ))}
                            </select>
                            <button
                                type="button"
                                disabled={!relationTargetId}
                                onClick={() => {
                                    if (!relationTargetId) return;
                                    if ((form.relations || {})[relationTargetId] !== undefined) return;
                                    setForm({ ...form, relations: { ...(form.relations || {}), [relationTargetId]: 0 } });
                                    setRelationTargetId('');
                                }}
                                className="px-3 py-1.5 bg-terminal text-void font-bold text-[10px] uppercase tracking-wider hover:brightness-110 disabled:opacity-40 transition-all"
                            >
                                Add
                            </button>
                        </div>
                    )}
                </div>

                <div className="bg-void p-4 rounded border border-border space-y-3">
                    <div className="flex items-center justify-between">
                        <span className="text-text-primary font-bold uppercase tracking-widest text-xs">Reactions</span>
                        {isEditing && (
                            <button onClick={addTrigger} className="tap-expand text-[10px] text-terminal hover:text-terminal/80 uppercase tracking-wider">+ Add</button>
                        )}
                    </div>
                    <p className="text-[11px] text-text-dim">
                        {aiPicksReactions
                            ? 'Each turn the utility AI picks the reactions that fit the scene: at most two in total, often none. Keywords are used only if that call fails.'
                            : 'No utility AI call picks reactions on your current settings, so each is used when its backup keyword comes up.'}
                    </p>
                    {(form.behavioralTriggers || []).length === 0 && (
                        <p className="text-[11px] text-text-dim/60 italic">No reactions yet.</p>
                    )}
                    {(form.behavioralTriggers || []).map((trigger, i) => (
                        <div key={i} className="border border-border/60 rounded p-3 space-y-2">
                            <div className="flex items-center justify-between">
                                <span className="text-[10px] text-text-dim uppercase tracking-wider">Reaction {i + 1}</span>
                                {isEditing && (
                                    <button onClick={() => removeTrigger(i)} aria-label={`Remove reaction ${i + 1}`} className="tap-expand text-danger/60 hover:text-danger p-1 shrink-0">
                                        <Trash2 size={14} />
                                    </button>
                                )}
                            </div>
                            {(isEditing || trigger.when) && (
                                <label className="block">
                                    <span className="block text-purple-400 text-[10px] uppercase tracking-wider mb-1">When</span>
                                    <textarea
                                        rows={2}
                                        value={trigger.when ?? ''}
                                        onChange={e => updateTrigger(i, 'when', e.target.value)}
                                        disabled={!isEditing}
                                        placeholder="when someone questions a decision they made"
                                        className="w-full bg-surface border border-border rounded px-3 py-2 text-[14px] md:text-sm text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-void focus:outline-none focus:border-purple-400 resize-none [field-sizing:content]"
                                    />
                                </label>
                            )}
                            <label className="block">
                                <span className="block text-purple-400 text-[10px] uppercase tracking-wider mb-1">What they do or decide</span>
                                <textarea
                                    rows={2}
                                    value={trigger.shift}
                                    onChange={e => updateTrigger(i, 'shift', e.target.value)}
                                    disabled={!isEditing}
                                    placeholder="Defends it, but backs down if shown a real risk"
                                    className="w-full bg-surface border border-border rounded px-3 py-2 text-[14px] md:text-sm text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-void focus:outline-none focus:border-purple-400 resize-none [field-sizing:content]"
                                />
                            </label>
                            {(isEditing || trigger.keyword) && (
                                <label className="block">
                                    <span className="block text-text-dim text-[10px] uppercase tracking-wider mb-1">{trigger.when || isEditing ? 'Backup keyword' : 'Keyword'}</span>
                                    <input
                                        type="text"
                                        value={trigger.keyword}
                                        onChange={e => updateTrigger(i, 'keyword', e.target.value)}
                                        disabled={!isEditing}
                                        placeholder="authority"
                                        className="w-full bg-surface border border-border rounded px-3 py-2 text-[14px] md:text-sm text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-void focus:outline-none focus:border-purple-400"
                                    />
                                </label>
                            )}
                        </div>
                    ))}
                </div>

                <div className="bg-void p-4 rounded border border-border space-y-3">
                    <div className="flex items-center justify-between">
                        <span className="text-text-primary font-bold uppercase tracking-widest text-xs">Boundaries</span>
                    </div>
                    <div>
                        <div className="flex items-center justify-between mb-1">
                            <label className="text-danger text-[10px] uppercase tracking-wider">Hard (will never do)</label>
                            {isEditing && <button onClick={() => addBoundary('hardBoundaries')} className="tap-expand text-[9px] text-terminal hover:text-terminal/80 uppercase tracking-wider">+ Add</button>}
                        </div>
                        {(form.hardBoundaries || []).map((b, i) => (
                            <div key={i} className="flex gap-2 items-center mb-1">
                                <input
                                    type="text"
                                    value={b}
                                    onChange={e => updateBoundary('hardBoundaries', i, e.target.value)}
                                    disabled={!isEditing}
                                    placeholder="e.g. Will not betray her sister"
                                    className="flex-1 bg-surface border border-border rounded px-2 py-1.5 text-[12px] text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-void focus:outline-none focus:border-danger/50"
                                />
                                {isEditing && <button onClick={() => removeBoundary('hardBoundaries', i)} className="text-danger/60 hover:text-danger p-1 shrink-0"><Trash2 size={11} /></button>}
                            </div>
                        ))}
                    </div>
                    <div>
                        <div className="flex items-center justify-between mb-1">
                            <label className="text-amber-400 text-[10px] uppercase tracking-wider">Soft (dislikes but may tolerate)</label>
                            {isEditing && <button onClick={() => addBoundary('softBoundaries')} className="tap-expand text-[9px] text-terminal hover:text-terminal/80 uppercase tracking-wider">+ Add</button>}
                        </div>
                        {(form.softBoundaries || []).map((b, i) => (
                            <div key={i} className="flex gap-2 items-center mb-1">
                                <input
                                    type="text"
                                    value={b}
                                    onChange={e => updateBoundary('softBoundaries', i, e.target.value)}
                                    disabled={!isEditing}
                                    placeholder="e.g. Dislikes being excluded from plans"
                                    className="flex-1 bg-surface border border-border rounded px-2 py-1.5 text-[12px] text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-void focus:outline-none focus:border-amber-500/50"
                                />
                                {isEditing && <button onClick={() => removeBoundary('softBoundaries', i)} className="text-danger/60 hover:text-danger p-1 shrink-0"><Trash2 size={11} /></button>}
                            </div>
                        ))}
                    </div>
                 </div>

                {/* Signature Kit — durable gear + powers, sent to the GM every turn the NPC is in play */}
                <div className="bg-void p-4 rounded border border-border space-y-3">
                    <div>
                        <span className="text-text-primary font-bold uppercase tracking-widest text-xs">Signature Kit</span>
                        <p className="text-[10px] text-text-dim mt-0.5">Gear and powers this character is known for. Kept consistent every scene.</p>
                    </div>
                    {(['equipment', 'abilities'] as const).map(channel => {
                        const list = form.signatureKit?.[channel] ?? [];
                        return (
                            <div key={channel}>
                                <div className="flex items-center justify-between mb-1">
                                    <label className="text-ice text-[10px] uppercase tracking-wider">{channel === 'equipment' ? 'Equipment' : 'Powers'} ({list.length}/{KIT_MAX_ENTRIES})</label>
                                    {isEditing && list.length < KIT_MAX_ENTRIES && <button onClick={() => addKitEntry(channel)} className="tap-expand text-[9px] text-terminal hover:text-terminal/80 uppercase tracking-wider">+ Add</button>}
                                </div>
                                {list.map((item, i) => (
                                    <div key={i} className="flex gap-2 items-center mb-1">
                                        <input
                                            type="text"
                                            value={item}
                                            maxLength={KIT_ENTRY_MAXLEN}
                                            onChange={e => updateKitEntry(channel, i, e.target.value)}
                                            disabled={!isEditing}
                                            placeholder={channel === 'equipment' ? 'e.g. Excalibur (holy longsword)' : 'e.g. fire magic'}
                                            className="flex-1 bg-surface border border-border rounded px-2 py-1.5 text-[12px] text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-void focus:outline-none focus:border-ice/50"
                                        />
                                        {isEditing && <button onClick={() => removeKitEntry(channel, i)} className="text-danger/60 hover:text-danger p-1 shrink-0"><Trash2 size={11} /></button>}
                                    </div>
                                ))}
                            </div>
                        );
                    })}
                    <div>
                        <label className="block text-text-dim text-[10px] uppercase tracking-wider mb-1">Element</label>
                        <input
                            type="text"
                            value={form.signatureKit?.element ?? ''}
                            maxLength={KIT_ELEMENT_MAXLEN}
                            onChange={e => setKit({ element: e.target.value })}
                            disabled={!isEditing}
                            placeholder="optional, e.g. fire"
                            className="w-full bg-surface border border-border rounded px-2 py-1.5 text-[12px] text-text-primary placeholder:text-text-dim/50 disabled:opacity-70 disabled:bg-void focus:outline-none focus:border-ice/50"
                        />
                    </div>
                </div>

                {/* Character role */}
                <div className="bg-void p-4 rounded border border-border space-y-3">
                    <div className="flex items-center justify-between">
                        <span className="text-text-primary font-bold uppercase tracking-widest text-xs flex items-center gap-2">
                            <Users size={14} /> Character Role
                        </span>
                        <label className="flex items-center gap-2 cursor-pointer">
                            <input
                                type="checkbox"
                                checked={form.isPC ?? false}
                                onChange={e => setForm({ ...form, isPC: e.target.checked })}
                                disabled={!isEditing}
                                className="accent-terminal w-5 h-5 md:w-auto md:h-auto"
                            />
                            <span className="text-[10px] text-terminal uppercase tracking-widest font-bold">Player Character</span>
                        </label>
                    </div>
                    <label className="flex items-center justify-between gap-2 cursor-pointer">
                        <span className="text-[10px] text-text-dim leading-snug">
                            Canon character — personality, voice and core identity stay true to source; the hex drifts at most one step from its source values.
                        </span>
                        <span className="flex items-center gap-2 shrink-0">
                            <input
                                type="checkbox"
                                checked={form.canon === true}
                                onChange={e => setForm(e.target.checked
                                    // Turning canon on adopts the current hex as the source baseline.
                                    ? { ...form, canon: true, canonHex: form.canonHex ?? (form.personalityHex ? { ...form.personalityHex } : undefined) }
                                    : { ...form, canon: false })}
                                disabled={!isEditing || form.isPC === true}
                                className="accent-amber-400 w-5 h-5 md:w-auto md:h-auto"
                            />
                            <span className="text-[10px] text-amber-400 uppercase tracking-widest font-bold">Canon</span>
                        </span>
                    </label>
                </div>

                {selectedId && !isEditing && !form.isPC && (
                    <RelationshipMemories key={selectedId} npcId={selectedId} npcName={form.name || 'They'} />
                )}

                {selectedId && !isEditing && (() => {
                    const events = divergenceEntries ?? [];
                    if (events.length === 0) return null;
                    const CATEGORY_COLORS: Record<DivergenceCategory, string> = {
                        locations: 'text-blue-400',
                        npc_events: 'text-terminal',
                        promises_debts: 'text-amber-400',
                        world_state: 'text-ice',
                        party_facts: 'text-emerald-400',
                        rules_lore: 'text-purple-400',
                        misc: 'text-text-muted',
                    };
                    return (
                        <div className="bg-void p-4 rounded border border-border space-y-2">
                            <div className="flex items-center gap-2 text-text-primary font-bold uppercase tracking-widest text-xs">
                                <ScrollText size={14} /> Events ({events.length})
                            </div>
                            <div className="space-y-1 max-h-48 overflow-y-auto">
                                {events.map(e => (
                                    <div key={e.id} className="flex items-start gap-1.5 text-[11px]">
                                        <span className={`shrink-0 mt-0.5 text-[9px] uppercase font-bold ${CATEGORY_COLORS[e.category] ?? 'text-text-dim'}`}>
                                            {CATEGORY_LABELS[e.category] ?? e.category}
                                        </span>
                                        <span className="text-text-secondary min-w-0 flex-1">{e.text}</span>
                                        <span className="text-text-dim/40 text-[9px] shrink-0">[#{e.sceneRef}]{e.source === 'manual' ? ' ⚡' : ''}</span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    );
                })()}
            </div>

            {isEditing && (
                <div className="mt-8 pt-4 border-t border-border flex flex-col-reverse sm:flex-row sm:justify-between gap-3 shrink-0">
                    {selectedId ? (
                        <button
                            onClick={(e) => onDelete(selectedId, e)}
                            className="w-full sm:w-auto flex justify-center px-6 py-3 md:px-4 md:py-2 text-sm md:text-xs uppercase tracking-widest text-danger hover:bg-danger/10 border border-danger/30 rounded transition-colors min-h-[48px] md:min-h-0"
                        >
                            <div className="flex items-center gap-2">
                                <Trash2 size={16} className="md:w-[14px] md:h-[14px]" /> Delete Record
                            </div>
                        </button>
                    ) : (
                        <div className="hidden sm:block" />
                    )}

                    <div className="flex gap-3 w-full sm:w-auto">
                        {selectedId && (
                            <button
                                onClick={onCancel}
                                className="flex-1 sm:flex-none px-3 sm:px-6 py-3 md:px-4 md:py-2 text-sm md:text-xs uppercase tracking-widest text-text-dim hover:text-text-primary border border-border bg-void transition-colors min-h-[48px] md:min-h-0"
                            >
                                Discard Change
                            </button>
                        )}
                        <button
                            onClick={onSave}
                            disabled={!form.name?.trim()}
                            className="flex-1 sm:flex-none flex items-center justify-center gap-2 sm:gap-3 px-3 sm:px-8 md:px-6 py-3 md:py-2 text-sm md:text-xs uppercase tracking-widest text-void bg-terminal font-bold hover:brightness-110 disabled:opacity-30 disabled:cursor-not-allowed transition-all min-h-[48px] md:min-h-0"
                        >
                            <Save size={18} className="md:w-[14px] md:h-[14px]" /> Commit Record
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
