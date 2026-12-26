/**
 * Runs one `!online` search on NanoGPT (POST /api/web). An AI turns the player's words
 * into a search query using the recent story, then condenses the hits to what the player
 * asked for. If either AI step fails the search still goes on: with the player's own
 * words, or with excerpts of the raw results.
 */
import type { ChatMessage, LLMProvider, WebSearchRecord, WebSearchSource } from '../../types';
import { llmCall } from '../../utils/llmCall';
import { stripThink } from '../../utils/stripThink';
import { thinkingHostOf } from '../../utils/thinkingControl';
import { renderPrompt } from '../prompts/promptRegistry';

const SEARCH_TIMEOUT_MS = 45_000;
const AI_TIMEOUT_MS = 45_000;
const MAX_QUERY_CHARS = 300;
const MAX_RESULTS = 8;
const RESULT_CHARS = 2_500;
const FALLBACK_EXCERPT_CHARS = 450;
const MAX_FINDINGS_CHARS = 3_500;
const STORY_MESSAGES = 4;
const STORY_MESSAGE_CHARS = 700;

type Hit = WebSearchSource & { content: string };

/** The NanoGPT account to search with: the given providers first, then any saved one. */
export function findSearchProvider(preferred: (LLMProvider | undefined)[], all: LLMProvider[]): LLMProvider | undefined {
    return [...preferred, ...all].find((p): p is LLMProvider =>
        !!p?.apiKey?.trim() && thinkingHostOf(p.endpoint ?? '') === 'nanogpt');
}

const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 3).trimEnd()}...`);

/** Rejects as soon as `signal` aborts: a native AI request cannot be cancelled once sent. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        if (signal.aborted) { promise.catch(() => {}); onAbort(); return; }
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    });
}

function storyExcerpt(messages: ChatMessage[]): string {
    return messages
        .filter(m => (m.role === 'user' || m.role === 'assistant') && (m.displayContent || m.content)?.trim())
        .slice(-STORY_MESSAGES)
        .map(m => `${m.role === 'user' ? 'PLAYER' : 'GM'}: ${(m.displayContent || m.content).trim().slice(-STORY_MESSAGE_CHARS)}`)
        .join('\n\n') || '(the story has not started)';
}

/** First line of the AI's answer, without quotes or a "Query:" label. */
function cleanQuery(raw: string): string {
    const line = raw.split('\n').map(l => l.trim()).find(Boolean) ?? '';
    return line.replace(/^(?:search )?query:\s*/i, '').replace(/^["'`]+|["'`]+$/g, '').trim().slice(0, MAX_QUERY_CHARS);
}

function webUrl(value: unknown): string {
    if (typeof value !== 'string') return '';
    try {
        const url = new URL(value);
        return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
    } catch { return ''; }
}

/** The hits in a /api/web reply. Field names differ between search providers. */
export function readHits(reply: unknown): Hit[] {
    const data = (reply as { data?: unknown } | null)?.data;
    const list = Array.isArray(data) ? data : (data as { results?: unknown } | null | undefined)?.results;
    if (!Array.isArray(list)) return [];
    return list.flatMap((item): Hit[] => {
        if (!item || typeof item !== 'object') return [];
        const r = item as Record<string, unknown>;
        const text = (...keys: string[]) => {
            const value = keys.map(k => r[k]).find(v => typeof v === 'string' && v.trim());
            return typeof value === 'string' ? value.trim() : '';
        };
        const content = text('content', 'snippet', 'text', 'description');
        const url = webUrl(r.url);
        return content ? [{ title: clip(text('title', 'name') || url || 'Untitled', 160), url, content }] : [];
    }).slice(0, MAX_RESULTS);
}

async function fetchHits(provider: LLMProvider, query: string, signal: AbortSignal): Promise<Hit[]> {
    const controller = new AbortController();
    const onAbort = () => controller.abort(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(new Error('The web search took too long.')), SEARCH_TIMEOUT_MS);
    try {
        // NanoGPT allows browser requests here, so plain fetch works in the phone app
        // too, and unlike CapacitorHttp it really stops when the player taps Stop.
        const res = await fetch(`${new URL(provider.endpoint.trim()).origin}/api/web`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${provider.apiKey.trim()}` },
            body: JSON.stringify({ query, provider: 'linkup', depth: 'standard', outputType: 'searchResults' }),
            signal: controller.signal,
        });
        if (!res.ok) throw new Error(describeStatus(res.status));
        return readHits(await res.json());
    } catch (e) {
        if (controller.signal.aborted) throw controller.signal.reason ?? e;
        if (e instanceof TypeError) throw new Error('Could not reach NanoGPT. Check your connection.', { cause: e });
        throw e;
    } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
    }
}

function describeStatus(status: number): string {
    if (status === 401 || status === 403) return 'NanoGPT did not accept the API key.';
    if (status === 402) return 'Your NanoGPT balance is too low, or a spending limit was reached.';
    if (status === 429) return 'NanoGPT is limiting requests. Try again in a moment.';
    return `NanoGPT search failed (error ${status}).`;
}

export type WebSearchInput = {
    request: string;
    /** The rest of the player's message, for the AI to judge what they are after. */
    message: string;
    messages: ChatMessage[];
    searchProvider: LLMProvider;
    /** Writes the query and condenses the hits. Without one, the player's words are searched as typed. */
    aiProvider: LLMProvider | undefined;
    signal: AbortSignal;
    onStatus?: (status: string) => void;
};

/** Throws with a message for the player when the search fails or finds nothing. */
export async function runWebSearch(input: WebSearchInput): Promise<WebSearchRecord> {
    const { request, messages, searchProvider, aiProvider, signal, onStatus } = input;

    const ask = async (run: (ai: LLMProvider) => Promise<string>): Promise<string> => {
        if (!aiProvider) return '';
        try {
            return (await stripThink(await abortable(run(aiProvider), signal))).trim();
        } catch (e) {
            if (signal.aborted) throw e;
            console.warn('[WebSearch] AI step failed, continuing without it:', e);
            return '';
        }
    };

    onStatus?.('Working out what to search...');
    const query = cleanQuery(await ask(ai => llmCall(ai, renderPrompt('tools.web-search-query', {
        request, message: input.message || '(none)', story: storyExcerpt(messages),
    }), { trackingLabel: 'web-search-query', timeoutMs: AI_TIMEOUT_MS, maxTokens: 300, priority: 'high', signal })))
        || clip(request, MAX_QUERY_CHARS);

    onStatus?.('Searching the web...');
    const hits = await fetchHits(searchProvider, query, signal);
    if (hits.length === 0) throw new Error(`Nothing found online for "${clip(query, 80)}".`);

    onStatus?.('Reading the results...');
    const results = hits.map((h, i) => `(${i + 1}) ${h.title}\n${clip(h.content, RESULT_CHARS)}`).join('\n\n');
    const digest = await ask(ai => llmCall(ai, renderPrompt('tools.web-search-digest', { request, query, results }), {
        trackingLabel: 'web-search-digest', timeoutMs: AI_TIMEOUT_MS, maxTokens: 1200, priority: 'high', signal,
    }));
    const findings = digest || hits.map(h => `- ${h.title}: ${clip(h.content.replace(/\s+/g, ' '), FALLBACK_EXCERPT_CHARS)}`).join('\n');

    return {
        request, query,
        findings: clip(findings, MAX_FINDINGS_CHARS),
        sources: hits.filter(h => h.url).map(({ title, url }) => ({ title, url })),
    };
}
