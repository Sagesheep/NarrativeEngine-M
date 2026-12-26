import type { LLMProvider, ThinkingEffort } from '../types';
import { getQueueForEndpoint, type LLMCallPriority } from '../services/llm/llmRequestQueue';
import { getApiFormat, getChatUrl, buildChatHeaders, buildChatBody, extractContent, thinkingControlFor } from './llmApiHelper';
import { isThinkingControlRejection, markThinkingControlRefused } from './thinkingControl';
import { ensureModelCatalog, ensureOpenRouterServiceTiers } from '../services/llm/modelCatalog';
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { resolveCallTimeout, routeProvider, withStepNote } from '../services/llm/stepRouting';
import { startUtilityCall, type UtilityCallHandle } from '../services/llm/utilityCallTracker';
import { recordCacheUsage } from '../services/llm/cacheTelemetry';
import { noKeepAlive } from './nativeHttp';
import { getBodyMaxTokens, getLearnedOutputCap, parseOutputLimitError, rememberOutputCap, setBodyMaxTokens } from './outputTokenLimit';
import { describeTruncation, planTruncationRetry, readReplyFinish } from './truncatedReply';
import type { LLMUsage } from '../types/llmMessages';

const MAX_RETRIES = 3;
const DEFAULT_RETRY_DELAY_MS = 300;

export type { LLMCallPriority };

export class UtilityTimeoutError extends Error {
    elapsedMs: number;
    label: string;
    constructor(elapsedMs: number, label: string) {
        super(`Utility call "${label}" exceeded deadline (${elapsedMs}ms)`);
        this.name = 'UtilityTimeoutError';
        this.elapsedMs = elapsedMs;
        this.label = label;
    }
}

export async function llmCall(
    defaultProvider: LLMProvider,
    basePrompt: string,
    callOpts?: {
        signal?: AbortSignal;
        maxTokens?: number;
        temperature?: number;
        priority?: LLMCallPriority;
        thinkingEffort?: ThinkingEffort;
        /** Names the step (services/llm/stepRouting.ts), so the player can give it its own model and
         *  time limit. With a time limit, utilityCallTracker also shows a countdown + EXTEND. */
        trackingLabel?: string;
        /** Soft deadline in ms. On expiry, aborts the request and rejects with UtilityTimeoutError. Caller should fall back. */
        timeoutMs?: number;
        /**
         * The deadline a retry gets, counted from when it starts, after a reply was cut
         * off by its token budget (a model that reasoned past `maxTokens`). Missing means
         * a fresh `timeoutMs`, so the retry is not cancelled by what the first try used up.
         */
        retryTimeoutMs?: number;
    }
): Promise<string> {
    const provider = routeProvider(callOpts?.trackingLabel, defaultProvider);
    const prompt = withStepNote(callOpts?.trackingLabel, basePrompt);
    const timeoutMs = resolveCallTimeout(callOpts?.trackingLabel, callOpts?.timeoutMs);
    const opts = timeoutMs === callOpts?.timeoutMs ? callOpts : { ...callOpts, timeoutMs, retryTimeoutMs: undefined };
    if (!opts?.trackingLabel || !opts?.timeoutMs) {
        return runInner(provider, prompt, opts, opts?.trackingLabel ?? 'utility');
    }

    // Own controller so a timeout cancels the request instead of leaving it
    // running (and billed) after the caller has moved on. The caller's signal
    // still cancels it too.
    const controller = new AbortController();
    const callerSignal = opts.signal;
    const onCallerAbort = () => controller.abort(callerSignal?.reason);
    if (callerSignal?.aborted) controller.abort(callerSignal.reason);
    else callerSignal?.addEventListener('abort', onCallerAbort, { once: true });

    const label = opts.trackingLabel;
    const handle = startUtilityCall(label, provider.modelName || provider.endpoint, opts.timeoutMs);
    const startedAt = Date.now();

    const retryMs = opts.retryTimeoutMs ?? opts.timeoutMs;
    const inner = runInner(provider, prompt, { ...opts, signal: controller.signal }, label, handle, () => handle.resetDeadline(retryMs));
    // After a timeout the aborted request rejects with nobody awaiting it.
    inner.catch(() => {});

    try {
        const result = await Promise.race([
            inner.then(v => ({ kind: 'ok' as const, value: v })),
            handle.deadlinePromise.then(() => ({ kind: 'timeout' as const })),
        ]);

        if (result.kind === 'timeout') {
            handle.settleError('timeout');
            controller.abort();
            throw new UtilityTimeoutError(Date.now() - startedAt, label);
        }

        handle.settleSuccess();
        return result.value;
    } catch (e) {
        // If inner threw before deadline, record it.
        if (!(e instanceof UtilityTimeoutError)) {
            const msg = e instanceof Error ? e.message : String(e);
            handle.settleError(controller.signal.aborted ? 'aborted' : 'error', msg);
        }
        throw e;
    } finally {
        callerSignal?.removeEventListener('abort', onCallerAbort);
    }
}

