import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameContext, NPCEntry } from '../../../types';

const sendMessage = vi.hoisted(() => vi.fn());
const llmCall = vi.hoisted(() => vi.fn());
vi.mock('../../llm/llmService', async importOriginal => ({ ...await importOriginal<object>(), sendMessage }));
vi.mock('../../../utils/llmCall', async importOriginal => ({ ...await importOriginal<object>(), llmCall }));

import { chunkLoreFile } from '../../lore';
import { buildPayload } from '../../payload/payloadBuilder';
import { setStoreAccess } from '../../ports/store';
import { ASK_GM_NOTE_MAX_CHARS, askGm, summarizeAskGm } from '../askGm';

const npc = (id: string, name: string, over: Partial<NPCEntry> = {}) => ({ id, name, aliases: '', status: 'Alive', personality: '', ...over }) as NPCEntry;
const provider = { endpoint: 'https://x', modelName: 'm' };
const store = () => ({
    activeCampaignId: 'c', archiveIndex: [], semanticFacts: [{ id: 'f', subject: 'Rin', predicate: 'owes', object: 'Marta', importance: 5 }], onStageNpcIds: [],
    context: { rulesRaw: '## Swimming\nArmour halves your speed in water.', locationLedger: [], inventoryActive: true, inventory: 'Rope' } as unknown as GameContext,
    npcLedger: [npc('pc', 'Grey', { isPC: true, personality: 'Stubborn.' }), npc('r', 'Rin', { personality: 'Shy.' }), npc('b', 'Bo', { personality: 'Loud.' })],
    loreChunks: chunkLoreFile('## Red Inn\nMarta runs the quiet Red Inn.'),
    messages: [{ id: 'm', role: 'assistant', content: 'Rain falls.', timestamp: 1 }],
    getActiveStoryEndpoint: () => provider, getActiveUtilityEndpoint: () => undefined,
});
const signal = () => new AbortController().signal;
const ask = (question: string, s = signal(), onChunk = vi.fn()) => askGm({ question, history: [], signal: s, onChunk });

let live = store();
beforeEach(() => {
    vi.clearAllMocks();
    live = store();
    setStoreAccess({ getState: () => live as never, setState: () => { throw new Error('Ask GM must not write'); } });
    sendMessage.mockImplementation((_p, _m, _chunk, done) => done('Answer.'));
});

describe('asking', () => {
    it('sends what the question is about, and leaves the campaign as it was', async () => {
        const before = JSON.stringify(live);
        expect(await ask('What does Rin think of the Red Inn, and does armour slow swimming?')).toBe('Answer.');
        const messages = sendMessage.mock.calls[0][1];
        expect(messages.map((m: { role: string }) => m.role)).toEqual(['system', 'user']);
        const text = messages[1].content;
        for (const part of ['Shy.', 'Stubborn.', 'Marta runs the quiet Red Inn', 'Armour halves', 'Rin owes Marta', 'Rope', 'GM: Rain falls.']) expect(text).toContain(part);
        expect(text).not.toContain('Loud.');
        expect(JSON.stringify(live)).toBe(before);
    });

    it('matches names as whole words', async () => {
        await ask('Is Boris a printer?');
        expect(sendMessage.mock.calls[0][1][1].content).not.toMatch(/Loud\.|Shy\./);
    });

    it('stops at once when the player stops it', async () => {
        sendMessage.mockImplementation(() => {});
        const controller = new AbortController();
        const pending = ask('Who is Rin?', controller.signal);
        await vi.waitFor(() => expect(sendMessage).toHaveBeenCalled());
        controller.abort();
        await expect(pending).rejects.toThrow();
        expect(sendMessage.mock.calls[0][6].signal.aborted).toBe(true);
    });

    it('reports a failed or empty answer', async () => {
        sendMessage.mockImplementation((_p, _m, _c, _d, fail) => fail('no credit'));
        await expect(ask('Hi')).rejects.toThrow('no credit');
        sendMessage.mockImplementation((_p, _m, _c, done) => done(' '));
        await expect(ask('Hi')).rejects.toThrow('empty answer');
    });
});

describe('the note for the story', () => {
    it('is short, and falls back to the Story AI', async () => {
        llmCall.mockResolvedValue('word '.repeat(400));
        const note = await summarizeAskGm([{ id: '1', role: 'user', content: 'More rain please' }, { id: '2', role: 'assistant', content: 'Sure.' }], signal());
        expect(note.length).toBeLessThanOrEqual(ASK_GM_NOTE_MAX_CHARS);
        expect(llmCall.mock.calls[0][1]).toContain('PLAYER: More rain please');
    });

    it('rides just before the player message, for that turn only', () => {
        const last = (askGmNote?: string) => String(buildPayload({ settings: { contextLimit: 32000 } as never, context: {} as never, history: [], userMessage: 'I wait.', askGmNote }).messages.at(-1)!.content);
        expect(last('Let it rain.')).toMatch(/Let it rain\.\n\[END GUIDANCE\]\n\nI wait\.$/);
        expect(last()).not.toContain('GUIDANCE');
    });
});
