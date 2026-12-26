import { afterEach, describe, expect, it } from 'vitest';
import { buildPayload } from '../payloadBuilder';
import { defaultPromptText } from '../../prompts/promptCatalog';
import { setPromptOverrideSource } from '../../prompts/promptRegistry';
import { buildNotebookMaintenancePrompt } from '../../turn/sceneNotebookMaintenance';
import type { AiTier, AppSettings, GameContext, NPCEntry } from '../../../types';

const settings = (aiTier: AiTier = 'max') => ({
    presets: [{ id: 'p1', name: 'T', storyAIProviderId: 'v1' }], activePresetId: 'p1', contextLimit: 32000, autoCondenseEnabled: false, aiTier,
    providers: [{ id: 'v1', label: 'T', endpoint: 'http://t', apiKey: '', modelName: 'm' }],
}) as unknown as AppSettings;
const npc = (over: Partial<NPCEntry> = {}) => ({
    id: 'a1', name: 'Mara', aliases: '', appearance: '', faction: '', storyRelevance: '', disposition: '', status: 'Alive', goals: '',
    voice: '', personality: 'wary', exampleOutput: '', affinity: 50, behavioralTriggers: [{ keyword: 'gold', shift: 'goes pale' }], ...over,
}) as NPCEntry;
function send(opts: { tier?: AiTier; ledger?: NPCEntry[]; context?: Partial<GameContext> } = {}) {
    const { messages } = buildPayload({
        settings: settings(opts.tier), context: (opts.context ?? {}) as GameContext, history: [],
        userMessage: 'I show Mara the gold.', npcLedger: opts.ledger, onStageNpcIds: ['a1'],
    });
    return { last: String(messages[messages.length - 1].content), earlier: messages.slice(0, -1).map(m => String(m.content)).join('\n') };
}
afterEach(() => setPromptOverrideSource(() => undefined));

describe('prose style', () => {
    it('is sent every turn with thinking off, after the context and before the player input', () => {
        const { last, earlier } = send();
        expect(last).toContain(defaultPromptText('turn.prose-style'));
        expect(last.indexOf('[PROSE STYLE]')).toBeLessThan(last.indexOf('I show Mara the gold.'));
        expect(earlier).not.toContain('[PROSE STYLE]');
    });
    it('uses the campaign\'s own text', () => {
        setPromptOverrideSource(() => ({ 'turn.prose-style': { text: 'Write like a noir novel.', baseHash: '' } }));
        expect(send().last).toContain('[PROSE STYLE]\nWrite like a noir novel.\n[END PROSE STYLE]');
    });
});

describe('triggers that wait for their rewrite', () => {
    it('are held back, except on Lite, which never rewrites them', () => {
        expect(send({ ledger: [npc()] }).last).not.toContain('goes pale');
        expect(send({ ledger: [npc({ triggersReviewed: true })] }).last).toContain('goes pale');
        expect(send({ tier: 'lite', ledger: [npc()] }).last).toContain('goes pale');
    });
});

describe('scene notebook', () => {
    it('tells the writer notes need not be mentioned, and the keeper to leave description out', () => {
        const { last } = send({ context: { notebookActive: true, notebook: [{ id: 'n', text: 'Room 204', timestamp: 1 }] } });
        expect(last).toContain('hold without being mentioned');
        expect(buildNotebookMaintenancePrompt({ notebook: [], userMessage: '', storyText: '' })).toContain('only description');
    });
});
