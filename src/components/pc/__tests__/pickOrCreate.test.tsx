import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PCPicker } from '../PCPicker';
import { NPCLedgerModal } from '../../NPCLedgerModal';
import { ConfirmSheet } from '../../ConfirmSheet';
import { useAppStore } from '../../../store/useAppStore';
import type { NPCEntry } from '../../../types';

const npc = (id: string, name: string, over: Partial<NPCEntry> = {}) => ({ id, name, aliases: '', status: 'Alive', ...over }) as NPCEntry;
const original = useAppStore.getState();
const start = (ledger: NPCEntry[], profileName?: string) => {
    useAppStore.setState({
        npcLedger: ledger, activeCampaignId: null,
        context: { ...original.context, characterProfile: { identity: { name: profileName }, activeTraits: [] } },
    });
    render(<><PCPicker onClose={() => {}} /><NPCLedgerModal /><ConfirmSheet /></>);
};
const save = () => fireEvent.click(screen.getByText('Commit Record'));
const players = () => useAppStore.getState().npcLedger.filter(n => n.isPC).map(n => n.name);

beforeEach(() => useAppStore.setState(original, true));
afterEach(() => { cleanup(); useAppStore.setState(original, true); });

describe('Create Character', () => {
    it('takes over an existing canon character and returns to chat', async () => {
        start([npc('b', 'Akihiko Sanada', { canon: true, personality: 'Driven' })]);
        fireEvent.click(screen.getByText('Akihiko Sanada'));
        save();
        await waitFor(() => expect(players()).toEqual(['Akihiko Sanada']));
        const s = useAppStore.getState();
        expect(s.npcLedger[0]).toMatchObject({ canon: true, personality: 'Driven' });
        expect(s.context.characterProfile.identity.name).toBe('Akihiko Sanada');
        expect(s.context.characterProfileActive).toBe(true);
        await waitFor(() => expect(useAppStore.getState().npcLedgerOpen).toBe(false));
        expect(useAppStore.getState().mobileView).toBe('chat');
    });

    it('asks before replacing the current character, and changes nothing on cancel', async () => {
        start([npc('a', 'Makoto', { isPC: true }), npc('b', 'Akihiko Sanada')], 'Makoto');
        fireEvent.click(screen.getAllByText('Akihiko Sanada')[0]);
        save();
        await screen.findByText(/Makoto becomes an NPC again/);
        fireEvent.click(screen.getAllByText('Cancel').at(-1)!);
        await waitFor(() => expect(screen.queryByText(/becomes an NPC again/)).toBeNull());
        expect(players()).toEqual(['Makoto']);
        save();
        fireEvent.click(await screen.findByText('Play as them'));
        await waitFor(() => expect(players()).toEqual(['Akihiko Sanada']));
        expect(useAppStore.getState().context.characterProfile.identity.name).toBe('Akihiko Sanada');
    });

    it('makes a new character, but opens the existing entry when the name is taken', async () => {
        start([npc('b', 'Akihiko Sanada', { personality: 'Driven' })]);
        fireEvent.click(screen.getByText('Make a new character'));
        fireEvent.change(screen.getByPlaceholderText('Subject Name'), { target: { value: 'Akihiko Sanada' } });
        save();
        fireEvent.click(await screen.findByText('Open entry'));
        await screen.findByDisplayValue('Driven');
        expect(useAppStore.getState().npcLedger).toHaveLength(1);
        cleanup();

        start([npc('b', 'Akihiko Sanada')]);
        fireEvent.click(screen.getByText('Make a new character'));
        fireEvent.change(screen.getByPlaceholderText('Subject Name'), { target: { value: 'Ren' } });
        save();
        await waitFor(() => expect(players()).toEqual(['Ren']));
        expect(useAppStore.getState().npcLedger).toHaveLength(2);
    });
});

it('discarding a takeover leaves the entry an ordinary NPC', () => {
    start([npc('b', 'Akihiko Sanada')]);
    fireEvent.click(screen.getByText('Akihiko Sanada'));
    fireEvent.click(screen.getByText('Discard Change'));
    expect(players()).toEqual([]);
    expect(screen.queryByText('Your Character', { selector: '.page-title' })).toBeNull();
});
