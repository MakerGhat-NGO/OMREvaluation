import { Sheet } from './api';
import {
  answerKind, checkSummary, countKinds, errorText, isRight, keyText, lettersText, needsAll, problemsOf, sheetKind, sheetTitle,
  sourceLabel, studentName,
} from './sheets';

const sheet = (over: Partial<Sheet> = {}): Sheet => ({
  id: 's1', batch_id: 'b1', source_name: 'class7.pdf', page_no: 2, status: 'ok', error_reason: '',
  fields: { Name: 'RAHUL  DESAI', 'Roll Number': '2302', 'Mobile Number': '9876500012', gender: 'Male' },
  answers: { q1: 'A', q15: 'CD', q20: '' }, score: 38, needs_review: false, review_reason: '',
  has_checked_image: true, created_at: '2026-10-28T10:00:00Z', created_by: 'asha@example.org', ...over,
});

describe('sheet kinds and names', () => {
  test('kind follows status and review flag', () => {
    expect(sheetKind(sheet())).toBe('fine');
    expect(sheetKind(sheet({ needs_review: true }))).toBe('check');
    expect(sheetKind(sheet({ status: 'error' }))).toBe('error');
  });

  test('names are shown in normal capitals, else the roll number, else the file and page', () => {
    expect(studentName(sheet())).toBe('Rahul Desai');
    expect(sheetTitle(sheet())).toBe('Rahul Desai');
    expect(sheetTitle(sheet({ fields: { Name: '', 'Roll Number': '2302' } }))).toBe('Roll 2302');
    expect(sheetTitle(sheet({ fields: { Name: '' } }))).toBe('class7.pdf, page 2');
    expect(sourceLabel(sheet({ source_name: 'IMG_1.jpg', page_no: 1 }))).toBe('IMG_1.jpg');
  });

  test('counts', () => {
    expect(countKinds([sheet(), sheet({ needs_review: true }), sheet({ status: 'error' }), sheet()]))
      .toEqual({ fine: 2, check: 1, error: 1, total: 4 });
  });
});

describe('answers', () => {
  test('answer kinds', () => {
    expect(answerKind('A', 'A')).toBe('right');
    expect(answerKind('B', 'A')).toBe('wrong');
    expect(answerKind('', 'A')).toBe('blank');
    expect(answerKind('CD', 'D')).toBe('multi');
  });

  test('a key can ask for two bubbles, or take either of two', () => {
    // "BC": both must be filled, and nothing else.
    expect(isRight('BC', 'BC')).toBe(true);
    expect(isRight('CB', 'BC')).toBe(true);
    expect(isRight('B', 'BC')).toBe(false);
    expect(isRight('BCD', 'BC')).toBe(false);
    expect(answerKind('BC', 'BC')).toBe('right');
    expect(answerKind('B', 'BC')).toBe('wrong');
    expect(answerKind('BD', 'BC')).toBe('wrong');      // two marks are an answer there, not a slip
    // "B/C": either one alone.
    expect(isRight('B', 'B/C')).toBe(true);
    expect(isRight('C', 'B/C')).toBe(true);
    expect(isRight('D', 'B/C')).toBe(false);
    expect(answerKind('BC', 'B/C')).toBe('multi');     // both filled still counts as wrong
    expect(needsAll('BC')).toBe(true);
    expect(needsAll('B/C')).toBe(false);
    expect(needsAll('B')).toBe(false);
    expect(keyText('B')).toBe('B');
    expect(keyText('B/C')).toBe('B or C');
    expect(keyText('BCD')).toBe('B, C and D together');
  });

  test('two marks are no problem where the key asks for them', () => {
    const s = sheet({ needs_review: false, answers: { q1: 'A', q15: 'CD' } });
    expect(problemsOf(s, 50)).toHaveLength(1);
    expect(problemsOf(s, 50, { q15: 'CD' })).toEqual([]);
    expect(problemsOf(s, 50, { q15: 'C/D' })).toHaveLength(1);
  });

  test('letters in words', () => {
    expect(lettersText('CD')).toBe('C and D');
    expect(lettersText('ACD')).toBe('A, C and D');
    expect(lettersText('B')).toBe('B');
  });
});

