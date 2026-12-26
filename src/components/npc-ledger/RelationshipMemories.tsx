import { useEffect, useState } from 'react';
import { Heart, Pencil, Plus, Trash2 } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { appConfirm } from '../ConfirmSheet';
import { toast } from '../Toast';
import { offlineStorage } from '../../services/storage';
import type { RelationshipMemories as Memories } from '../../services/storage/relationshipStorage';
import { MEMORY_LINE_CHARS, MEMORY_LINE_WORDS } from '../../services/archive/relationshipMemory';
import { clearRelationshipStanceCache } from '../../services/npc/relationshipStance';
import {
    RELATIONSHIP_MEMORY_IMPACTS, RELATIONSHIP_MEMORY_MOODS,
    type RelationshipMemoryImpact, type RelationshipMemoryMood, type RelationshipMemoryRecord,
} from '../../types';

type Draft = Pick<RelationshipMemoryRecord, 'mood' | 'impact' | 'outcome'> & { event: string; carriedNote: string; original?: RelationshipMemoryRecord };

const INPUT = 'w-full bg-surface border border-border rounded px-3 py-2 text-[16px] md:text-sm text-text-primary focus:border-terminal outline-none';
const tooLong = (text: string) => text.length > MEMORY_LINE_CHARS || text.trim().split(/\s+/).length > MEMORY_LINE_WORDS;
const same = (a: RelationshipMemoryRecord, b: RelationshipMemoryRecord) => JSON.stringify(a) === JSON.stringify(b);

