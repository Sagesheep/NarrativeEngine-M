import { afterEach, expect, it } from 'vitest';
import { setStepControlSources, withStepNote } from '../stepRouting';

afterEach(() => setStepControlSources(() => undefined, () => undefined));

it("adds the player's instructions to their own step only", () => {
    setStepControlSources(() => undefined, () => undefined, () => ({ 'npc-update': 'Write in French.', 'npc-create': '  ' }));
    expect(withStepNote('npc-update', 'PROMPT')).toMatch(/^PROMPT\n\n[\s\S]*\nWrite in French\.$/);
    expect(withStepNote('npc-create', 'PROMPT')).toBe('PROMPT');
    expect(withStepNote('planner', 'PROMPT')).toBe('PROMPT');
    expect(withStepNote(undefined, 'PROMPT')).toBe('PROMPT');
});
