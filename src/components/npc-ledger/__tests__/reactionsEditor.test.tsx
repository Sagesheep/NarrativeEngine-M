import { afterEach, describe, expect, it } from 'vitest';
import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { NPCEditForm } from '../NPCEditForm';
import { useAppStore } from '../../../store/useAppStore';
import type { NPCEntry } from '../../../types';

const noop = () => {};
function Harness({ editing = true }: { editing?: boolean }) {
    const [form, setForm] = useState<Partial<NPCEntry>>({ id: 'n1', name: 'Yukari', behavioralTriggers: [{ keyword: 'father', shift: 'Wants the truth' }] });
    return <>
        <NPCEditForm form={form} setForm={setForm} selectedId="n1" isEditing={editing} isAIUpdating={false}
            onEdit={noop} onSave={noop} onCancel={noop} onDelete={noop} onAIUpdate={noop} />
        <output data-testid="t">{JSON.stringify([form.behavioralTriggers, form.triggersReviewed])}</output>
    </>;
}
const state = () => JSON.parse(screen.getByTestId('t').textContent!);
const original = useAppStore.getState();
afterEach(() => useAppStore.setState(original, true));

describe('reactions editor', () => {
    it('edits the situation and marks the reactions as the player\'s own', () => {
        render(<Harness />);
        fireEvent.change(screen.getByPlaceholderText('when someone questions a decision they made'), { target: { value: 'when her father is blamed' } });
        expect(state()).toEqual([[{ keyword: 'father', shift: 'Wants the truth', when: 'when her father is blamed' }], true]);
        fireEvent.click(screen.getByLabelText('Remove reaction 1'));
        expect(state()[0]).toEqual([]);
    });
    it('shows an older reaction by its keyword when not editing', () => {
        render(<Harness editing={false} />);
        expect(screen.queryByText('When')).toBeNull();
        expect(screen.getByDisplayValue('father')).toBeTruthy();
    });
    it('says who picks the reactions on the current settings', () => {
        const endpoint = () => ({ endpoint: 'http://x' }) as never;
        useAppStore.setState({ settings: { ...original.settings, aiTier: 'max' }, getActiveUtilityEndpoint: endpoint });
        const { unmount } = render(<Harness />);
        expect(screen.getByText(/utility AI picks the reactions/)).toBeTruthy();
        unmount();
        useAppStore.setState({ settings: { ...original.settings, aiTier: 'lite' }, getActiveUtilityEndpoint: endpoint });
        render(<Harness />);
        expect(screen.getByText(/No utility AI call picks reactions/)).toBeTruthy();
    });
});
