import { useMemo, useRef, useState } from 'react';
import { AlertTriangle, ChevronLeft, RotateCcw } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { PromptOverride } from '../../types';
import { AI_STEPS, STORY_STEP, type AiStep } from '../../services/llm/stepRouting';
import {
    PROMPT_GROUPS, hashPromptText, isOverrideStale, listPrompts, missingPlaceholders,
    normalizePromptOverrides, unknownPlaceholders, withOverride, withoutOverride, type PromptDefinition,
} from '../../services/prompts/promptRegistry';
import { appConfirm } from '../ConfirmSheet';

const TEXTAREA = 'w-full bg-void border border-border rounded px-3 py-2 text-[16px] md:text-xs text-text-primary font-mono focus:border-terminal outline-none';
const LINK = 'min-h-[44px] flex items-center gap-1.5 text-xs text-terminal disabled:opacity-40';
const NOTE_STEPS = AI_STEPS.filter(s => s.label !== STORY_STEP);

/** What the AI is told, for this campaign: whole prompts to rewrite, and words to add to any step. */
export function PromptsTab() {
    const campaignId = useAppStore(s => s.activeCampaignId);
    const stored = useAppStore(s => s.context.promptOverrides);
    const notes = useAppStore(s => s.context.stepNotes) ?? {};
    const updateContext = useAppStore(s => s.updateContext);
    const overrides = useMemo(() => normalizePromptOverrides(stored) ?? {}, [stored]);
    const [openId, setOpenId] = useState<string | null>(null);

    if (!campaignId) return <div className="p-6 text-center text-text-dim text-xs uppercase tracking-wider">No active campaign.</div>;

    const prompt = listPrompts().find(p => p.id === openId);
    const step = NOTE_STEPS.find(s => s.label === openId);
    const back = <button type="button" onClick={() => setOpenId(null)} className={LINK}><ChevronLeft size={16} /> All prompts</button>;
    if (prompt) {
        return <div className="px-4 py-2">{back}<PromptEditor key={prompt.id} prompt={prompt} overrides={overrides} onSave={next => updateContext({ promptOverrides: next })} /></div>;
    }
    if (step) {
        return (
            <div className="px-4 py-2 space-y-3">
                {back}
                <h3 className="text-sm text-text-primary font-bold">{step.name}</h3>
                <p className="text-xs text-text-dim">Your words are added to the end of this step's prompt. Leave it empty to add nothing.</p>
                <textarea className={TEXTAREA} rows={8} aria-label={`Extra instructions for ${step.name}`} value={notes[step.label] ?? ''}
                    onChange={e => {
                        const next = { ...notes, [step.label]: e.target.value };
                        if (!e.target.value) delete next[step.label];
                        updateContext({ stepNotes: Object.keys(next).length ? next : undefined });
                    }} />
            </div>
        );
    }

    const row = (id: string, label: string, changed: boolean, stale = false) => (
        <button key={id} type="button" onClick={() => setOpenId(id)} className="w-full min-h-[44px] flex items-center gap-2 text-left border-b border-border/40 text-sm text-text-primary">
            <span className="flex-1 min-w-0 truncate">{label}</span>
            {stale && <AlertTriangle size={14} className="text-amber-500" aria-label="Default changed" />}
            {changed && <span className="text-[10px] text-terminal uppercase tracking-wider">Changed</span>}
        </button>
    );
    const heading = (text: string) => <h4 className="text-[10px] text-text-dim uppercase tracking-wider pt-3">{text}</h4>;
    const stepGroups = [...new Set(NOTE_STEPS.map((s: AiStep) => s.group))];
    const count = Object.keys(overrides).length + Object.keys(notes).length;

    return (
        <div className="px-4 py-4 space-y-4">
            <p className="text-xs text-text-dim leading-relaxed">These change this campaign only, and save as you type. For how the GM writes, use the rules and scene note in System.</p>
            <section>
                <h3 className="text-[11px] text-terminal uppercase tracking-wider font-bold">Rewrite a prompt</h3>
                {PROMPT_GROUPS.map(g => {
                    const items = listPrompts().filter(p => p.group === g.id);
                    return items.length > 0 && <div key={g.id}>{heading(g.label)}{items.map(p => row(p.id, p.label, !!overrides[p.id], !!overrides[p.id] && isOverrideStale(p.id, overrides[p.id])))}</div>;
                })}
            </section>
            <section>
                <h3 className="text-[11px] text-terminal uppercase tracking-wider font-bold">Add your own instructions to a step</h3>
                {stepGroups.map(g => <div key={g}>{heading(g)}{NOTE_STEPS.filter(s => s.group === g).map(s => row(s.label, s.name, !!notes[s.label]))}</div>)}
            </section>
            {count > 0 && (
                <button type="button" className={LINK} onClick={async () => {
                    if (await appConfirm({ title: 'Undo all prompt changes', body: `Return all ${count} changed prompts to the default? Your versions are deleted.`, confirmLabel: 'Return to default', danger: true })) {
                        updateContext({ promptOverrides: undefined, stepNotes: undefined });
                    }
                }}><RotateCcw size={14} /> Return everything to default</button>
            )}
        </div>
    );
}

