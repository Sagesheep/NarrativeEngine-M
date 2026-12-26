import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { sendMessage } from '../llmService';
import { extractFullReply } from '../../../utils/llmApiHelper';
import type { LLMProvider } from '../../../types';

vi.mock('@capacitor/core', () => ({
    Capacitor: { isNativePlatform: vi.fn(() => false) },
    CapacitorHttp: { post: vi.fn() },
}));
vi.mock('../modelCatalog', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../modelCatalog')>()),
    ensureModelCatalog: vi.fn(async () => {}),
    ensureOpenRouterServiceTiers: vi.fn(async () => {}),
}));

const provider: LLMProvider = { id: 't', label: 'T', endpoint: 'https://example.test/v1', apiKey: '', modelName: 'm', streamingEnabled: false };
const tools = [{ type: 'function', function: { name: 'roll_dice' } }];
const ask = [{ role: 'user' as const, content: 'hi' }];
const toolReply = {
    choices: [{ message: { content: null, reasoning_content: 'think', tool_calls: [{ id: 't1', function: { name: 'roll_dice', arguments: '{"die":20}' } }] } }],
};
const expectedCall = { id: 't1', name: 'roll_dice', arguments: '{"die":20}' };
const nativeReply = (data: unknown) => ({ status: 200, data, headers: {}, url: '' });

beforeEach(() => vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false));
afterEach(() => {
    vi.unstubAllGlobals();
    vi.mocked(CapacitorHttp.post).mockReset();
});

describe('tool calls in buffered story replies', () => {
    it('reaches onDone over web fetch', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(toolReply), { status: 200 })));
        const onDone = vi.fn(), onChunk = vi.fn();
        await sendMessage(provider, ask, onChunk, onDone, vi.fn(), tools);
        expect(onDone).toHaveBeenCalledWith('', expectedCall, 'think');
        expect(onChunk).not.toHaveBeenCalled();
    });

    it('reaches onDone over native HTTP', async () => {
        vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
        vi.mocked(CapacitorHttp.post).mockResolvedValueOnce(nativeReply(toolReply));
        const onDone = vi.fn();
        await sendMessage(provider, ask, vi.fn(), onDone, vi.fn(), tools);
        expect(onDone).toHaveBeenCalledWith('', expectedCall, 'think');
    });

    it('reaches onDone when a blocked native stream falls back to buffered HTTP', async () => {
        vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
        vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')));
        vi.mocked(CapacitorHttp.post).mockResolvedValueOnce(nativeReply(toolReply));
        const onDone = vi.fn();
        await sendMessage({ ...provider, streamingEnabled: true }, ask, vi.fn(), onDone, vi.fn(), tools);
        expect(onDone).toHaveBeenCalledWith('', expectedCall, 'think');
    });

    it('drops a native reply that arrives after Stop', async () => {
        vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
        const controller = new AbortController();
        vi.mocked(CapacitorHttp.post).mockImplementationOnce(async () => {
            controller.abort();
            return nativeReply(toolReply);
        });
        const onDone = vi.fn(), onError = vi.fn();
        await sendMessage(provider, ask, vi.fn(), onDone, onError, tools, controller);
        expect(onDone).not.toHaveBeenCalled();
        expect(onError).toHaveBeenCalledWith('__ABORT__');
    });

    it('reads a DSML tool call written into the text', async () => {
        const bar = '｜';
        const content = `I look. <${bar}DSML${bar}>function_calls><${bar}DSML${bar}>invoke name="query_campaign_lore"><${bar}DSML${bar}parameter name="query" string="true">the gate</${bar}DSML${bar}parameter>`;
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })));
        const onDone = vi.fn();
        await sendMessage(provider, ask, vi.fn(), onDone, vi.fn(), tools);
        expect(onDone).toHaveBeenCalledWith('I look.', { id: expect.any(String), name: 'query_campaign_lore', arguments: '{"query":"the gate"}' }, undefined);
    });

    it('still returns plain text', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'The gate opens.' } }] }), { status: 200 })));
        const onDone = vi.fn();
        await sendMessage(provider, ask, vi.fn(), onDone, vi.fn(), tools);
        expect(onDone).toHaveBeenCalledWith('The gate opens.', undefined, undefined);
    });
});

describe('extractFullReply', () => {
    it('reads Claude text, thinking and tool_use blocks', () => {
        expect(extractFullReply({ content: [
            { type: 'thinking', thinking: 'hmm' },
            { type: 'text', text: 'Hello' },
            { type: 'tool_use', id: 'c1', name: 'roll', input: { die: 20 } },
        ] }, { ...provider, apiFormat: 'claude' })).toEqual({ text: 'Hello', reasoning: 'hmm', toolCall: { id: 'c1', name: 'roll', arguments: '{"die":20}' } });
    });

    it('reads Gemini parts, keeping thoughts apart', () => {
        const r = extractFullReply({ candidates: [{ content: { parts: [{ text: 'plan', thought: true }, { text: 'A' }, { functionCall: { name: 'roll', args: { die: 6 } } }] } }] },
            { ...provider, apiFormat: 'gemini' });
        expect(r).toMatchObject({ text: 'A', reasoning: 'plan', toolCall: { name: 'roll', arguments: '{"die":6}' } });
    });

    it('gives a tool call without an id one of its own', () => {
        const r = extractFullReply({ choices: [{ message: { tool_calls: [{ function: { name: 'roll', arguments: '{}' } }] } }] }, provider);
        expect(r.toolCall?.id).toBeTruthy();
    });
});
