import { getBodyMaxTokens, setBodyMaxTokens } from './outputTokenLimit';
import type { LLMProvider, ApiFormat, SamplingConfig, ThinkingEffort } from '../types';
import { resolveThinkingControl, thinkingHostOf, type ThinkingControl } from './thinkingControl';
import { uid } from './uid';
import { lookupCatalogModel, lookupServiceTiers } from '../services/llm/modelCatalog';

type AnyProvider = LLMProvider;

export const CLAUDE_BUDGET_MAP: Record<Exclude<ThinkingEffort, 'off'>, number> = {
    low: 2048,
    medium: 8192,
    high: 16384,
    max: 32768,
};

// Headroom for formats whose thinking spend is not a fixed number (OpenAI,
// DeepSeek, Gemini thinkingLevel). Capped at THINKING_CEILING.
const THINKING_RESERVE: Record<ThinkingEffort, number> = {
    off: 0, low: 4096, medium: 8192, high: 16384, max: 32768,
};
const THINKING_CEILING = 8192;

/**
 * Turns an answer budget into the request's token cap. Providers bill thinking
 * against `max_tokens` (Claude rejects a cap at or below `budget_tokens`), so a
 * caller asking for a 200-token answer with thinking on got an empty answer or a
 * 400. `maxTokens` now means answer tokens; thinking is added on top.
 *
 * Claude adds its exact budget. Other formats add a reserve capped at 8192, and
 * never lower what the caller asked for. Thinking off and Ollama are unchanged.
 * Port of mainApp's `withThinkingReserve` (llmApiHelper.ts).
 */
export function withThinkingReserve(
    format: ApiFormat,
    effort: ThinkingEffort | undefined,
    answerTokens: number,
): number {
    if (!effort || effort === 'off' || format === 'ollama') return answerTokens;
    if (format === 'claude') return answerTokens + CLAUDE_BUDGET_MAP[effort];
    return Math.max(answerTokens, Math.min(answerTokens + THINKING_RESERVE[effort], THINKING_CEILING));
}

export function getApiFormat(provider: AnyProvider): ApiFormat {
    return provider.apiFormat || 'openai';
}

/**
 * The thinking fields buildChatBody sends for this provider and effort
 * (`effort` defaults to the provider's own setting). Callers use it to decide
 * whether a refused request is worth sending again without them.
 */
export function thinkingControlFor(provider: AnyProvider, effort?: ThinkingEffort): ThinkingControl {
    const resolved = effort !== undefined ? effort : provider.thinkingEffort;
    return resolveThinkingControl(provider, getApiFormat(provider), resolved, id => lookupCatalogModel(provider.endpoint, id));
}

/**
 * The `service_tier` value for this provider, or undefined to send none.
 * Only NanoGPT and OpenRouter take one from this app. NanoGPT calls priority
 * `fast` (`priority` is its legacy alias); OpenRouter calls it `priority`.
 * Both route a tiered request only to providers that offer the tier. When the
 * host's list says the model does not offer it, nothing is sent and the request
 * runs at the default tier (an OpenRouter flex request would otherwise fail).
 */
export function serviceTierFor(provider: AnyProvider): string | undefined {
    const tier = provider.serviceTier;
    if (!tier || getApiFormat(provider) !== 'openai') return undefined;
    const offered = lookupServiceTiers(provider.endpoint, provider.modelName ?? '');
    if (offered && !offered.includes(tier)) return undefined;
    const host = thinkingHostOf(provider.endpoint);
    if (host === 'nanogpt') return tier === 'priority' ? 'fast' : 'flex';
    if (host === 'openrouter') return tier;
    return undefined;
}

/**
 * NanoGPT's `provider` routing object for this provider, or undefined to let
 * NanoGPT pick. Sent as a soft preference (`order`) so a model the chosen host
 * does not serve, or a host that is down, still answers from another one.
 * NanoGPT bills an explicit choice pay-as-you-go, outside a subscription.
 */
export function upstreamProviderFor(provider: AnyProvider): { order: string[] } | undefined {
    const id = provider.upstreamProvider?.trim();
    if (!id || getApiFormat(provider) !== 'openai' || thinkingHostOf(provider.endpoint) !== 'nanogpt') return undefined;
    return { order: [id] };
}

