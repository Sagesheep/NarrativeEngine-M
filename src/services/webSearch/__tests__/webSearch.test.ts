import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, LLMProvider } from '../../../types';

const llmCall = vi.fn<(provider: unknown, prompt: string, opts: { trackingLabel: string }) => Promise<string>>();
vi.mock('../../../utils/llmCall', () => ({ llmCall: (...a: Parameters<typeof llmCall>) => llmCall(...a) }));
import { findSearchProvider, readHits, runWebSearch } from '../webSearch';

const provider = (id: string, endpoint: string, apiKey = 'k'): LLMProvider => ({ id, label: id, endpoint, apiKey, modelName: 'm' });
const nano = provider('nano', 'https://nano-gpt.com/api/v1');
const fetchMock = vi.fn();
const reply = (data: unknown, status = 200) => new Response(JSON.stringify({ data }), { status });
const hits = [{ title: 'Swords', url: 'https://a.example/x', content: 'A katana weighs 1.2 kg.' }];
const input = (signal = new AbortController().signal) => ({
    request: 'how heavy his sword is', message: 'I lift it.', searchProvider: nano, aiProvider: nano, signal,
    messages: [{ id: '1', role: 'assistant', content: 'Kenji draws a katana.', timestamp: 1 }] as ChatMessage[],
});

beforeEach(() => { vi.stubGlobal('fetch', fetchMock); vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); fetchMock.mockReset(); llmCall.mockReset(); });

describe('findSearchProvider', () => {
    it('needs a NanoGPT endpoint with a key, preferring the active ones', () => {
        const other = provider('other', 'https://openrouter.ai/api/v1');
        const spare = provider('spare', 'https://api.nano-gpt.com/v1');
        expect(findSearchProvider([other, nano], [spare])).toBe(nano);
        expect(findSearchProvider([other, undefined], [provider('x', nano.endpoint, ''), spare])).toBe(spare);
        expect(findSearchProvider([other], [other])).toBeUndefined();
    });
});

describe('readHits', () => {
    it('reads the field names providers use and drops unsafe links', () => {
        expect(readHits({ data: { results: [{ name: 'N', snippet: 's', url: 'javascript:alert(1)' }, { title: 'empty' }, null] } }))
            .toEqual([{ title: 'N', url: '', content: 's' }]);
        expect(readHits({ data: 'text' })).toEqual([]);
        expect(readHits(null)).toEqual([]);
    });
});

describe('runWebSearch', () => {
    it('searches the query the AI wrote from the story, then condenses the hits', async () => {
        llmCall.mockResolvedValueOnce('<think>hm</think>\nQuery: "katana weight kg"').mockResolvedValueOnce('- 1.2 kg');
        fetchMock.mockResolvedValue(reply(hits));
        const result = await runWebSearch(input());
        expect(llmCall.mock.calls[0][1]).toContain('Kenji draws a katana.');
        expect(llmCall.mock.calls[0][1]).toContain('how heavy his sword is');
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://nano-gpt.com/api/web');
        expect(JSON.parse(init.body)).toMatchObject({ query: 'katana weight kg', provider: 'linkup', depth: 'standard' });
        expect(result).toEqual({
            request: 'how heavy his sword is', query: 'katana weight kg', findings: '- 1.2 kg',
            sources: [{ title: 'Swords', url: 'https://a.example/x' }],
        });
    });

    it('still searches when the AI fails', async () => {
        llmCall.mockRejectedValue(new Error('down'));
        fetchMock.mockResolvedValue(reply(hits));
        const result = await runWebSearch(input());
        expect(result.query).toBe('how heavy his sword is');
        expect(result.findings).toContain('A katana weighs 1.2 kg.');
    });

    it('explains a failed or empty search', async () => {
        llmCall.mockResolvedValue('q');
        fetchMock.mockResolvedValueOnce(reply(null, 402));
        await expect(runWebSearch(input())).rejects.toThrow('balance');
        fetchMock.mockResolvedValueOnce(reply([]));
        await expect(runWebSearch(input())).rejects.toThrow('Nothing found');
    });

    it('stops at once, and pays for no search, when stopped during the AI step', async () => {
        const controller = new AbortController();
        llmCall.mockReturnValue(new Promise(() => {}));
        const run = runWebSearch(input(controller.signal));
        controller.abort();
        await expect(run).rejects.toBeDefined();
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
