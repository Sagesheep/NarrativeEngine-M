import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { migrateSettings } from '../../../store/settingsMigration';
import { useAppStore } from '../../../store/useAppStore';
import { buildChatBody } from '../../../utils/llmApiHelper';
import { AI_STEPS, normalizeCallTimeoutOverrides, normalizeStepRoutes, resolveCallTimeout, routeProvider } from '../stepRouting';
import type { AIPreset, LLMProvider } from '../../../types';

const provider = (id: string, over: Partial<LLMProvider> = {}): LLMProvider => ({
    id, label: id, endpoint: `https://${id}.example/v1`, apiKey: 'k', modelName: id, apiFormat: 'openai', ...over,
});

function load(over: Partial<AIPreset>, callTimeoutOverrides = {}) {
    const preset: AIPreset = {
        id: 'pr', name: 'P', storyAIProviderId: 'big', summarizerAIProviderId: 'small', utilityAIProviderId: '',
        auxiliaryAIProviderId: '', customAI1ProviderId: 'sealer', customAI2ProviderId: '', ...over,
    };
    useAppStore.setState({ settings: migrateSettings({ settings: {
        providers: [provider('big'), provider('small'), provider('sealer')], presets: [preset], activePresetId: 'pr', callTimeoutOverrides,
    } }) });
}

describe('step routing', () => {
    beforeEach(() => load({
        stepRoutes: { 'chapter-seal': 'custom1', 'story-generation': 'summarizer', 'npc-detect': 'custom2' },
        slotThinking: { custom1: 'high' },
    }, { 'chapter-seal': 90 }));

    it("sends a routed step to its slot's model and thinking level", () => {
        const routed = routeProvider('chapter-seal', provider('small'));
        expect(routed.modelName).toBe('sealer');
        expect(routed.thinkingEffort).toBe('high');
        expect(routeProvider('story-generation', provider('big')).modelName).toBe('small');
        expect(routeProvider('chapter-seal', provider('small'))).toBe(routed); // stable reference
    });

    it('leaves unrouted steps, unlabelled calls and empty slots alone', () => {
        const caller = provider('small');
        expect(routeProvider('planner', caller)).toBe(caller);
        expect(routeProvider(undefined, caller)).toBe(caller);
        expect(routeProvider('npc-detect', caller)).toBe(caller);
    });

    it('removing a provider empties the custom slot that used it', () => {
        useAppStore.getState().removeProvider('sealer');
        const caller = provider('small');
        expect(routeProvider('chapter-seal', caller)).toBe(caller);
    });

    it('uses the saved limit for a step, even one the code runs without a limit', () => {
        expect(resolveCallTimeout('chapter-seal', undefined)).toBe(90_000);
        expect(resolveCallTimeout('planner', 45_000)).toBe(45_000);
        expect(resolveCallTimeout(undefined, 5)).toBe(5);
    });

    it('drops bad saved values', () => {
        expect(normalizeStepRoutes({ a: 'custom1', b: 'nope', '': 'story' })).toEqual({ a: 'custom1' });
        expect(normalizeCallTimeoutOverrides({ a: 1.4, b: -1, c: 'x', d: 1e9 })).toEqual({ a: 1, d: 86_400 });
    });

    it('lists every label the code uses', () => {
        const files = readdirSync('src', { recursive: true, encoding: 'utf8' })
            .filter(f => /\.tsx?$/.test(f) && !f.includes('__tests__'));
        const used = files.flatMap(f => [...readFileSync(join('src', f), 'utf8').matchAll(/trackingLabel: '([\w-]+)'/g)].map(m => m[1]));
        const known = new Set(AI_STEPS.map(s => s.label));
        expect(used.length).toBeGreaterThan(20);
        expect(used.filter(l => !known.has(l))).toEqual([]);
    });
});

describe('provider request settings', () => {
    const messages = [{ role: 'user', content: 'hi' }];

    it('survive a save, and keep two setups of one model apart', () => {
        const same = { endpoint: 'https://x.example/v1', modelName: 'm' };
        const s = migrateSettings({ settings: { providers: [provider('a', same), provider('b', { ...same, customBody: '{"top_a":1}', maxOutputTokens: 4000 })], presets: [] } });
        expect(s.providers.map(p => p.id)).toEqual(['a', 'b']);
        expect(s.providers[1]).toMatchObject({ customBody: '{"top_a":1}', maxOutputTokens: 4000 });
    });

    it('merge the custom body last, but never over the messages', () => {
        const body = buildChatBody(provider('a', { customBody: '{"top_a":0.2,"temperature":null,"messages":[],"stream":true}' }), messages, { temperature: 0.7 });
        expect(body).toMatchObject({ top_a: 0.2, stream: false });
        expect(body).not.toHaveProperty('temperature');
        expect(body.messages).toHaveLength(1);
        expect(buildChatBody(provider('a', { customBody: '{"top_a":' }), messages)).not.toHaveProperty('top_a');
    });

    it('cap the reply length and keep a Claude thinking budget below it', () => {
        expect(buildChatBody(provider('a', { maxOutputTokens: 1000 }), messages, { max_tokens: 4000 }).max_tokens).toBe(1000);
        const claude = buildChatBody(provider('c', { apiFormat: 'claude', thinkingEffort: 'max', maxOutputTokens: 8000 }), messages);
        expect(claude.max_tokens).toBe(8000);
        expect((claude.thinking as { budget_tokens: number }).budget_tokens).toBeLessThan(8000);
    });
});
