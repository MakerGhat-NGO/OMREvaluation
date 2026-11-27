// IGNITE: an admin says an answer key's sheets have no roll number.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { api, Test } from '../../lib/api';
import SkillsEditor, { skillsSummary } from './SkillsEditor';

jest.mock('../../lib/api', () => ({
  ...jest.requireActual('../../lib/api'),
  api: { get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), del: jest.fn(), upload: jest.fn() },
}));

const key: Test = {
  id: 't1', name: 'Shakti', question_count: 3, options: 'ABCD', marks_correct: 1, marks_incorrect: 0, marks_unmarked: 0,
  answer_key: { q1: 'A', q2: 'B', q3: 'C' }, created_by: 'a@example.org', created_at: '', archived: false,
  skill_map: { q1: 'Logic', q2: 'Logic', q3: 'Data' }, hands_on_max: null,
};

afterEach(() => jest.resetAllMocks());

test('the roll number box starts as the key has it, and is saved with the rest', async () => {
  (api.put as jest.Mock).mockImplementation(async (_url: string, body: Record<string, unknown>) => ({ ...key, ...body }));
  const saved = jest.fn();
  render(<SkillsEditor test={key} onSaved={saved} onCancel={() => undefined} />);
  const box = screen.getByRole('checkbox', { name: 'The sheets of this test have no roll number' });
  expect(box).not.toBeChecked();
  fireEvent.click(box);
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.put).toHaveBeenCalledWith('/api/tests/t1/ignite', expect.objectContaining({ roll_optional: true })));
  await waitFor(() => expect(saved).toHaveBeenCalledWith(expect.objectContaining({ roll_optional: true })));
});

test('a key with no roll numbers shows the box ticked, and says so under the key', () => {
  render(<SkillsEditor test={{ ...key, roll_optional: true }} onSaved={() => undefined} onCancel={() => undefined} />);
  expect(screen.getByRole('checkbox', { name: 'The sheets of this test have no roll number' })).toBeChecked();
  expect(skillsSummary(key)).toBe('2 skills · no activity score');
  expect(skillsSummary({ ...key, roll_optional: true })).toBe('2 skills · no activity score · no roll numbers');
});
