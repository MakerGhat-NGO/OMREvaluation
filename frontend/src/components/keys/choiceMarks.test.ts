// Questions with marks for each choice ("how sure are you": A 4, B 3, C 2, D 1), the call on 17 December.
import { Sheet, Test } from '../../lib/api';
import { maxScoreOf, questionMarks, scoreOf } from '../../lib/ignite';
import { answerCells } from '../sheet/AnswerGrid';
import { bestChoice, checkDraft, draftFrom, missingQuestions, payloadOf, sameDraft, startingMarks } from './answerKey';

const SURE = { A: 4, B: 3, C: 2, D: 1, E: 0 };
const test_ = (over: Partial<Test> = {}): Test => ({
  id: 't1', name: 'Baseline', question_count: 3, options: 'ABCDE', marks_correct: 1, marks_incorrect: 0,
  marks_unmarked: 0, answer_key: { q1: 'B', q2: 'C', q3: 'A' }, created_by: 'asha@example.org',
  created_at: '2026-12-17T10:00:00Z', archived: false, choice_marks: { q3: SURE }, ...over,
});

test('one bubble earns its choice\'s marks; a blank or two bubbles earn nothing', () => {
  const t = test_({ marks_unmarked: 1, marks_incorrect: -1 });
  expect(questionMarks('B', 'q3', t)).toBe(3);
  expect(questionMarks('', 'q3', t)).toBe(0);
  expect(questionMarks('AB', 'q3', t)).toBe(0);
  expect(questionMarks('', 'q1', t)).toBe(1);
  expect(questionMarks('A', 'q1', t)).toBe(-1);
  expect(scoreOf({ q1: 'B', q2: 'A', q3: 'C' }, t)).toBe(1 - 1 + 2);
  expect(maxScoreOf(t)).toBe(1 + 1 + 4);
  expect(maxScoreOf(test_({ choice_marks: undefined }))).toBe(3);
});

test('the answer grid shows the marks a choice earned, never right or wrong', () => {
  const cells = answerCells({ answers: { q1: 'B', q2: 'A', q3: 'B' } } as unknown as Sheet, test_());
  expect(cells.map(c => c.kind)).toEqual(['right', 'wrong', 'scored']);
  expect(cells[2].earned).toBe(3);
  const blank = answerCells({ answers: { q3: '' } } as unknown as Sheet, test_());
  expect(blank[2].kind).toBe('blank');
});

test('a question with marks for each choice needs no right answer, and its best choice is saved as one', () => {
  const d = { ...draftFrom(null, 50), name: 'Baseline', count: 3, answers: { q1: 'A', q2: 'B' },
    choice: { q3: { ...startingMarks('ABCDE'), D: '9' } } };
  expect(missingQuestions(d)).toEqual([]);
  expect(checkDraft(d)).toEqual([]);
  expect(payloadOf(d).answer_key).toEqual({ q1: 'A', q2: 'B', q3: 'D' });
  expect(payloadOf(d).choice_marks).toEqual({ q3: { A: 4, B: 3, C: 2, D: 9, E: 0 } });
  expect(checkDraft({ ...d, choice: { q3: { A: 'lots' } } })[0].kind).toBe('choice');
  // Past the last question: left out.
  expect(payloadOf({ ...d, count: 2 }).choice_marks).toEqual({});
});

test('a stored key comes back with its marks for each choice, as typed text', () => {
  const d = draftFrom(test_(), 50);
  expect(d.choice).toEqual({ q3: { A: '4', B: '3', C: '2', D: '1', E: '0' } });
  expect(sameDraft(d, draftFrom(test_(), 50))).toBe(true);
  expect(sameDraft(d, { ...d, choice: { q3: { ...d.choice.q3, A: '5' } } })).toBe(false);
  expect(bestChoice({ A: '1', B: '3', C: '3' }, 'ABCD')).toBe('B');
  expect(startingMarks('ABCD')).toEqual({ A: '4', B: '3', C: '2', D: '1' });
});