function isBareHost(url: string): boolean {
    try {
        return new URL(url).pathname.replace(/\/+$/, '') === '';
    } catch {
        const pathPart = url.replace(/^https?:\/\/[^/]+/, '').replace(/\/+$/, '');
        return pathPart === '';
    }
}

export function detectFormatFromEndpoint(endpoint: string): ApiFormat | null {
    try {
        const { hostname } = new URL(endpoint);
        if (hostname.includes('api.anthropic.com')) return 'claude';
        if (hostname.includes('generativelanguage.googleapis.com')) return 'gemini';
        if (/^(localhost|127\.0\.0\.1):11434$/.test(hostname)) return 'ollama';
    } catch { /* invalid URL */ }
    return null;
}

export function getBaseUrl(provider: AnyProvider): string {
    let base = provider.endpoint.replace(/\/+$/, '');
    const format = getApiFormat(provider);
    if ((format === 'openai' || format === 'claude') && isBareHost(base)) {
        base += '/v1';
    }
    return base;
}

export function getChatUrl(provider: AnyProvider, options?: { stream?: boolean }): string {
    const base = getBaseUrl(provider);
    const format = getApiFormat(provider);
    if (format === 'ollama') return `${base}/api/chat`;
    if (format === 'claude') return `${base}/messages`;
    if (format === 'gemini') {
        const stream = options?.stream ?? false;
        const model = provider.modelName;
        return stream
            ? `${base}/models/${model}:streamGenerateContent?alt=sse`
            : `${base}/models/${model}:generateContent`;
    }
    return `${base}/chat/completions`;
}

export function getModelsUrl(provider: AnyProvider): string {
    const base = getBaseUrl(provider);
    const format = getApiFormat(provider);
    if (format === 'ollama') return `${base}/api/tags`;
    if (format === 'gemini') return `${base}/models`;
    if (format === 'claude') return `${base}/models`;
    return `${base}/models`;
}

export function buildChatHeaders(provider: AnyProvider): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const format = getApiFormat(provider);
    if (format === 'claude') {
        if (provider.apiKey) {
            headers['x-api-key'] = provider.apiKey;
            headers['anthropic-version'] = '2023-06-01';
        }
    } else if (format === 'gemini') {
        // Gemini auth goes in URL param, not headers
    } else {
        headers['User-Agent'] = 'Mozilla/5.0 (Linux; Android 10; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
        if (provider.apiKey) {
            headers['Authorization'] = `Bearer ${provider.apiKey}`;
        }
    }
    return headers;
}

type ClaudeSystemBlock = { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } };

function transformClaudeMessages(messages: { role: string; content: string | null; name?: string; tool_calls?: unknown[]; tool_call_id?: string; reasoning_content?: string; cache_control?: { type: 'ephemeral' } }[]): { system?: string | ClaudeSystemBlock[]; messages: { role: string; content: string | unknown[] }[] } {
    const systemBlocks: { text: string; cache_control?: { type: 'ephemeral' } }[] = [];
    const transformed: { role: string; content: string | unknown[] }[] = [];

    for (const m of messages) {
        if (m.role === 'system') {
            systemBlocks.push({ text: m.content || '', ...(m.cache_control ? { cache_control: m.cache_control } : {}) });
            continue;
        }

        if (m.role === 'assistant') {
            const tc = (m as { tool_calls?: { id: string; function: { name: string; arguments: string } }[] }).tool_calls;
            if (tc && tc.length > 0) {
                const content: unknown[] = [];
                if (m.content) content.push({ type: 'text', text: m.content });
                for (const t of tc) {
                    let input: unknown = {};
                    try { input = JSON.parse(t.function.arguments); } catch { input = { _raw: t.function.arguments }; }
                    content.push({ type: 'tool_use', id: t.id, name: t.function.name, input });
                }
                if (m.cache_control) {
                    const lastBlock = content[content.length - 1] as Record<string, unknown>;
                    content[content.length - 1] = { ...lastBlock, cache_control: m.cache_control };
                }
                transformed.push({ role: 'assistant', content });
            } else if (m.cache_control) {
                transformed.push({ role: 'assistant', content: [{ type: 'text', text: m.content || '', cache_control: m.cache_control }] });
            } else {
                transformed.push({ role: 'assistant', content: m.content || '' });
            }
            continue;
        }

        if (m.role === 'tool') {
            transformed.push({
                role: 'user',
                content: [{
                    type: 'tool_result',
                    tool_use_id: (m as { tool_call_id?: string }).tool_call_id || '',
                    content: m.content || '',
                }],
            });
            continue;
        }

        if (m.cache_control) {
            transformed.push({ role: m.role, content: [{ type: 'text', text: m.content || '', cache_control: m.cache_control }] });
        } else {
            transformed.push({ role: m.role, content: m.content || '' });
        }
    }

    const result: { system?: string | ClaudeSystemBlock[]; messages: { role: string; content: string | unknown[] }[] } = { messages: transformed };
    if (systemBlocks.length > 0) {
        const hasCacheControl = systemBlocks.some(b => b.cache_control);
        if (hasCacheControl) {
            result.system = systemBlocks.map(b => ({
                type: 'text' as const,
                text: b.text,
                ...(b.cache_control ? { cache_control: b.cache_control } : {}),
            }));
        } else {
            result.system = systemBlocks.map(b => b.text).join('\n\n');
        }
    }
    return result;
}