describe('problems a teacher should look at', () => {
  test('a light mark is named question by question', () => {
    const p = problemsOf(sheet({ needs_review: true, review_reason: 'light mark read for q14, q21; roll number is blank',
                                 answers: { q14: 'C', q21: 'A' } }), 50);
    expect(p.map(x => x.short)).toEqual(['q14', 'q21', 'roll no.']);
    expect(p[0]).toEqual({ text: 'Question 14: the mark is light and was read as C. Check it on the paper.', boxes: ['q14'], short: 'q14' });
  });

  test('a double-filled question is named and boxed', () => {
    const p = problemsOf(sheet({ needs_review: true, review_reason: 'two bubbles filled for q15' }), 50);
    expect(p).toHaveLength(1);
    expect(p[0].text).toBe('Question 15: C and D are both filled, so it counts as wrong.');
    expect(p[0].boxes).toEqual(['q15']);
    expect(checkSummary(p)).toBe('Check q15');
  });

  test('a double outside a shorter test says so', () => {
    const p = problemsOf(sheet({ needs_review: true, review_reason: 'two bubbles filled for q15' }), 10);
    expect(p[0].text).toContain('not part of this test');
  });

  test('field problems in plain words', () => {
    const p = problemsOf(sheet({
      answers: { q1: 'A' }, needs_review: true,
      review_reason: 'two bubbles filled in a name or number field; roll number is blank',
    }), 25);
    expect(p.map(x => x.short)).toEqual(['name or number', 'roll no.']);
    expect(p[1].boxes).toEqual(['Roll Number']);
    expect(checkSummary(p)).toBe('Check name or number, roll no.');
  });

  test('a double in a name or number column names the field', () => {
    const p = problemsOf(sheet({
      needs_review: true, answers: { q1: 'A' },
      review_reason: 'two bubbles filled in a column of the mobile number; both gender bubbles filled; two bubbles filled in a column of the name',
    }), 25);
    expect(p.map(x => x.short)).toEqual(['mobile no.', 'gender', 'name']);
    expect(p[0].text).toBe('Two bubbles are filled in one column of the mobile number, so a digit may be wrong.');
    expect(p[0].boxes).toEqual(['Mobile Number']);
    expect(p[1].boxes).toEqual(['gender']);
    expect(p[2].text).toBe('Two bubbles are filled in one column of the name, so a letter may be wrong.');
    expect(checkSummary(p)).toBe('Check mobile no., gender and 1 more');
  });

  test('a mobile number with missing digits is flagged', () => {
    const p = problemsOf(sheet({ needs_review: true, answers: { q1: 'A' }, review_reason: 'mobile number has 9 digits, not 10' }), 25);
    expect(p).toEqual([{
      text: 'The mobile number has 9 digits, not 10. A column may have been skipped, or a mark may be stray.',
      boxes: ['Mobile Number'], short: 'mobile no.',
    }]);
    expect(problemsOf(sheet({ needs_review: true, answers: {}, review_reason: 'mobile number has 1 digit, not 10' }), 25)[0].text)
      .toBe('The mobile number has 1 digit, not 10. A column may have been skipped, or a mark may be stray.');
  });

  test('many problems are summarised', () => {
    const p = problemsOf(sheet({
      answers: { q3: 'AB', q4: 'BC', q9: 'DE' }, needs_review: true,
      review_reason: 'two bubbles filled for q3, q4, q9; roll number is blank',
    }), 50);
    expect(checkSummary(p)).toBe('Check q3, q4 and 2 more');
  });

  test('a flagged sheet always says something', () => {
    expect(problemsOf(sheet({ answers: {}, needs_review: true, review_reason: '' }), 50)).toHaveLength(1);
    expect(problemsOf(sheet({ status: 'error' }), 50)).toEqual([]);
  });
});

test('why a sheet could not be read', () => {
  expect(errorText('corner targets not found: check that all four corners are in the scan')).toMatch(/four corner circles/);
  expect(errorText('could not read bubbles: boom')).toMatch(/could not be read/);
  expect(errorText('')).toBe('The sheet could not be read.');
});
