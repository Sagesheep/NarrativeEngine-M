import { useAppStore } from '../../store/useAppStore';
import type { DirectorMode } from '../../types';

const MODES: { id: DirectorMode; label: string; help: string }[] = [
    { id: 'off', label: 'Off', help: 'The GM writes on its own. The turn waits on one call less.' },
    { id: 'light', label: 'Light', help: 'Before each reply the Director picks one move (hold, press, turn, pay off, cut) using only what the story already has.' },
    { id: 'bold', label: 'Bold', help: 'Like Light, and when the story goes flat it may bring in something new: an arrival, a discovery, bad news.' },
];

/** Off / Light / Bold switch for the Director Brief (Pro and Max only). */
export function DirectorModeControl() {
    const mode = useAppStore(s => s.settings.directorMode) ?? 'light';
    const tier = useAppStore(s => s.settings.aiTier) ?? 'pro';
    const updateSettings = useAppStore(s => s.updateSettings);

    return (
        <div className="mt-3 pt-3 border-t border-border/60" role="group" aria-label="Director">
            <p className="text-[10px] text-text-primary uppercase tracking-widest font-bold mb-2">Director</p>
            <div className="grid grid-cols-3 gap-2">
                {MODES.map(m => (
                    <button
                        key={m.id}
                        type="button"
                        aria-pressed={mode === m.id}
                        onClick={() => updateSettings({ directorMode: m.id })}
                        className={`min-h-[44px] text-[11px] font-bold border rounded transition-colors ${mode === m.id
                            ? 'bg-terminal border-terminal text-void'
                            : 'bg-surface border-border text-text-dim hover:border-terminal/50'}`}
                    >
                        {m.label}
                    </button>
                ))}
            </div>
            <p className="mt-2 text-[10px] text-text-dim">
                {MODES.find(m => m.id === mode)!.help}{tier === 'lite' ? ' The Director does not run on Lite.' : ''}
            </p>
        </div>
    );
}
