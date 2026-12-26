import type { LLMProvider } from '../../types';
import { llmCall } from '../../utils/llmCall';

/** One prompt to one model, as code that doesn't care which model sees it. */
export type ModelRequest = { prompt: string } & NonNullable<Parameters<typeof llmCall>[2]>;
export type ModelResponse = { content: string };
export type ModelCall = (request: ModelRequest) => Promise<ModelResponse>;

export function modelCallFor(provider: LLMProvider): ModelCall {
    return async ({ prompt, ...options }) => ({ content: await llmCall(provider, prompt, options) });
}
