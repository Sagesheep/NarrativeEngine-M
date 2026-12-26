import { useAppStore } from '../../store/useAppStore';
import type { AIPreset, RouteSlot } from '../../types';
import { AI_STEPS, MAX_CALL_TIMEOUT_SECONDS, ROUTE_SLOTS, STORY_STEP } from '../../services/llm/stepRouting';
import { slotProviderId } from '../../store/slices/slotThinking';

const SLOT_NAMES: Record<RouteSlot, string> = {
    story: 'Story', summarizer: 'Summarizer', utility: 'Utility', auxiliary: 'Auxiliary', custom1: 'Custom 1', custom2: 'Custom 2',
};

const GROUPS = [...new Set(AI_STEPS.map(s => s.group))];

/** Which model runs each AI step, and how long it may take. */
export function StepModelsPanel({ preset }: { preset: AIPreset }) {
    const providers = useAppStore(s => s.settings.providers);
    const timeouts = useAppStore(s => s.settings.callTimeoutOverrides) ?? {};
    const updatePreset = useAppStore(s => s.updatePreset);
    const updateSettings = useAppStore(s => s.updateSettings);
    const routes = preset.stepRoutes ?? {};

    const slotLabel = (slot: RouteSlot) => {
        const custom = slot === 'custom1' ? preset.customAI1Name : slot === 'custom2' ? preset.customAI2Name : undefined;
        const p = providers.find(x => x.id === slotProviderId(preset, slot));
        return `${custom?.trim() || SLOT_NAMES[slot]} (${p ? p.label || p.modelName : 'not set'})`;
    };

    const setRoute = (label: string, slot: string) => {
        const next = { ...routes };
        if (slot) next[label] = slot as RouteSlot;
        else delete next[label];
        updatePreset(preset.id, { stepRoutes: next });
    };

    const setTimeoutFor = (label: string, seconds: number) => {
        const next = { ...timeouts };
        if (seconds > 0) next[label] = Math.min(MAX_CALL_TIMEOUT_SECONDS, Math.max(1, Math.round(seconds)));
        else delete next[label];
        updateSettings({ callTimeoutOverrides: next });
    };

    const changed = new Set([...Object.keys(routes), ...Object.keys(timeouts)]).size;

    return (
        <details className="mb-6 rounded border border-border bg-void" data-testid="step-models">
            <summary className="min-h-[48px] px-3 py-3 cursor-pointer text-xs font-bold text-text-primary">
                Step models <span className="font-normal text-text-dim">{changed ? `(${changed} changed)` : ''}</span>
                <span className="block mt-1 text-[10px] font-normal text-text-dim">Choose which model runs each step, and how long it may take.</span>
            </summary>
            <div className="border-t border-border p-3 space-y-5">
                <p className="text-[10px] text-text-dim">
                    Default keeps the slot the app picks. A step sent to an empty slot also uses its default.
                    Leave the seconds blank for the normal limit. Models belong to this preset; time limits apply to every preset.
                </p>
                {changed > 0 && (
                    <button
                        type="button"
                        onClick={() => { updatePreset(preset.id, { stepRoutes: {} }); updateSettings({ callTimeoutOverrides: {} }); }}
                        className="min-h-[44px] px-3 text-[11px] border border-border rounded text-text-dim hover:text-danger hover:border-danger"
                    >
                        Reset all steps
                    </button>
                )}
                {GROUPS.map(group => (
                    <section key={group}>
                        <h4 className="text-[10px] text-terminal uppercase tracking-wider mb-2">{group}</h4>
                        <div className="space-y-3">
                            {AI_STEPS.filter(s => s.group === group).map(step => (
                                <div key={step.label}>
                                    <p className={`text-xs mb-1 ${routes[step.label] || timeouts[step.label] ? 'text-terminal' : 'text-text-primary'}`}>{step.name}</p>
                                    <div className="flex gap-2">
                                        <select
                                            aria-label={`Model for ${step.name}`}
                                            value={routes[step.label] ?? ''}
                                            onChange={e => setRoute(step.label, e.target.value)}
                                            className="flex-1 min-w-0 min-h-[44px] bg-surface border border-border px-2 text-[16px] md:text-xs text-text-primary focus:border-terminal focus:outline-none appearance-none"
                                        >
                                            <option value="">Default</option>
                                            {ROUTE_SLOTS.map(slot => <option key={slot} value={slot}>{slotLabel(slot)}</option>)}
                                        </select>
                                        {step.label !== STORY_STEP && (
                                            <input
                                                key={timeouts[step.label] ?? 'default'}
                                                type="number"
                                                inputMode="numeric"
                                                aria-label={`Time limit for ${step.name}, in seconds`}
                                                defaultValue={timeouts[step.label] ?? ''}
                                                placeholder={step.defaultSeconds ? String(step.defaultSeconds) : 'sec'}
                                                onBlur={e => setTimeoutFor(step.label, e.target.valueAsNumber)}
                                                className="w-20 min-h-[44px] bg-surface border border-border px-2 text-[16px] md:text-xs font-mono text-text-primary placeholder:text-text-dim/50 focus:border-terminal focus:outline-none"
                                            />
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </section>
                ))}
            </div>
        </details>
    );
}
