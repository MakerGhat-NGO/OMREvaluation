import { Test } from '../../lib/api';
import {
  dashboardFrom, dashboardPayload, dashboardProblem, rangesText, rowsOf, sameDashboard, skillCheck, skillMapOf, skillsGap,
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

test('a key starts as it is stored, and a new hands-on challenge starts with 3 of 5', () => {
  expect(dashboardFrom(null)).toMatchObject({ handsOn: false, handsOnMax: '5', handsOnPass: '3', rollOptional: false });
  expect(dashboardFrom({ ...key, hands_on_max: 10, hands_on_pass: 4, roll_optional: true }))
    .toMatchObject({ handsOn: true, handsOnMax: '10', handsOnPass: '4', rollOptional: true });
  // A stored challenge without a pass mark stays without one.
  expect(dashboardFrom({ ...key, hands_on_max: 5, hands_on_pass: null })).toMatchObject({ handsOn: true, handsOnPass: '' });
});

test('boxes that are not used do not make the settings different', () => {
  const same = dashboardFrom(key);
  expect(sameDashboard(same, { ...same, rows: [...same.rows, { name: ' ', questions: '' }] })).toBe(true);
  // The marks of a hands-on challenge that is off are not used.
  expect(sameDashboard(same, { ...same, handsOnMax: '9', handsOnPass: '' })).toBe(true);
  expect(sameDashboard(same, { ...same, handsOn: true })).toBe(false);
  expect(sameDashboard(same, { ...same, rollOptional: true })).toBe(false);
  expect(sameDashboard(same, { ...same, rows: [{ name: 'Logic', questions: '1-3' }, { name: 'Data', questions: '4' }] })).toBe(false);
});

test('says what is wrong, and where', () => {
  const d = dashboardFrom(key);
  expect(dashboardProblem(d, 6)).toBeNull();
  expect(dashboardProblem({ ...d, rows: [{ name: 'Logic', questions: '1-9' }] }, 6))
    .toEqual({ part: 'skills', text: 'The questions of "Logic" must be numbers from 1 to 6, like 3, 8-10, 12.' });
  expect(dashboardProblem({ ...d, handsOn: true, handsOnMax: 'lots' }, 6)?.part).toBe('handsOn');
  expect(dashboardProblem({ ...d, handsOn: true, handsOnMax: '0' }, 6)?.part).toBe('handsOn');
  expect(dashboardProblem({ ...d, handsOn: true, handsOnMax: '5', handsOnPass: '6' }, 6))
    .toEqual({ part: 'handsOn', text: 'The passing marks must be more than 0 and at most 5, or left empty.' });
  // No pass mark is fine, and the marks of a challenge that is off are not looked at.
  expect(dashboardProblem({ ...d, handsOn: true, handsOnMax: '5', handsOnPass: '' }, 6)).toBeNull();
  expect(dashboardProblem({ ...d, handsOn: false, handsOnMax: 'lots' }, 6)).toBeNull();
  expect(skillMapOf([{ name: 'Logic', questions: '1' }, { name: 'logic', questions: '2' }], 6))
    .toEqual({ problem: '"logic" is there twice. Put its questions in one row.' });
});

test('what is sent with the key', () => {
  const d = dashboardFrom(key);
  expect(dashboardPayload({ ...d, handsOn: true, handsOnMax: '5', handsOnPass: '3', rollOptional: true }, 6)).toEqual({
    skill_map: { q1: 'Logic', q2: 'Logic', q3: 'Logic', q4: 'Data', q6: 'Data' },
    hands_on_max: 5, hands_on_pass: 3, roll_optional: true,
  });
  // Challenge off: no marks go, whatever the boxes hold.
  expect(dashboardPayload({ ...d, handsOn: false, handsOnMax: '9' }, 6)).toMatchObject({ hands_on_max: null, hands_on_pass: null });
  expect(dashboardPayload({ ...d, handsOn: true, handsOnMax: '5', handsOnPass: ' ' }, 6)).toMatchObject({ hands_on_max: 5, hands_on_pass: null });
});

test('checks that every question has a skill', () => {
  expect(skillCheck(rowsOf(key), 6)).toEqual({ skills: 2, covered: 5, without: [5] });
  expect(skillCheck(rowsOf({ ...key, skill_map: {} }), 6)).toEqual({ skills: 0, covered: 0, without: [1, 2, 3, 4, 5, 6] });
  // A skill on a question the key no longer has is a problem to fix, not a count.
  expect(skillCheck([{ name: 'Logic', questions: '1-9' }], 6)).toBeNull();
});

test('a stored key says what it lacks for the dashboard', () => {
  expect(skillsGap(key)).toBe('1 question without a skill');
  expect(skillsGap({ ...key, skill_map: {} })).toBe('No skills set for the dashboard');
  expect(skillsGap({ ...key, skill_map: undefined })).toBe('No skills set for the dashboard');
  expect(skillsGap({ ...key, skill_map: { q1: 'A', q2: 'A', q3: 'A', q4: 'A', q5: 'A', q6: 'A' } })).toBe('');
  expect(skillsGap({ ...key, skill_map: { q1: 'A', q2: 'A' } })).toBe('4 questions without a skill');
});
