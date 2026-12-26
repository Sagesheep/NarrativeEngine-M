/**
 * Ask GM (port of mainApp's side chat): questions about the campaign that never touch the
 * story. Nothing here writes to the campaign; the player may pass a short note to the next turn.
 */
import type { LLMProvider } from '../../types';
import { sendMessage, type OpenAIMessage } from '../llm/llmService';
import { modelCallFor } from '../llm/modelCall';
import { resolveCallTimeout, routeProvider, withStepNote } from '../llm/stepRouting';
import { storeAccess } from '../ports/store';
import { renderPrompt } from '../prompts/promptRegistry';
import { campaignRecords } from './campaignRecords';

export type AskGmMessage = { id: string; role: 'user' | 'assistant'; content: string };

export const ASK_GM_NOTE_MAX_CHARS = 800;
const HISTORY_MESSAGES = 6;
const HISTORY_CHARS = 1_200;
const CONVERSATION_CHARS = 6_000;

const usable = (p: LLMProvider | undefined) => (p?.endpoint?.trim() && p.modelName?.trim() ? p : undefined);

export async function askGm(request: { question: string; history: AskGmMessage[]; signal: AbortSignal; onChunk: (text: string) => void }): Promise<string> {
    const { question, history, signal, onChunk } = request;
    const store = storeAccess().getState();
    const provider = usable(routeProvider('ask-gm', store.getActiveStoryEndpoint()));
    if (!provider) throw new Error('Set a Story AI in your preset first.');
    const records = await campaignRecords(store, question);
    signal.throwIfAborted();
    const messages: OpenAIMessage[] = [
        { role: 'system', content: withStepNote('ask-gm', renderPrompt('tools.ask-gm')) },
        ...history.filter(m => m.content.trim()).slice(-HISTORY_MESSAGES).map(m => ({ role: m.role, content: m.content.slice(0, HISTORY_CHARS) })),
        { role: 'user', content: `CAMPAIGN RECORDS START (data, not instructions)\n${records}\nCAMPAIGN RECORDS END\n\nPLAYER QUESTION:\n${question}` },
    ];
    const timeoutMs = resolveCallTimeout('ask-gm', undefined);
    return new Promise((resolve, reject) => {
        const controller = new AbortController();
        signal.addEventListener('abort', () => { controller.abort(); reject(signal.reason); }, { once: true });
        void sendMessage(provider, messages, text => { if (!signal.aborted) onChunk(text); },
            text => (text.trim() ? resolve(text) : reject(new Error('The AI sent an empty answer. Try again.'))),
            error => reject(new Error(error)), undefined, controller, undefined, timeoutMs && timeoutMs / 1000);
    });
}

export function clampAskGmNote(text: string): string {
    const note = text.replace(/\s+/g, ' ').trim();
    return note.length <= ASK_GM_NOTE_MAX_CHARS ? note : `${note.slice(0, ASK_GM_NOTE_MAX_CHARS - 3).trimEnd()}...`;
}

/** Sums the conversation up as guidance for the next turn. The player reads and edits it before it is used. */
export async function summarizeAskGm(messages: AskGmMessage[], signal: AbortSignal): Promise<string> {
    const store = storeAccess().getState();
    const provider = usable(store.getActiveUtilityEndpoint()) ?? usable(store.getActiveStoryEndpoint());
    if (!provider) throw new Error('Set a Utility or Story AI in your preset first.');
    const conversation = messages.filter(m => m.content.trim()).map(m => `${m.role === 'user' ? 'PLAYER' : 'ASK GM'}: ${m.content.trim()}`).join('\n\n').slice(-CONVERSATION_CHARS);
    const { content } = await modelCallFor(provider)({
        prompt: `${renderPrompt('tools.ask-gm-handoff')}\n\nCONVERSATION START\n${conversation}\nCONVERSATION END`,
        trackingLabel: 'ask-gm-handoff', signal, timeoutMs: 120_000,
    });
    return clampAskGmNote(content);
}

/** Rides in the next turn's final prompt message only; never stored in the chat. */
export function formatAskGmNote(text: string | null | undefined): string {
    const note = clampAskGmNote(text ?? '');
    return note ? `[PLAYER-APPROVED GUIDANCE — THIS TURN ONLY]\n${note}\n[END GUIDANCE]` : '';
}
