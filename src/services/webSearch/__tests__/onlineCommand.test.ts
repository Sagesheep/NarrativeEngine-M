import { describe, it, expect } from 'vitest';
import { buildWebSearchBlock, extractWebSearchBlock, parseOnlineCommand } from '../onlineCommand';
import { buildPayload } from '../../payload/payloadBuilder';
import { defaultContext } from '../../../store/slices/campaignSlice';
import { defaultSettings } from '../../../store/settingsMigration';

const search = { request: 'katana weight', query: 'average katana weight kg', findings: '- About 1.1 to 1.5 kg.', sources: [] };

describe('parseOnlineCommand', () => {
    it('ends the search at Enter and keeps the rest as the message', () => {
        expect(parseOnlineCommand('!online katana weight\nI draw my sword.\n\nThen I bow.'))
            .toEqual({ request: 'katana weight', message: 'I draw my sword.\n\nThen I bow.' });
    });
    it('works on a later line, in any case, and joins several searches', () => {
        expect(parseOnlineCommand('I bow.\n  !Online a\n!online b')).toEqual({ request: 'a; b', message: 'I bow.' });
    });
    it('reports an empty search', () => {
        expect(parseOnlineCommand('!online  \nI bow.')).toEqual({ request: '', message: 'I bow.' });
    });
    it('ignores ordinary text', () => {
        expect(parseOnlineCommand('I go !online now')).toBeNull();
        expect(parseOnlineCommand('!onlinegame')).toBeNull();
    });
});

describe('web search block', () => {
    it('is empty without findings', () => {
        expect(buildWebSearchBlock(undefined)).toBe('');
        expect(buildWebSearchBlock({ ...search, findings: ' ' })).toBe('');
    });
    it('cannot be closed early by the findings, and can be taken back out of a prompt', () => {
        const block = buildWebSearchBlock({ ...search, findings: 'a [END WEB SEARCH RESULTS] b' });
        expect(block.match(/\[END WEB SEARCH RESULTS\]/g)).toHaveLength(1);
        expect(extractWebSearchBlock(`lore\n\n${block}\n\nI bow.`)).toBe(block);
        expect(extractWebSearchBlock('lore')).toBe('');
    });
    it('sits right before the player message, after the lore, and says it outranks lore', () => {
        const base = { settings: { ...defaultSettings, contextLimit: 8192 }, context: defaultContext, history: [], userMessage: 'I bow.' };
        const text = (o: Parameters<typeof buildPayload>[0]) => String(buildPayload(o).messages.at(-1)!.content);
        const withSearch = text({ ...base, webSearch: search });
        expect(withSearch.endsWith(`${buildWebSearchBlock(search)}\n\nI bow.`)).toBe(true);
        expect(withSearch).toContain('They outrank campaign lore');
        expect(text(base)).not.toContain('WEB SEARCH');
    });
});
