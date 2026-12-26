import { useEffect, useRef, useState } from 'react';
import { Loader2, MessageCircleQuestion, Send, Square, X } from 'lucide-react';
import { useBackHandler } from '../../hooks/useBackHandler';
import { ASK_GM_NOTE_MAX_CHARS, askGm, clampAskGmNote, summarizeAskGm, type AskGmMessage } from '../../services/askGm/askGm';
import { useAppStore } from '../../store/useAppStore';
import { uid } from '../../utils/uid';

const BUTTON = 'min-h-[44px] px-3 rounded border text-xs uppercase tracking-wider disabled:opacity-40';
const INPUT = 'w-full bg-surface border border-border rounded px-3 py-2 text-[16px] md:text-sm text-text-primary outline-none focus:border-terminal';

/** Questions to the GM outside the story. The chat lasts until the app closes; keep this mounted while closed. */
export function AskGmSheet({ open, onClose, campaignId }: { open: boolean; onClose: () => void; campaignId: string }) {
    useBackHandler(open, onClose);
    const storyBusy = useAppStore(s => s.pipelinePhase !== 'idle');
    const armed = useAppStore(s => (s.armedAskGmNote?.campaignId === campaignId ? s.armedAskGmNote.text : null));
    const setArmed = useAppStore(s => s.setArmedAskGmNote);
    const keyboardHeight = useAppStore(s => (s.keyboardVisible ? s.keyboardHeight : 0));
    const uiScale = useAppStore(s => s.settings.uiScale ?? 1);
    const [messages, setMessages] = useState<AskGmMessage[]>([]);
    const [input, setInput] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    /** The note being read over before it goes to the story, or null. */
    const [draft, setDraft] = useState<string | null>(null);
    const abort = useRef<AbortController | null>(null);
    const end = useRef<HTMLDivElement>(null);

    useEffect(() => () => abort.current?.abort(), []);
    useEffect(() => { if (open) end.current?.scrollIntoView({ block: 'end' }); }, [open, messages, draft]);

    const run = async (work: (signal: AbortSignal) => Promise<void>) => {
        const controller = new AbortController();
        abort.current = controller;
        setBusy(true);
        setError('');
        try { await work(controller.signal); }
        catch (e) { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'That did not work.'); }
        finally { setBusy(false); }
    };

    const send = () => {
        const question = input.trim();
        if (!question || busy || storyBusy) return;
        const history = messages;
        const asked: AskGmMessage = { id: uid(), role: 'user', content: question };
        const id = uid();
        const answer = (content: string) => setMessages([...history, asked, { id, role: 'assistant', content }]);
        setInput('');
        answer('');
        void run(async signal => {
            try { answer(await askGm({ question, history, signal, onChunk: answer })); }
            catch (e) {
                // An unanswered question goes back in the box.
                setMessages(history);
                setInput(question);
                throw e;
            }
        });
    };

    if (!open) return null;
    const answered = messages.some(m => m.role === 'assistant' && m.content);

    return (
        <div className="fixed inset-0 z-[120] flex items-end md:items-center justify-center bg-black/60" onClick={onClose}
            style={{ paddingBottom: keyboardHeight ? `calc(${keyboardHeight}px / ${uiScale})` : undefined }}>
            <div role="dialog" aria-label="Ask GM" onClick={e => e.stopPropagation()}
                className="w-full md:max-w-2xl h-[calc(80*var(--app-vh))] max-h-full flex flex-col bg-void-darker border border-border rounded-t-lg md:rounded-lg shadow-2xl">
                <div className="flex items-center gap-2 px-4 border-b border-border">
                    <MessageCircleQuestion size={16} className="text-terminal" />
                    <span className="flex-1 text-xs uppercase tracking-widest text-text-primary">Ask GM</span>
                    <button type="button" aria-label="Close" onClick={onClose} className="touch-btn text-text-dim flex items-center justify-center"><X size={18} /></button>
                </div>

                <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
                    {messages.length === 0 && <p className="text-sm text-text-dim leading-relaxed">Ask about your character, people, places, past events, lore or rules. The story does not move and nobody in it hears you.</p>}
                    {messages.map(m => (
                        <div key={m.id}>
                            <div className="text-[10px] uppercase tracking-wider text-text-dim">{m.role === 'user' ? 'You' : 'GM'}</div>
                            <div className={`text-sm leading-relaxed whitespace-pre-wrap break-words ${m.role === 'user' ? 'text-terminal' : 'text-text-primary'}`}>
                                {m.content || <Loader2 size={16} className="animate-spin mt-1" aria-label="Waiting for the answer" />}
                            </div>
                        </div>
                    ))}
                    {draft !== null && (
                        <div className="border border-terminal/40 rounded p-3 space-y-2">
                            <label className="block text-xs text-text-dim">The GM gets this with your next message:
                                <textarea className={`${INPUT} mt-1`} rows={5} maxLength={ASK_GM_NOTE_MAX_CHARS} value={draft} onChange={e => setDraft(e.target.value)} />
                            </label>
                            <div className="flex gap-2">
                                <button type="button" className={`${BUTTON} flex-1 border-terminal/40 text-terminal`} disabled={!draft.trim()}
                                    onClick={() => { setArmed({ campaignId, text: clampAskGmNote(draft) }); setDraft(null); }}>Use it</button>
                                <button type="button" className={`${BUTTON} border-border text-text-dim`} onClick={() => setDraft(null)}>Cancel</button>
                            </div>
                        </div>
                    )}
                    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
                    <div ref={end} />
                </div>

                <div className="border-t border-border safe-bottom">
                  <div className="px-3 py-2 space-y-2">
                    {armed && draft === null && (
                        <div className="flex items-center gap-2 text-xs text-text-dim">
                            <span className="flex-1">A note goes with your next message.</span>
                            <button type="button" className="min-h-[44px] px-2 text-terminal" onClick={() => setDraft(armed)}>Edit</button>
                            <button type="button" className="min-h-[44px] px-2" onClick={() => setArmed(null)}>Remove</button>
                        </div>
                    )}
                    {answered && !busy && draft === null && !armed && (
                        <button type="button" className={`${BUTTON} w-full border-terminal/40 text-terminal`} disabled={storyBusy}
                            onClick={() => void run(async signal => setDraft(await summarizeAskGm(messages, signal)))}>Pass this to the story</button>
                    )}
                    {storyBusy && <p className="text-xs text-text-dim">Wait for the story reply to finish.</p>}
                    <div className="flex gap-2 items-end">
                        <textarea className={INPUT} rows={2} aria-label="Your question" placeholder="Ask the GM" value={input} onChange={e => setInput(e.target.value)} />
                        <button type="button" aria-label={busy ? 'Stop' : 'Ask'} disabled={!busy && (!input.trim() || storyBusy)} onClick={busy ? () => abort.current?.abort() : send}
                            className="touch-btn text-terminal disabled:opacity-40 flex items-center justify-center">
                            {busy ? <Square size={16} fill="currentColor" /> : <Send size={18} />}
                        </button>
                    </div>
                  </div>
                </div>
            </div>
        </div>
    );
}