function transformGeminiMessages(messages: { role: string; content: string | null; tool_calls?: unknown[]; tool_call_id?: string; name?: string; reasoning_content?: string }[]): { systemInstruction?: { parts: { text: string }[] }; contents: { role: string; parts: unknown[] }[] } {
    const systemParts: string[] = [];
    const contents: { role: string; parts: unknown[] }[] = [];

    for (const m of messages) {
        if (m.role === 'system') {
            systemParts.push(m.content || '');
            continue;
        }

        if (m.role === 'assistant') {
            const tc = (m as { tool_calls?: { id: string; function: { name: string; arguments: string } }[] }).tool_calls;
            const parts: unknown[] = [];
            if (m.content) parts.push({ text: m.content });
            if (tc && tc.length > 0) {
                for (const t of tc) {
                    let args: Record<string, unknown> = {};
                    try { args = JSON.parse(t.function.arguments); } catch { args = { _raw: t.function.arguments }; }
                    parts.push({ functionCall: { name: t.function.name, args } });
                }
            }
            contents.push({ role: 'model', parts });
            continue;
        }

        if (m.role === 'tool') {
            const fName = m.name || '';
            contents.push({
                role: 'function',
                parts: [{ functionResponse: { name: fName, response: { content: m.content || '' } } }],
            });
            continue;
        }

        contents.push({ role: m.role, parts: [{ text: m.content || '' }] });
    }

    const result: { systemInstruction?: { parts: { text: string }[] }; contents: { role: string; parts: unknown[] }[] } = { contents };
    if (systemParts.length > 0) result.systemInstruction = { parts: [{ text: systemParts.join('\n\n') }] };
    return result;
}

function transformGeminiTools(tools: unknown[]): unknown[] {
    const openaiTools = tools as { type: string; function: { name: string; description: string; parameters: unknown } }[];
    const declarations = openaiTools.map(t => ({
        name: t.function.name,
        description: t.function.description,
        parameters: t.function.parameters,
    }));
    return [{ functionDeclarations: declarations }];
}

function transformOllamaMessages(
    messages: { role: string; content: string | null; name?: string; tool_calls?: unknown[]; tool_call_id?: string; reasoning_content?: string }[]
): { role: string; content: string }[] {
    const result: { role: string; content: string }[] = [];
    for (const m of messages) {
        if (m.role === 'tool') {
            result.push({ role: 'user', content: `[Tool Result]\n${m.content || ''}` });
            continue;
        }
        result.push({ role: m.role, content: m.content || '' });
    }
    return result;
}

/** Fields the app reads the reply by; a custom body may not change them. */
const PROTECTED_BODY_FIELDS = new Set(['messages', 'contents', 'stream']);