function PromptEditor({ prompt, overrides, onSave }: {
    prompt: PromptDefinition;
    overrides: Record<string, PromptOverride>;
    onSave: (next: Record<string, PromptOverride> | undefined) => void;
}) {
    const override = overrides[prompt.id];
    // The draft holds text that is not stored, such as an emptied box.
    const [draft, setDraft] = useState(override?.text ?? prompt.text);
    const area = useRef<HTMLTextAreaElement>(null);
    const edit = (text: string) => { setDraft(text); onSave(withOverride(overrides, prompt.id, text)); };
    const insert = (name: string) => {
        const at = area.current?.selectionStart ?? draft.length;
        edit(`${draft.slice(0, at)}{{${name}}}${draft.slice(area.current?.selectionEnd ?? at)}`);
    };
    const list = (names: string[]) => names.map(n => `{{${n}}}`).join(', ');
    const missing = draft.trim() ? missingPlaceholders(prompt.id, draft) : [];
    const unknown = unknownPlaceholders(prompt.id, draft);

    return (
        <div className="space-y-3 pb-4">
            <h3 className="text-sm text-text-primary font-bold">{prompt.label}</h3>
            <p className="text-xs text-text-dim">{prompt.description}{prompt.readsReply && ' The app reads the answer, so keep the output format it asks for.'}</p>
            {override && isOverrideStale(prompt.id, override) && (
                <div className="text-xs text-amber-500">
                    The built-in version has changed since you edited this.
                    <button type="button" className={LINK} onClick={() => onSave({ ...overrides, [prompt.id]: { ...override, baseHash: hashPromptText(prompt.text) } })}>Keep mine</button>
                </div>
            )}
            <textarea ref={area} className={TEXTAREA} rows={16} spellCheck={false} aria-label="Prompt text" value={draft} onChange={e => edit(e.target.value)} />
            {!draft.trim() && <p className="text-xs text-text-dim">Empty: the built-in text is used.</p>}
            {missing.length > 0 && <p className="text-xs text-amber-500">Removed: {list(missing)}. The AI no longer gets that information.</p>}
            {unknown.length > 0 && <p className="text-xs text-amber-500">The app does not fill in {list(unknown)}.</p>}
            <button type="button" className={LINK} disabled={draft === prompt.text} onClick={async () => {
                if (await appConfirm({ title: 'Return to default', body: `Delete your version of "${prompt.label}"?`, confirmLabel: 'Return to default', danger: true })) {
                    setDraft(prompt.text);
                    onSave(withoutOverride(overrides, prompt.id));
                }
            }}><RotateCcw size={14} /> Return to default</button>
            {Object.keys(prompt.placeholders).length > 0 && (
                <div>
                    <p className="text-[10px] text-text-dim uppercase tracking-wider">Filled in by the app. Tap to insert.</p>
                    {Object.entries(prompt.placeholders).map(([name, description]) => (
                        <button key={name} type="button" onClick={() => insert(name)} className="w-full min-h-[44px] py-1 text-left border-b border-border/40 text-xs text-text-dim">
                            <code className="text-terminal">{`{{${name}}}`}</code> {description}
                        </button>
                    ))}
                </div>
            )}
            {override && <details className="text-xs text-text-dim"><summary className="min-h-[44px] flex items-center">Built-in text</summary><pre className="whitespace-pre-wrap font-mono text-[11px]">{prompt.text}</pre></details>}
        </div>
    );
}
