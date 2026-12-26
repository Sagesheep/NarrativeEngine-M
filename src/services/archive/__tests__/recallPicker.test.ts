import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LLMProvider } from '../../../types';

const llmCall = vi.hoisted(() => vi.fn());
vi.mock('../../../utils/llmCall', () => ({ llmCall }));

import { applyRecallPicks, buildRecallPickerPrompt, parseRecallPicks, PICKER_RETRY_TIMEOUT_MS, runRecallPicker } from '../recallPicker';

const candidates = ['101', '202', '303'].map(sceneId => ({ sceneId, line: `Scene ${sceneId} happened.` }));
const provider = { endpoint: 'https://x', modelName: 'm' } as LLMProvider;

beforeEach(() => llmCall.mockReset());

describe('parseRecallPicks', () => {
    it('maps 1-based numbers to scene ids, best first, without repeats or invalid numbers', () => {
        expect(parseRecallPicks([3, '1', 3, 9, 0, 'x'], candidates)).toEqual(['303', '101']);
    });

    it('caps at five picks', () => {
        const many = Array.from({ length: 8 }, (_, i) => ({ sceneId: String(i), line: 'x' }));
        expect(parseRecallPicks([1, 2, 3, 4, 5, 6, 7], many)).toHaveLength(5);
    });

    it('treats anything but an array as no answer', () => {
        expect(parseRecallPicks({ picks: [1] }, candidates)).toBeNull();
        expect(parseRecallPicks([], candidates)).toEqual([]);
    });
});

describe('applyRecallPicks', () => {
    it('puts picks first, then everything the engine recalled, without repeats', () => {
        expect(applyRecallPicks(['1', '2', '3'], ['3'])).toEqual(['3', '1', '2']);
    });

    it('adds picks from outside the engine list rather than pushing engine hits out', () => {
        expect(applyRecallPicks(['1', '2'], ['9', '8'])).toEqual(['9', '8', '1', '2']);
    });
});

describe('buildRecallPickerPrompt', () => {
    it('numbers the definitions and shows only the end of a long GM reply', () => {
        const prompt = buildRecallPickerPrompt('I open the letter.', `START ${'x'.repeat(3000)} END`, candidates);
        expect(prompt).toContain('[2] Scene 202 happened.');
        expect(prompt).toContain('I open the letter.');
        expect(prompt).toContain('END');
        expect(prompt).not.toContain('START');
    });
});

describe('runRecallPicker', () => {
    const run = () => runRecallPicker({ userMessage: 'q', lastReply: '', candidates, provider });

    it('asks with thinking off, a short limit and a longer one for a cut-off reply', async () => {
        llmCall.mockResolvedValue('[2, 1]');
        expect(await run()).toEqual(['202', '101']);
        expect(llmCall.mock.calls[0][2]).toMatchObject({ thinkingEffort: 'off', trackingLabel: 'recall-picker', timeoutMs: 8000, retryTimeoutMs: PICKER_RETRY_TIMEOUT_MS });
    });

    it('keeps the engine order when the call fails or answers nonsense', async () => {
        llmCall.mockRejectedValueOnce(new Error('timeout'));
        expect(await run()).toBeNull();
        llmCall.mockResolvedValueOnce('no idea');
        expect(await run()).toBeNull();
    });
});