/** Parses a provider's custom body: its fields, `{}` when blank, or why it is not a JSON object. */
export function parseCustomBody(text: string | undefined): { fields: Record<string, unknown> } | { error: string } {
    if (!text?.trim()) return { fields: {} };
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch (err) {
        return { error: err instanceof Error ? err.message : 'Invalid JSON' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { error: 'Must be a JSON object, like {"top_a": 0.2}' };
    return { fields: parsed as Record<string, unknown> };
}

type ChatBodyMessage = { role: string; content: string | null; name?: string; tool_calls?: unknown[]; tool_call_id?: string; reasoning_content?: string; cache_control?: { type: 'ephemeral' } };
type ChatBodyOptions = { stream?: boolean; max_tokens?: number; temperature?: number; tools?: unknown[]; sampling?: SamplingConfig; thinkingEffort?: ThinkingEffort };

export function buildChatBody(provider: AnyProvider, messages: ChatBodyMessage[], options?: ChatBodyOptions): Record<string, unknown> {
    const body = buildBaseChatBody(provider, messages, options);

    const cap = provider.maxOutputTokens;
    const asked = getBodyMaxTokens(body);
    if (cap && asked !== undefined && asked > cap) {
        setBodyMaxTokens(body, cap);
        // Claude refuses a thinking budget that is not below max_tokens (and one under 1024).
        const thinking = body.thinking as { budget_tokens?: number } | undefined;
        if (thinking?.budget_tokens && thinking.budget_tokens >= cap) {
            if (cap > 2048) thinking.budget_tokens = Math.floor(cap / 2);
            else delete body.thinking;
        }
    }

    const custom = parseCustomBody(provider.customBody);
    if ('error' in custom) {
        console.warn(`[llmApiHelper] Custom body ignored: ${custom.error}`);
        return body;
    }
    for (const [key, value] of Object.entries(custom.fields)) {
        if (PROTECTED_BODY_FIELDS.has(key)) continue;
        if (value === null) delete body[key];
        else body[key] = value;
    }
    return body;
}

function buildBaseChatBody(provider: AnyProvider, messages: ChatBodyMessage[], options?: ChatBodyOptions): Record<string, unknown> {
    const format = getApiFormat(provider);
    const stream = options?.stream ?? false;
    const effort = options?.thinkingEffort !== undefined ? options.thinkingEffort : provider.thinkingEffort;

    if (format === 'claude') {
        const { system, messages: convMessages } = transformClaudeMessages(messages);
        const answerTokens = options?.sampling?.max_tokens ?? options?.max_tokens ?? 16384;
        const body: Record<string, unknown> = {
            model: provider.modelName,
            messages: convMessages,
            max_tokens: withThinkingReserve(format, effort, answerTokens),
            stream,
        };
        if (system) body.system = system;

        if (options?.temperature !== undefined) body.temperature = options.temperature;
        else if (options?.sampling?.temperature !== undefined) body.temperature = options.sampling.temperature;
        if (options?.sampling?.top_p !== undefined) body.top_p = options.sampling.top_p;
        if (options?.sampling?.top_k !== undefined) body.top_k = options.sampling.top_k;

        if (options?.tools && options.tools.length > 0) body.tools = options.tools;

        if (effort && effort !== 'off') {
            body.thinking = { type: 'enabled', budget_tokens: CLAUDE_BUDGET_MAP[effort] };
        }

        return body;
    }

    if (format === 'gemini') {
        const { systemInstruction, contents } = transformGeminiMessages(messages);
        const body: Record<string, unknown> = {
            contents,
        };
        if (systemInstruction) body.systemInstruction = systemInstruction;

        const control = thinkingControlFor(provider, effort);
        const genConfig: Record<string, unknown> = {};
        genConfig.maxOutputTokens = withThinkingReserve(format, control.reserveEffort, options?.sampling?.max_tokens ?? options?.max_tokens ?? 16384);
        if (options?.temperature !== undefined) genConfig.temperature = options.temperature;
        else if (options?.sampling?.temperature !== undefined) genConfig.temperature = options.sampling.temperature;
        if (options?.sampling?.top_p !== undefined) genConfig.topP = options.sampling.top_p;
        if (options?.sampling?.top_k !== undefined) genConfig.topK = options.sampling.top_k;
        if (options?.sampling?.frequency_penalty !== undefined) genConfig.frequencyPenalty = options.sampling.frequency_penalty;
        if (options?.sampling?.presence_penalty !== undefined) genConfig.presencePenalty = options.sampling.presence_penalty;

        Object.assign(genConfig, control.fields);

        body.generationConfig = genConfig;

        if (options?.tools && options.tools.length > 0) {
            body.tools = transformGeminiTools(options.tools);
        }
        return body;
    }

    const isOllama = format === 'ollama';
    const sanitizedMessages = isOllama
        ? transformOllamaMessages(messages)
        : messages.map(({ cache_control: _cache_control, ...rest }) => rest);

    const control = thinkingControlFor(provider, effort);
    const body: Record<string, unknown> = {
        model: control.model ?? provider.modelName,
        messages: sanitizedMessages,
        stream,
    };

    // Ask OpenAI-compatible providers to emit a final usage chunk while streaming
    // (DeepSeek reports prompt-cache hit/miss here). Harmless for servers that
    // ignore it; skipped for Ollama which has its own usage fields.
    if (stream && !isOllama) {
        body.stream_options = { include_usage: true };
    }

    const resolvedMaxTokens = options?.sampling?.max_tokens ?? options?.max_tokens;
    if (resolvedMaxTokens !== undefined) body.max_tokens = withThinkingReserve(format, control.reserveEffort, resolvedMaxTokens);

    if (options?.temperature !== undefined) body.temperature = options.temperature;
    else if (options?.sampling?.temperature !== undefined) body.temperature = options.sampling.temperature;

    if (options?.sampling) {
        const s = options.sampling;
        if (s.top_p !== undefined) body.top_p = s.top_p;
        if (s.top_k !== undefined) body.top_k = s.top_k;
        if (s.min_p !== undefined) body.min_p = s.min_p;
        if (s.frequency_penalty !== undefined) body.frequency_penalty = s.frequency_penalty;
        if (s.presence_penalty !== undefined) body.presence_penalty = s.presence_penalty;
        if (s.repetition_penalty !== undefined) body.repetition_penalty = s.repetition_penalty;
        if (s.dry_multiplier !== undefined) body.dry_multiplier = s.dry_multiplier;
        if (s.dry_base !== undefined) body.dry_base = s.dry_base;
        if (s.dry_allowed_length !== undefined) body.dry_allowed_length = s.dry_allowed_length;
    }

    if (!isOllama && options?.tools && options.tools.length > 0) {
        body.tools = options.tools;
    }

    // Thinking on or off, spelled the way this host reads it (thinkingControl.ts).
    Object.assign(body, control.fields);

    const serviceTier = serviceTierFor(provider);
    if (serviceTier) body.service_tier = serviceTier;

    const upstream = upstreamProviderFor(provider);
    if (upstream) body.provider = upstream;

    return body;
}

export function extractContent(data: unknown, provider: AnyProvider): string {
    const format = getApiFormat(provider);

    if (format === 'ollama') {
        const ollama = data as { message?: { content?: string } };
        return ollama?.message?.content ?? '';
    }

    if (format === 'claude') {
        const claude = data as { content?: { type: string; text?: string }[] };
        const textBlocks = claude?.content?.filter(b => b.type === 'text');
        return textBlocks?.map(b => b.text ?? '').join('') ?? '';
    }

    if (format === 'gemini') {
        const gemini = data as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
        return gemini?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    }

    const openai = data as { choices?: { message?: { content?: string } }[] };
    return openai?.choices?.[0]?.message?.content ?? '';
}

/** A whole (non-streamed) reply: text, reasoning and the first tool call, per format. */
export function extractFullReply(data: unknown, provider: AnyProvider): {
    text: string;
    reasoning: string;
    toolCall?: { id: string; name: string; arguments: string };
} {
    const format = getApiFormat(provider);
    const args = (a: unknown) => (typeof a === 'string' ? a : JSON.stringify(a ?? {}));

    if (format === 'ollama') {
        const m = (data as { message?: { content?: string; thinking?: string; tool_calls?: { function?: { name?: string; arguments?: unknown } }[] } })?.message;
        const tc = m?.tool_calls?.[0]?.function;
        return {
            text: m?.content ?? '',
            reasoning: m?.thinking ?? '',
            toolCall: tc?.name ? { id: uid(), name: tc.name, arguments: args(tc.arguments) } : undefined,
        };
    }

    if (format === 'claude') {
        const blocks = (data as { content?: { type: string; text?: string; thinking?: string; id?: string; name?: string; input?: unknown }[] })?.content ?? [];
        const tool = blocks.find(b => b.type === 'tool_use');
        return {
            text: blocks.filter(b => b.type === 'text').map(b => b.text ?? '').join(''),
            reasoning: blocks.filter(b => b.type === 'thinking').map(b => b.thinking ?? '').join(''),
            toolCall: tool?.name ? { id: tool.id || uid(), name: tool.name, arguments: args(tool.input) } : undefined,
        };
    }

    if (format === 'gemini') {
        const parts = (data as { candidates?: { content?: { parts?: { text?: string; thought?: boolean; functionCall?: { name: string; args: unknown } }[] } }[] })
            ?.candidates?.[0]?.content?.parts ?? [];
        const fc = parts.find(p => p.functionCall)?.functionCall;
        return {
            text: parts.filter(p => !p.thought).map(p => p.text ?? '').join(''),
            reasoning: parts.filter(p => p.thought).map(p => p.text ?? '').join(''),
            toolCall: fc ? { id: `gemini_${Date.now()}`, name: fc.name, arguments: args(fc.args) } : undefined,
        };
    }

    const m = (data as { choices?: { message?: { content?: string | null; reasoning_content?: string; reasoning?: string; tool_calls?: { id?: string; function?: { name?: string; arguments?: unknown } }[] } }[] })
        ?.choices?.[0]?.message;
    const tc = m?.tool_calls?.[0];
    return {
        text: m?.content ?? '',
        reasoning: m?.reasoning_content ?? m?.reasoning ?? '',
        toolCall: tc?.function?.name ? { id: tc.id || uid(), name: tc.function.name, arguments: args(tc.function.arguments) } : undefined,
    };
}

export function extractStreamDelta(data: unknown, provider: AnyProvider): string {
    const format = getApiFormat(provider);

    if (format === 'claude') {
        const claude = data as { type?: string; delta?: { type?: string; text?: string } };
        if (claude.type === 'content_block_delta' && claude.delta?.type === 'text_delta') {
            return claude.delta.text ?? '';
        }
        return '';
    }

    if (format === 'gemini') {
        const gemini = data as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
        return gemini?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    }

    const openai = data as { choices?: { delta?: { content?: string } }[] };
    return openai?.choices?.[0]?.delta?.content ?? '';
}

export function extractStreamToolCall(data: unknown, provider: AnyProvider): { id: string; name: string; arguments: string } | null {
    const format = getApiFormat(provider);

    if (format === 'claude') {
        const claude = data as { type?: string; content_block?: { type?: string; id?: string; name?: string }; delta?: { type?: string; partial_json?: string } };
        if (claude.type === 'content_block_start' && claude.content_block?.type === 'tool_use') {
            return { id: claude.content_block.id || '', name: claude.content_block.name || '', arguments: '' };
        }
        if (claude.type === 'content_block_delta' && claude.delta?.type === 'input_json_delta' && claude.delta.partial_json) {
            return { id: '', name: '', arguments: claude.delta.partial_json };
        }
        return null;
    }

    if (format === 'gemini') {
        const gemini = data as { candidates?: { content?: { parts?: { functionCall?: { name: string; args: Record<string, unknown> } }[] } }[] };
        const fc = gemini?.candidates?.[0]?.content?.parts?.find(p => (p as { functionCall?: unknown }).functionCall);
        if (fc) {
            const fCall = (fc as { functionCall: { name: string; args: Record<string, unknown> } }).functionCall;
            return { id: `gemini_${Date.now()}`, name: fCall.name, arguments: JSON.stringify(fCall.args) };
        }
        return null;
    }

    const openai = data as { choices?: { delta?: { tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[] } }[] };
    const tc = openai?.choices?.[0]?.delta?.tool_calls?.[0];
    if (!tc) return null;
    return { id: tc.id || '', name: tc.function?.name || '', arguments: tc.function?.arguments || '' };
}
