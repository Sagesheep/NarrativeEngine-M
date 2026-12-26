import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { deleteLoreEntry, saveLoreEntry } from '../../services/lore/loreEditing';
import type { LoreChunk } from '../../types';
import { appConfirm } from '../ConfirmSheet';
import { toast } from '../Toast';

const INPUT = 'w-full bg-surface border border-border rounded px-3 py-2 text-[16px] md:text-sm text-text-primary focus:border-terminal outline-none min-h-[44px]';

/** Writes a new lore entry, or changes or deletes `entry`. */
export function LoreEntryEditor({ entry, onClose }: { entry?: LoreChunk; onClose: () => void }) {
    const [header, setHeader] = useState(entry?.header ?? '');
    const [content, setContent] = useState(entry?.content ?? '');
    const [saving, setSaving] = useState(false);

    const run = async (work: () => Promise<unknown>, done: string) => {
        setSaving(true);
        try { await work(); toast.success(done); onClose(); }
        catch (e) { console.error('[Lore] Save failed:', e); toast.error('Could not save the lore.'); setSaving(false); }
    };
    const remove = async () => {
        if (entry && await appConfirm({ title: 'Delete lore entry', body: `Delete "${entry.header}"? This cannot be undone.`, confirmLabel: 'Delete', danger: true })) {
            await run(() => deleteLoreEntry(entry.id), 'Lore entry deleted');
        }
    };
    const button = 'min-h-[44px] px-3 rounded border text-xs uppercase tracking-wider disabled:opacity-40 flex items-center justify-center';

    return (
        <form className="bg-void rounded border border-terminal/40 p-3 space-y-2"
            onSubmit={e => { e.preventDefault(); void run(() => saveLoreEntry(header, content, entry?.id), 'Lore saved'); }}>
            <input className={INPUT} aria-label="Lore title" placeholder="Title" value={header} onChange={e => setHeader(e.target.value)} />
            <textarea className={INPUT} aria-label="Lore text" placeholder="What is true about it" rows={8} value={content} onChange={e => setContent(e.target.value)} />
            <div className="flex gap-2">
                <button type="submit" disabled={saving || !header.trim() || !content.trim()} className={`${button} flex-1 border-terminal/40 text-terminal`}>
                    {saving ? <Loader2 size={14} className="animate-spin" /> : 'Save'}
                </button>
                <button type="button" disabled={saving} onClick={onClose} className={`${button} border-border text-text-dim`}>Cancel</button>
                {entry && <button type="button" disabled={saving} onClick={() => void remove()} className={`${button} border-danger/30 text-danger`}>Delete</button>}
            </div>
        </form>
    );
}
