import { useState } from 'react';
import { Footprints } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { continueTravel, placeName, stopTravel } from '../../services/location/travel';
import { takeTravelStep } from '../../services/turn/travelStep';

/** The journey under way, with the buttons that move it on. Shows nothing when not travelling. */
export function TravelBar() {
    const context = useAppStore(s => s.context);
    const busy = useAppStore(s => s.pipelinePhase !== 'idle');
    const [moving, setMoving] = useState(false);
    const { travel } = context;
    if (!travel) return null;

    const apply = async (move: typeof continueTravel) => {
        if (moving) return;
        setMoving(true);
        try { await takeTravelStep(now => (now.travel ? move(now, now.travel) : null)); }
        finally { setMoving(false); }
    };
    const button = 'min-h-[44px] px-3 text-[11px] uppercase tracking-wider disabled:opacity-40';

    return (
        <div className="flex items-center gap-1 px-3 border-t border-terminal/20 bg-terminal/5 flex-shrink-0">
            <Footprints size={14} className="text-terminal shrink-0" />
            <span className="flex-1 min-w-0 truncate text-xs text-text-primary">
                {placeName(context.locationLedger, travel.toId)} · day {travel.day} of {travel.totalDays}
            </span>
            <button type="button" className={`${button} text-terminal`} disabled={busy || moving} onClick={() => void apply(continueTravel)}>
                {travel.day + 1 >= travel.totalDays ? 'Arrive' : 'Next day'}
            </button>
            <button type="button" className={`${button} text-text-dim`} disabled={busy || moving} onClick={() => void apply(stopTravel)}>Stop</button>
        </div>
    );
}