/** What one NPC remembers, newest first, with add, edit and delete. */
export function RelationshipMemories({ npcId, npcName }: { npcId: string; npcName: string }) {
    const cid = useAppStore(s => s.activeCampaignId);
    const enabled = useAppStore(s => s.context.relationshipMemory === true);
    const ledger = useAppStore(s => s.npcLedger);
    const archiveIndex = useAppStore(s => s.archiveIndex);
    const [memories, setMemories] = useState<Memories | null>(null);
    const [draft, setDraft] = useState<Draft | null>(null);

    // The archive index changes when a scene is added or rolled back, and memories with it.
    useEffect(() => {
        if (!cid) return;
        let live = true;
        void offlineStorage.relationships.get(cid).then(m => { if (live) setMemories(m); });
        return () => { live = false; };
    }, [cid, archiveIndex]);

    const records = memories
        ? [...memories.npcToMc, ...memories.npcToNpc].filter(r => r.subject === npcId)
            .sort((a, b) => (parseInt(b.sceneId, 10) || 0) - (parseInt(a.sceneId, 10) || 0))
        : [];
    if (!enabled && records.length === 0) return null;

    const change = async (edit: (list: RelationshipMemoryRecord[]) => RelationshipMemoryRecord[], toMc: boolean) => {
        if (!cid) return;
        await offlineStorage.relationships.update(cid, now => (toMc ? { ...now, npcToMc: edit(now.npcToMc) } : { ...now, npcToNpc: edit(now.npcToNpc) }));
        clearRelationshipStanceCache();
        setMemories(await offlineStorage.relationships.get(cid));
    };

    const save = async () => {
        if (!draft) return;
        const event = draft.event.trim(), outcome = draft.outcome.trim(), carriedNote = draft.carriedNote.trim();
        if (!event || !outcome) { toast.error('Fill in what happened and how they reacted.'); return; }
        if (draft.impact === 'carried' && !carriedNote) { toast.error('Say what they still carry from it.'); return; }
        if ([event, outcome].some(tooLong)) { toast.error(`Keep each line under ${MEMORY_LINE_WORDS} words.`); return; }
        const { original } = draft;
        const latest = archiveIndex.reduce((max, e) => Math.max(max, parseInt(e.sceneId, 10) || 0), 0);
        const record: RelationshipMemoryRecord = {
            ...(original ?? { sceneId: String(latest).padStart(3, '0'), subject: npcId, target: 'MC' }),
            mood: draft.mood, impact: draft.impact, event, outcome,
            carriedNote: draft.impact === 'carried' ? carriedNote.slice(0, MEMORY_LINE_CHARS) : undefined,
            source: 'user',
        };
        await change(list => (original ? list.map(r => (same(r, original) ? record : r)) : [...list, record]), record.target === 'MC');
        setDraft(null);
    };

    const remove = async (record: RelationshipMemoryRecord) => {
        if (!await appConfirm({ title: 'Delete memory', body: `${npcName} will forget: "${record.event ?? record.outcome}"`, confirmLabel: 'Delete', danger: true })) return;
        await change(list => list.filter(r => !same(r, record)), record.target === 'MC');
    };

    return (
        <div className="bg-void p-4 rounded border border-border space-y-3">
            <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-text-primary font-bold uppercase tracking-widest text-xs">
                    <Heart size={14} /> Remembers ({records.length})
                </div>
                {!draft && (
                    <button type="button" onClick={() => setDraft({ mood: 'companionable', impact: 'remembered', event: '', outcome: '', carriedNote: '' })}
                        className="flex items-center gap-1 min-h-[44px] px-2 text-xs text-terminal uppercase">
                        <Plus size={14} /> Add
                    </button>
                )}
            </div>
            {draft && (
                <div className="border border-terminal/30 rounded p-3 space-y-2">
                    <input className={INPUT} aria-label="What happened" placeholder="What happened" value={draft.event} onChange={e => setDraft({ ...draft, event: e.target.value })} />
                    <input className={INPUT} aria-label="How they reacted" placeholder={`How ${npcName} reacted`} value={draft.outcome} onChange={e => setDraft({ ...draft, outcome: e.target.value })} />
                    <div className="grid grid-cols-2 gap-2">
                        <select className={INPUT} aria-label="Mood" value={draft.mood} onChange={e => setDraft({ ...draft, mood: e.target.value as RelationshipMemoryMood })}>
                            {RELATIONSHIP_MEMORY_MOODS.map(m => <option key={m} value={m}>{m}</option>)}
                        </select>
                        <select className={INPUT} aria-label="How much it mattered" value={draft.impact} onChange={e => setDraft({ ...draft, impact: e.target.value as RelationshipMemoryImpact })}>
                            {RELATIONSHIP_MEMORY_IMPACTS.map(i => <option key={i} value={i}>{i}</option>)}
                        </select>
                    </div>
                    {draft.impact === 'carried' && (
                        <input className={INPUT} aria-label="What they carry" placeholder="What they still carry from it" value={draft.carriedNote} onChange={e => setDraft({ ...draft, carriedNote: e.target.value })} />
                    )}
                    <div className="flex justify-end gap-2">
                        <button type="button" onClick={() => setDraft(null)} className="min-h-[44px] px-3 text-xs text-text-dim uppercase">Cancel</button>
                        <button type="button" onClick={() => void save()} className="min-h-[44px] px-4 text-xs text-terminal border border-terminal/40 rounded uppercase">Save</button>
                    </div>
                </div>
            )}
            {records.length === 0 && !draft && <p className="text-xs text-text-dim">Nothing yet. Memories are recorded after each scene {npcName} is in.</p>}
            <div className="space-y-1 max-h-72 overflow-y-auto">
                {records.map((r, i) => (
                    <div key={`${r.sceneId}-${r.target}-${i}`} className="flex items-start gap-1 border-b border-border/40 pb-1">
                        <div className="min-w-0 flex-1 py-1">
                            <div className="text-xs text-text-primary">{r.event ? `${r.event} — ${r.outcome}` : r.outcome}</div>
                            <div className="text-[10px] text-text-dim">
                                {r.target === 'MC' ? 'you' : ledger.find(n => n.id === r.target)?.name ?? 'someone'} · {r.mood} · {r.impact} · scene {r.sceneId}{r.source === 'user' ? ' · edited' : ''}
                            </div>
                            {r.carriedNote && <div className="text-[10px] text-text-dim">carries: {r.carriedNote}</div>}
                        </div>
                        <button type="button" aria-label="Edit memory" onClick={() => setDraft({ mood: r.mood, impact: r.impact, event: r.event ?? '', outcome: r.outcome, carriedNote: r.carriedNote ?? '', original: r })}
                            className="tap-expand p-2 text-text-dim hover:text-terminal"><Pencil size={14} /></button>
                        <button type="button" aria-label="Delete memory" onClick={() => void remove(r)} className="tap-expand p-2 text-text-dim hover:text-danger"><Trash2 size={14} /></button>
                    </div>
                ))}
            </div>
        </div>
    );
}
