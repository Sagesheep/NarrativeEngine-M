import { useState } from 'react';
import { BookOpen, Plus, Search, User, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { useBackHandler } from '../../hooks/useBackHandler';
import { WorldPrimerPanel } from './WorldPrimerPanel';

const SEARCH_FROM = 8;

/** Who do you want to play: a new character, or anyone already in the ledger. Both open the NPC form. */
export function PCPicker({ onClose }: { onClose: () => void }) {
    const npcLedger = useAppStore(s => s.npcLedger);
    const hasLore = useAppStore(s => s.loreChunks.length > 0);
    const openPCForm = useAppStore(s => s.openPCForm);
    const [query, setQuery] = useState('');
    const [showPrimer, setShowPrimer] = useState(false);

    useBackHandler(!showPrimer, onClose);

    const choose = (npcId: string | null) => {
        onClose();
        openPCForm(npcId);
    };

    const candidates = npcLedger
        .filter(n => !n.isPC && !n.archived)
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
    const q = query.trim().toLowerCase();
    const shown = q ? candidates.filter(n => `${n.name} ${n.aliases ?? ''} ${n.faction ?? ''}`.toLowerCase().includes(q)) : candidates;

    return (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-void/80 backdrop-blur-sm p-4" onClick={onClose}>
            <div
                role="dialog"
                aria-label="Choose your character"
                className="bg-surface border border-border shadow-2xl rounded-lg w-full max-w-md max-h-[calc(85*var(--app-vh))] flex flex-col overflow-hidden"
                onClick={e => e.stopPropagation()}
            >
                <div className="pl-4 pr-1 py-1 border-b border-border flex items-center justify-between">
                    <h2 className="text-sm font-bold text-terminal uppercase tracking-widest">Your Character</h2>
                    <button onClick={onClose} aria-label="Close" className="min-w-[44px] min-h-[44px] flex items-center justify-center text-text-dim hover:text-text-primary">
                        <X size={18} />
                    </button>
                </div>

                <div className="p-4 space-y-2 border-b border-border">
                    <button
                        onClick={() => choose(null)}
                        className="w-full min-h-[48px] px-4 flex items-center justify-center gap-2 bg-terminal text-void rounded text-xs font-bold uppercase tracking-wider"
                    >
                        <Plus size={16} /> Make a new character
                    </button>
                    {hasLore && (
                        <button
                            onClick={() => setShowPrimer(true)}
                            className="w-full min-h-[44px] px-4 flex items-center justify-center gap-2 border border-border rounded text-xs text-text-dim uppercase tracking-wider"
                        >
                            <BookOpen size={14} /> Read about the world
                        </button>
                    )}
                </div>

                <div className="px-4 pt-3 pb-2 space-y-2">
                    <h3 className="text-xs text-text-primary font-bold">Or play an existing character</h3>
                    {candidates.length >= SEARCH_FROM && (
                        <label className="flex items-center gap-2 bg-void border border-border rounded px-3 min-h-[44px]">
                            <Search size={14} className="text-text-dim shrink-0" />
                            <input
                                value={query}
                                onChange={e => setQuery(e.target.value)}
                                placeholder="Search characters"
                                aria-label="Search characters"
                                className="flex-1 min-w-0 bg-transparent text-[16px] md:text-sm text-text-primary placeholder:text-text-dim/50 focus:outline-none"
                            />
                        </label>
                    )}
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-2">
                    {shown.length === 0 && (
                        <p className="text-text-dim text-xs p-3">
                            {candidates.length === 0 ? 'Nobody in the NPC ledger yet. Characters from your lore file show up here.' : 'No character matches that.'}
                        </p>
                    )}
                    {shown.map(npc => (
                        <button
                            key={npc.id}
                            onClick={() => choose(npc.id)}
                            className="w-full min-h-[52px] px-2 py-2 flex items-center gap-3 text-left rounded hover:bg-terminal/10 active:bg-terminal/10"
                        >
                            <User size={16} className="shrink-0 text-text-dim" />
                            <span className="min-w-0 flex-1">
                                <span className="block text-sm font-bold text-text-primary truncate">{npc.name}</span>
                                <span className="flex items-center gap-1.5 text-[11px] text-text-dim">
                                    {npc.canon === true && <span className="shrink-0 bg-amber-400/10 text-amber-400 px-1 rounded uppercase">Canon</span>}
                                    {npc.status && npc.status !== 'Alive' && <span className="shrink-0">{npc.status}</span>}
                                    {npc.faction && <span className="truncate">{npc.faction}</span>}
                                </span>
                            </span>
                        </button>
                    ))}
                </div>
            </div>

            {showPrimer && (
                <div onClick={e => e.stopPropagation()}>
                    <WorldPrimerPanel onClose={() => setShowPrimer(false)} />
                </div>
            )}
        </div>
    );
}