/** One HTTP reply, whichever transport carried it. */
type Reply = { status: number; data?: unknown; errText: string; retryAfter?: string | null };

async function runInner(
    provider: LLMProvider,
    prompt: string,
    opts?: {
        signal?: AbortSignal;
        maxTokens?: number;
        temperature?: number;
        priority?: LLMCallPriority;
        thinkingEffort?: ThinkingEffort;
        timeoutMs?: number;
    },
    telemetryLabel = 'utility',
    call?: UtilityCallHandle,
    /** Called as a cut-off reply is retried, to give the retry its own deadline. */
    onTruncationRetry?: () => void,
): Promise<string> {
    const url = getChatUrl(provider);
    const headers = buildChatHeaders(provider);
    const format = getApiFormat(provider);
    const resolvedEffort = opts?.thinkingEffort !== undefined ? opts.thinkingEffort : provider.thinkingEffort;
    const modelName = provider.modelName;

    await ensureModelCatalog(provider.endpoint);
    if (provider.serviceTier) await ensureOpenRouterServiceTiers(provider.endpoint, provider.modelName);

    // What the next request asks for. A truncation retry raises the budget and may
    // lower the effort; an output cap the provider named always wins.
    let requestedMax = opts?.maxTokens;
    let sentEffort = resolvedEffort;
    let minMax: number | undefined;
    const makeBody = () => {
        const b = buildChatBody(
            provider,
            [{ role: 'user', content: prompt }],
            { stream: false, max_tokens: requestedMax, thinkingEffort: sentEffort }
        );
        if (opts?.temperature !== undefined) b.temperature = opts.temperature;
        // buildChatBody may add a thinking reserve on top; never go below a retry's plan.
        if (minMax !== undefined) {
            const built = getBodyMaxTokens(b);
            if (built === undefined) b.max_tokens = minMax;
            else if (built < minMax) setBodyMaxTokens(b, minMax);
        }
        const cap = getLearnedOutputCap(provider.endpoint, modelName);
        const sent = getBodyMaxTokens(b);
        if (cap !== undefined && sent !== undefined && sent > cap) setBodyMaxTokens(b, cap);
        return b;
    };
    let body = makeBody();

    const warn = (message: string) => {
        console.warn(`[llmCall] ${telemetryLabel}: ${message}`);
        call?.recordWarning(message);
    };

    // A host that refuses the thinking fields gets the request once more without
    // them; thinkingControl remembers the refusal for the rest of the session.
    let thinkingRetried = false;
    const retryWithoutThinking = (status: number, errText: string): boolean => {
        if (thinkingRetried || !isThinkingControlRejection(status, errText, thinkingControlFor(provider, sentEffort))) return false;
        thinkingRetried = true;
        markThinkingControlRefused(provider);
        console.warn(`[llmCall] ${modelName} refused the thinking setting (${status}); retrying without it`);
        body = makeBody();
        return true;
    };

    let outputLimitRetried = false;
    let truncationRetried = false;

    const priority = opts?.priority ?? 'normal';
    const queue = getQueueForEndpoint(provider.endpoint);
    const isNative = Capacitor.isNativePlatform();

    let requestUrl = url;
    if (format === 'gemini' && provider.apiKey) {
        const sep = requestUrl.includes('?') ? '&' : '?';
        requestUrl = `${requestUrl}${sep}key=${provider.apiKey}`;
    }

    const send = async (): Promise<Reply> => {
        if (isNative) {
            const nativeRes = await CapacitorHttp.post({
                url: requestUrl,
                headers: noKeepAlive(headers),
                data: body,
                readTimeout: Math.max(600000, opts?.timeoutMs ?? 0),
                connectTimeout: 15000,
            });
            const errText = typeof nativeRes.data === 'string' ? nativeRes.data : JSON.stringify(nativeRes.data);
            return { status: nativeRes.status, data: nativeRes.data, errText };
        }
        const res = await fetch(requestUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal: opts?.signal,
        });
        if (!res.ok) return { status: res.status, errText: await res.text(), retryAfter: res.headers.get('Retry-After') };
        return { status: res.status, data: await res.json(), errText: '' };
    };

    // Rate-limit retries are counted on their own: a thinking, output-cap or
    // truncation retry must not use one up.
    let rateLimitAttempt = 0;
    for (;;) {
        await queue.acquireSlot(priority);
        // Cancelled while queued or backing off: don't send it. A native request
        // can't be aborted once sent, so this is the only cancel point there.
        if (opts?.signal?.aborted) {
            queue.releaseSlot();
            throw opts.signal.reason ?? new DOMException('Aborted', 'AbortError');
        }

        let reply: Reply;
        try {
            reply = await send();
        } catch (e) {
            queue.releaseSlot();
            throw e;
        }

        const retryable = reply.status === 429 || reply.status === 503 || reply.status === 529;
        if (retryable) {
            queue.onRateLimitHit();
            queue.releaseSlot();
            if (rateLimitAttempt >= MAX_RETRIES) {
                throw new Error(`LLM API error ${reply.status} (retries exhausted): ${reply.errText} (max_tokens=${getBodyMaxTokens(body) ?? 'default'}, thinkingEffort=${sentEffort ?? 'default'})`);
            }
            const delay = reply.retryAfter ? parseFloat(reply.retryAfter) * 1000 : DEFAULT_RETRY_DELAY_MS;
            console.warn(
                `[LLMQueue] ${isNative ? 'Native ' : ''}${reply.status} (attempt ${rateLimitAttempt + 1}/${MAX_RETRIES + 1}, priority=${priority}). ` +
                `Waiting ${delay}ms then re-queuing for next open slot...`
            );
            await new Promise(resolve => setTimeout(resolve, delay));
            rateLimitAttempt++;
            continue;
        }
        queue.releaseSlot();

        if (reply.status < 200 || reply.status >= 300) {
            if (retryWithoutThinking(reply.status, reply.errText)) continue;
            const sentMax = getBodyMaxTokens(body);
            const limit = !outputLimitRetried && sentMax !== undefined
                ? parseOutputLimitError(reply.status, reply.errText, sentMax)
                : undefined;
            if (limit !== undefined) {
                // The provider named its output cap: retry once at it and remember it.
                outputLimitRetried = true;
                rememberOutputCap(provider.endpoint, modelName, limit);
                body = makeBody();
                warn(`${modelName ?? provider.endpoint} caps output at ${limit} tokens (asked ${sentMax}); retrying at ${limit}.`);
                continue;
            }
            throw new Error(`LLM API error ${reply.status}: ${reply.errText} (max_tokens=${sentMax ?? 'default'}, thinkingEffort=${sentEffort ?? 'default'})`);
        }

        const data = reply.data;
        recordCacheUsage(telemetryLabel, (data as { usage?: LLMUsage } | undefined)?.usage);
        const content = extractContent(data, provider);
        const finish = readReplyFinish(data, format);
        if (!finish.truncated) return content;

        const sentMaxTokens = getBodyMaxTokens(body);
        const plan = truncationRetried ? undefined : planTruncationRetry({
            finish,
            content,
            sentMaxTokens,
            effort: sentEffort,
            ceiling: getLearnedOutputCap(provider.endpoint, modelName),
        });
        const problem = describeTruncation(finish, content, sentMaxTokens);
        if (!plan) {
            warn(truncationRetried ? `${problem}. The retry was cut off too; using what came back.` : `${problem}.`);
            return content;
        }
        // Retry once with more room and, if it reasoned, low effort, instead of
        // handing the caller an empty or half-written answer.
        truncationRetried = true;
        warn(`${problem}. Retrying with max_tokens=${plan.maxTokens}, thinking effort ${plan.thinkingEffort ?? 'default'}.`);
        onTruncationRetry?.();
        requestedMax = plan.maxTokens;
        minMax = plan.maxTokens;
        sentEffort = plan.thinkingEffort;
        body = makeBody();
    }
}
