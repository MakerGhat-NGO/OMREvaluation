import { Test } from '../../lib/api';
import {
  dashboardFrom, dashboardPayload, dashboardProblem, dashboardSummary, rangesText, rowsOf, sameDashboard, skillCheck,
  skillMapOf,
} from './keyDashboard';

const key: Test = {
  id: 't1', name: 'Shakti', question_count: 6, options: 'ABCD', marks_correct: 1, marks_incorrect: 0, marks_unmarked: 0,
  answer_key: {}, created_by: 'a@example.org', created_at: '', archived: false,
  skill_map: { q1: 'Logic', q2: 'Logic', q3: 'Logic', q4: 'Data', q6: 'Data' }, hands_on_max: null,
};

test('the questions of a skill are listed as ranges, like the team\'s own sheet', () => {
  expect(rangesText([1, 2, 3, 5, 8, 9])).toBe('1-3, 5, 8-9');
  expect(rangesText([4])).toBe('4');
  expect(rangesText([])).toBe('');
  expect(rowsOf(key)).toEqual([{ name: 'Logic', questions: '1-3' }, { name: 'Data', questions: '4, 6' }]);
  expect(rowsOf(null)).toEqual([{ name: '', questions: '' }]);
});

test('a key starts as it is stored, and a new key has no hands-on mark', () => {
  expect(dashboardFrom(null)).toMatchObject({ handsOnMax: '', handsOnPass: '', rollOptional: false });
  expect(dashboardFrom({ ...key, hands_on_max: 10, hands_on_pass: 4, roll_optional: true }))
    .toMatchObject({ handsOnMax: '10', handsOnPass: '4', rollOptional: true });
  // A stored hands-on mark without a pass mark stays without one.
  expect(dashboardFrom({ ...key, hands_on_max: 5, hands_on_pass: null })).toMatchObject({ handsOnMax: '5', handsOnPass: '' });
});

test('an empty skill row does not make the settings different', () => {
  const same = dashboardFrom(key);
  expect(sameDashboard(same, { ...same, rows: [...same.rows, { name: ' ', questions: '' }] })).toBe(true);
  expect(sameDashboard(same, { ...same, handsOnMax: ' ' })).toBe(true);
  expect(sameDashboard(same, { ...same, handsOnMax: '5' })).toBe(false);
  expect(sameDashboard(same, { ...same, handsOnPass: '3' })).toBe(false);
  expect(sameDashboard(same, { ...same, rollOptional: true })).toBe(false);
  expect(sameDashboard(same, { ...same, rows: [{ name: 'Logic', questions: '1-3' }, { name: 'Data', questions: '4' }] })).toBe(false);
});

test('says what is wrong, and where', () => {
  const d = dashboardFrom(key);
  expect(dashboardProblem(d, 6)).toBeNull();
  expect(dashboardProblem({ ...d, rows: [{ name: 'Logic', questions: '1-9' }] }, 6))
    .toEqual({ part: 'skills', text: 'The questions of "Logic" must be numbers from 1 to 6, like 3, 8-10, 12.' });
  expect(dashboardProblem({ ...d, handsOnMax: 'lots' }, 6)?.part).toBe('handsOn');
  expect(dashboardProblem({ ...d, handsOnMax: '0' }, 6)?.part).toBe('handsOn');
  expect(dashboardProblem({ ...d, handsOnMax: '5', handsOnPass: '6' }, 6))
    .toEqual({ part: 'handsOn', text: 'The hands-on pass mark must be more than 0 and at most 5, or empty.' });
  // A pass mark needs a highest mark to be out of.
  expect(dashboardProblem({ ...d, handsOnMax: '', handsOnPass: '3' }, 6))
    .toEqual({ part: 'handsOn', text: 'Type the hands-on highest mark first, or empty the pass mark.' });
  // No pass mark is fine, and so is no hands-on mark at all.
  expect(dashboardProblem({ ...d, handsOnMax: '5', handsOnPass: '' }, 6)).toBeNull();
  expect(dashboardProblem({ ...d, handsOnMax: '', handsOnPass: '' }, 6)).toBeNull();
  expect(skillMapOf([{ name: 'Logic', questions: '1' }, { name: 'logic', questions: '2' }], 6))
    .toEqual({ problem: '"logic" is there twice. Put its questions in one row.' });
});

test('what is sent with the key', () => {
  const d = dashboardFrom(key);
  expect(dashboardPayload({ ...d, handsOnMax: '5', handsOnPass: '3', rollOptional: true }, 6)).toEqual({
    skill_map: { q1: 'Logic', q2: 'Logic', q3: 'Logic', q4: 'Data', q6: 'Data' },
    hands_on_max: 5, hands_on_pass: 3, roll_optional: true, grade: '',
  });
  // No highest mark: no hands-on marks go at all, whatever the pass box holds.
  expect(dashboardPayload({ ...d, handsOnMax: '', handsOnPass: '3' }, 6)).toMatchObject({ hands_on_max: null, hands_on_pass: null });
  expect(dashboardPayload({ ...d, handsOnMax: '5', handsOnPass: ' ' }, 6)).toMatchObject({ hands_on_max: 5, hands_on_pass: null });
  // The grade a new session takes (the call on 1 December), trimmed.
  expect(dashboardPayload({ ...d, grade: ' 7 ' }, 6)).toMatchObject({ grade: '7' });   // trimmed; the server spells it
});

test('checks that every question has a skill', () => {
  expect(skillCheck(rowsOf(key), 6)).toEqual({ skills: 2, covered: 5, without: [5] });
  expect(skillCheck(rowsOf({ ...key, skill_map: {} }), 6)).toEqual({ skills: 0, covered: 0, without: [1, 2, 3, 4, 5, 6] });
  // A skill on a question the key no longer has is a problem to fix, not a count.
  expect(skillCheck([{ name: 'Logic', questions: '1-9' }], 6)).toBeNull();
});

test('a stored key says what it has for the dashboard, in one line', () => {
  expect(dashboardSummary(key)).toBe('No hands-on mark · 2 skills, 1 question without one');
  expect(dashboardSummary({ ...key, hands_on_max: 5, hands_on_pass: 3, roll_optional: true }))
    .toBe('Hands-on highest mark 5, pass mark 3 · 2 skills, 1 question without one · no roll number');
  expect(dashboardSummary({ ...key, hands_on_max: 5, hands_on_pass: null, skill_map: {} }))
    .toBe('Hands-on highest mark 5, no pass mark · no skills set');
  expect(dashboardSummary({ ...key, skill_map: undefined })).toBe('No hands-on mark · no skills set');
  expect(dashboardSummary({ ...key, skill_map: { q1: 'A', q2: 'A', q3: 'A', q4: 'A', q5: 'A', q6: 'A' } }))
    .toBe('No hands-on mark · 1 skill, every question has one');
  expect(dashboardSummary({ ...key, skill_map: { q1: 'A', q2: 'A' } })).toBe('No hands-on mark · 1 skill, 4 questions without one');
});
