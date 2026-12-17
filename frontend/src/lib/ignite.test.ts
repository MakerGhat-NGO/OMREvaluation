import { parseQuestions, skillMapOf } from '../components/ignite/keyDashboard';
import { Batch, Places, Sheet } from './api';
import {
  addSchool, atPlace, batchLabel, batchSteps, batchTitle, belowPassText, blockCompleted, dayText, detailsFromFileName, detailsOf, fillText,
  fillBlanks, guessDetails, igniteOn, lackText, lacksOf, NO_DETAILS, placeKey, schoolKey, schoolsForNew, schoolsOf, schoolsText, scoreOf, submitBlocker,
  suggestionsFor, todayInIndia,
} from './ignite';

// A paper with its gender marked and the session's grade, the way a well-read sheet is.
const sheet = (over: Partial<Sheet>): Sheet => ({
  id: 's', batch_id: 'b', source_name: 'a.jpg', page_no: 1, status: 'ok', error_reason: '', fields: { gender: 'Female' }, answers: {},
  score: 1, needs_review: false, review_reason: '', has_checked_image: true, created_at: '', created_by: '', ...over,
});
const batch = (over: Partial<Batch>): Batch => ({
  id: 'b', test_id: 't', test_name: 'Key', state_id: 's1', state_name: 'Maharashtra', name: 'Batch', created_by: 'a@b.c',
  created_at: '', finished_at: null, status: 'finished', sheet_count: 0, read_count: 0, review_count: 0, error_count: 0,
  average_score: null, max_score: null, district: 'Nashik', block: 'Malegaon', schools: ['ZPPS Sunderpur'], grade: '7',
  students_reached: 5, girls_reached: 1, ...over,
});

test('the feature is off unless the server says it is on', () => {
  expect(igniteOn(null)).toBe(false);
  expect(igniteOn({ signed_in: true, user: {} as never, sheet: { question_count: 50, field_labels: [] } })).toBe(false);
  expect(igniteOn({ signed_in: true, user: {} as never, sheet: { question_count: 50, field_labels: [] }, features: { ignite: true } })).toBe(true);
});

test('a score is worked out the way the server does', () => {
  const key = { answer_key: { q1: 'A', q2: 'B', q3: 'C' }, marks_correct: 4, marks_incorrect: -1, marks_unmarked: 0 };
  expect(scoreOf({ q1: 'A', q2: 'C', q3: '' }, key)).toBe(3);
  expect(scoreOf({ q1: 'A', q2: 'BC', q3: 'C', q4: 'D' }, key)).toBe(7);   // two marks count as wrong; q4 is not in the key
});

test('the name of a scan says the grade, school and block', () => {
  expect(detailsFromFileName('Asha Patil_G7_ZPPS Sunderpur_Malegaon.pdf')).toEqual({ grade: '7', school: 'ZPPS Sunderpur', block: 'Malegaon' });
  expect(detailsFromFileName('Ravi_Grade 8_Janta  Highschool_Niphad.jpg')).toEqual({ grade: '8', school: 'Janta Highschool', block: 'Niphad' });
  expect(detailsFromFileName('class7.pdf')).toBeNull();
  expect(detailsFromFileName('a_b_c.pdf')).toBeNull();
});

test('the grade and block are guessed when most files agree, and every school is offered', () => {
  const names = ['C_G8_ZPPS Kesarwadi_Malegaon.pdf', 'A_G7_ZPPS Sunderpur_Malegaon.pdf', 'B_G7_zpps  sunderpur_Malegaon.pdf'];
  expect(guessDetails(names)).toEqual({ grade: '7', schools: ['ZPPS Sunderpur', 'ZPPS Kesarwadi'], block: 'Malegaon' });
  expect(guessDetails(['A_G7_One_Malegaon.pdf', 'B_G8_Two_Niphad.pdf'])).toEqual({ schools: ['One', 'Two'] });
  expect(guessDetails(['class7.pdf'])).toEqual({});
});

test('a batch is called by its school: one, two, or the first and a count; the name only when no school is known', () => {
  const named = (over: Partial<Batch>) => batch({ name: 'Typed name', block: '', ...over });
  expect(batchTitle(named({ schools: ['ZPPS Sunderpur'] }), true)).toBe('ZPPS Sunderpur');
  expect(batchTitle(named({ schools: ['A', 'B'] }), true)).toBe('A and B');
  expect(batchTitle(named({ schools: ['A', 'B', 'C', 'D'] }), true)).toBe('A and 3 more');
  expect(batchTitle(named({ schools: [] }), true)).toBe('Typed name');
  expect(batchTitle(named({ schools: undefined, school: 'Old School' }), true)).toBe('Old School');   // a server from before the list
  expect(batchTitle(named({ schools: undefined, school: '' }), true)).toBe('Typed name');
  // With IGNITE off the name stays, even when the server still sends the schools it was given.
  expect(batchTitle(named({ schools: ['ZPPS Sunderpur'] }), false)).toBe('Typed name');
  expect(schoolsOf(named({ schools: undefined, school: 'Old School' }))).toEqual(['Old School']);
  // The Check page's list adds the block, so two schools of the same name in two blocks can be told apart.
  expect(batchLabel(named({ schools: ['ZPPS Sunderpur'], block: 'Malegaon' }))).toBe('ZPPS Sunderpur · Malegaon');
  expect(batchLabel(named({ schools: ['ZPPS Sunderpur'], block: '' }))).toBe('ZPPS Sunderpur');
});

test('a batch made for a school has that school first, then any other, each once', () => {
  expect(schoolsForNew('  ZPPS  Sunderpur ', [])).toEqual(['ZPPS Sunderpur']);
  expect(schoolsForNew('ZPPS Sunderpur', ['Hidden High', 'Z.P.P.S. Sunderpur'])).toEqual(['ZPPS Sunderpur', 'Hidden High']);
  expect(schoolsForNew('###', ['Hidden High'])).toEqual(['Hidden High']);
});

test('a school is added once, however it is spelt', () => {
  expect(schoolKey('Z.P.P.S. Sunderpur')).toBe(schoolKey('zpps sunderpur'));
  expect(schoolKey('रामनगर')).not.toBe(schoolKey('रमनगर'));       // a vowel sign makes another name
  const one = addSchool([], '  ZPPS   Sunderpur ');
  expect(one).toEqual(['ZPPS Sunderpur']);
  expect(addSchool(one, 'Z.P.P.S. sunderpur')).toBe(one);
  expect(addSchool(one, '  ')).toBe(one);
  expect(addSchool(one, 'Hidden High')).toEqual(['ZPPS Sunderpur', 'Hidden High']);
  expect(schoolsText(['A', 'B'])).toBe('A and B');
  expect(schoolsText(['A', 'B', 'C'])).toBe('3 schools');
  // A batch from before the list has one school.
  expect(detailsOf(batch({ school: 'Old School', schools: undefined })).schools).toEqual(['Old School']);
  expect(detailsOf(batch({ school: 'A, B', schools: ['A', 'B'] })).schools).toEqual(['A', 'B']);
});

test('suggestions narrow with what is typed', () => {
  const places: Places = {
    places: [
      { state_id: 's1', district: 'Nashik', block: 'Malegaon', school: 'ZPPS Sunderpur' },
      { state_id: 's1', district: 'Nashik', block: 'Niphad', school: 'Janta Highschool' },
      { state_id: 's1', district: 'Sangli', block: 'Miraj', school: 'ZP Miraj' },
      { state_id: 's2', district: 'Cuttack', block: 'Banki', school: 'Banki High' },
    ],
    grades: ['7', '8'],
  };
  expect(suggestionsFor(places, 's1', NO_DETAILS).districts).toEqual(['Nashik', 'Sangli']);
  const typed = suggestionsFor(places, 's1', { ...NO_DETAILS, district: 'nashik ', block: 'Niphad' });
  expect(typed.blocks).toEqual(['Malegaon', 'Niphad']);
  expect(typed.schools).toEqual(['Janta Highschool']);
  expect(suggestionsFor(null, 's1', NO_DETAILS)).toEqual({ districts: [], blocks: [], schools: [], grades: [], divisions: [] });
});

test('a name spelt several ways is suggested once, the way it is spelt most', () => {
  const at = (district: string, block: string) => ({ state_id: 's1', district, block, school: '' });
  const places: Places = {
    places: [at('nashik', 'malegaon'), at('Nashik', 'Malegaon'), at('Nashik ', 'malegaon'), at('Sangli', 'Miraj')],
    grades: [],
  };
  const s = suggestionsFor(places, 's1', NO_DETAILS);
  expect(s.districts).toEqual(['Nashik', 'Sangli']);
  expect(s.blocks).toEqual(['malegaon', 'Miraj']);
});

test('a batch is submitted only when every sheet is settled and it says where it is from', () => {
  expect(submitBlocker(batch({}), [])).toMatch(/no sheets/);
  const sheets = [sheet({}), sheet({ id: 'c', needs_review: true }), sheet({ id: 'e', status: 'error' }),
    sheet({ id: 'o', status: 'error', left_out: true })];
  expect(submitBlocker(batch({}), sheets)).toBe(
    '1 sheet still needs a check and 1 sheet could not be read. Correct them, type them in or leave them out first.');
  expect(submitBlocker(batch({ block: '' }), [sheet({})])).toBe('Add the block of this batch first.');
  expect(submitBlocker(batch({ district: '', block: '' }), [sheet({})])).toBe('Add the district and the block of this batch first.');
  // The fellows type the school (the call on 25 November): Submit waits for it, as the server does.
  expect(submitBlocker(batch({ schools: [] }), [sheet({})])).toBe('Add the school of this batch first.');
  expect(submitBlocker(batch({ schools: undefined, school: 'ZPPS Kesarwadi' }), [sheet({})])).toBe('');
  expect(submitBlocker(batch({}), [sheet({}), sheet({ id: 'o', status: 'error', left_out: true })])).toBe('');
});

test('an activity score below the pass mark is counted, as a warning only', () => {
  const papers = [sheet({ hands_on_score: 2 }), sheet({ id: 'c', hands_on_score: 3 }), sheet({ id: 'd', hands_on_score: null }),
    sheet({ id: 'o', hands_on_score: 1, left_out: true })];
  expect(batchSteps(batch({}), papers, 5, 3).belowPass).toBe(1);        // 2 is below 3; 3 passes; left out does not count
  expect(batchSteps(batch({}), papers, 5, null).belowPass).toBe(0);     // no pass mark set
  expect(batchSteps(batch({}), papers, null, 3).belowPass).toBe(0);     // the key takes no activity score
  const scored = [sheet({ hands_on_score: 1 }), sheet({ id: 'c', hands_on_score: 4 })];
  expect(submitBlocker(batch({ students_reached: 30 }), scored, 5)).toBe('');   // it never holds back Submit
  expect(belowPassText(1)).toBe('1 paper has an activity score below the pass mark');
  expect(belowPassText(2)).toBe('2 papers have an activity score below the pass mark');
});

test('days read as dates', () => {
  expect(dayText('2026-11-02')).toMatch(/2 Nov 2026/);
  expect(dayText(null)).toBe('');
  expect(todayInIndia(new Date('2026-11-09T20:00:00Z'))).toBe('2026-11-10');   // already the 10th in India
});

test('question numbers of a skill', () => {
  expect(parseQuestions('3, 8-10 12', 25)).toEqual([3, 8, 9, 10, 12]);
  expect(parseQuestions('', 25)).toEqual([]);
  expect(parseQuestions('3, x', 25)).toBeNull();
  expect(parseQuestions('26', 25)).toBeNull();
  expect(parseQuestions('9-3', 25)).toBeNull();
});

test('skills become a map of questions, or say what is wrong', () => {
  expect(skillMapOf([{ name: ' Logic ', questions: '1-2' }, { name: 'Data', questions: '4' }, { name: '', questions: '' }], 5))
    .toEqual({ map: { q1: 'Logic', q2: 'Logic', q4: 'Data' } });
  expect(skillMapOf([{ name: 'Logic', questions: '1' }, { name: 'Data', questions: '1' }], 5))
    .toEqual({ problem: 'Question 1 is in two skills: "Logic" and "Data".' });
  expect(skillMapOf([{ name: '', questions: '1' }], 5)).toEqual({ problem: 'Give every skill a name.' });
  expect(skillMapOf([{ name: 'Logic', questions: '' }], 5)).toEqual({ problem: '"Logic" has no questions yet.' });
  expect(skillMapOf([{ name: 'Logic', questions: '1' }, { name: 'logic', questions: '2' }], 5))
    .toHaveProperty('problem');
});

test('Submit waits for every activity score, and for the students who came on every session', () => {
  const two = [sheet({ hands_on_score: 4 }), sheet({ id: 'c', hands_on_score: null })];
  expect(submitBlocker(batch({ students_reached: 40 }), two, 5)).toBe('1 paper has no activity score yet. Type it first.');
  const scored = [sheet({ hands_on_score: 4 }), sheet({ id: 'c', hands_on_score: 0 })];
  expect(submitBlocker(batch({ students_reached: null }), scored, 5)).toBe('Type the total students at the session first.');
  expect(submitBlocker(batch({ students_reached: 1 }), scored, 5)).toBe(
    'The total students at the session (1) cannot be fewer than the papers (2).');
  expect(submitBlocker(batch({ students_reached: 2 }), scored, 5)).toBe('');
  // A key with no activity score still asks for the students who came (the call on 1 December).
  expect(submitBlocker(batch({ students_reached: null }), [sheet({ hands_on_score: null })])).toBe('Type the total students at the session first.');
});

test('each paper needs a school, a grade and, when the key uses them, a roll number; a gender is optional', () => {
  const noGender = sheet({ id: 'g', fields: {} });
  expect(lacksOf(batch({}), noGender)).toEqual({ gender: false, school: false, grade: false, roll: false });
  expect(lacksOf(batch({}), noGender, true).roll).toBe(true);
  expect(lacksOf(batch({}), sheet({ fields: { 'Roll Number': '12' } }), true).roll).toBe(false);
  expect(lacksOf(batch({}), sheet({ status: 'error', fields: {} }), true).roll).toBe(false);   // unread: settled first

  // One school: every paper follows it. Many: each paper needs its own (the scan's name can give it).
  const oneSchool = batch({});
  const manySchools = batch({ schools: ['ZPPS One', 'ZPPS Two'] });
  expect(lacksOf(oneSchool, sheet({})).school).toBe(false);
  expect(lacksOf(manySchools, sheet({})).school).toBe(true);
  expect(lacksOf(manySchools, sheet({ school: 'ZPPS Two' })).school).toBe(false);

  // The grade is the student's own, else the session's.
  expect(lacksOf(batch({ grade: '' }), sheet({})).grade).toBe(true);
  expect(lacksOf(batch({ grade: '' }), sheet({ grade: '6' })).grade).toBe(false);
  expect(lacksOf(batch({ grade: '7' }), sheet({})).grade).toBe(false);

  const papers = [noGender, sheet({ id: 'a' }), sheet({ id: 'o', fields: {}, left_out: true })];
  const steps = batchSteps(manySchools, papers);
  expect(steps).toMatchObject({ noGender: 1, noSchool: 2, noGrade: 0, noRoll: 0, lacking: 2 });   // the one left out is in no count
  expect(lackText(steps)).toBe('2 papers have no school');
  expect(batchSteps(manySchools, papers, null, null, true)).toMatchObject({ noRoll: 2, lacking: 2 });
  expect(lackText(batchSteps(batch({}), [sheet({})]))).toBe('');
  expect(lackText({ noSchool: 1, noGrade: 2, noRoll: 3 })).toBe('1 paper has no school, 2 papers have no grade and 3 papers have no roll number');
  expect(fillText({ noSchool: 0, noGrade: 4, noRoll: 0 })).toBe('type the grade');
  expect(fillText({ noSchool: 2, noGrade: 3, noRoll: 1 })).toBe('pick the school, type the grade or type the roll number');
});

test('Submit waits for the roll numbers, each student once, the school and the grade, in the server\'s order', () => {
  const ok = sheet({});
  // A gender on each paper is optional.
  expect(submitBlocker(batch({}), [ok, sheet({ id: 'n', fields: {} })])).toBe('');
  // With roll numbers used, every paper needs one, asked before the place.
  expect(submitBlocker({ ...batch({}), block: '' }, [ok], null, true)).toBe('1 paper has no roll number yet. Type it on each sheet first.');
  expect(submitBlocker(batch({}), [sheet({ fields: { 'Roll Number': '4' } })], null, true)).toBe('');
  // The same student twice (the server says which papers), until one is left out or they are said to differ.
  const twins = [sheet({ duplicate_of: ['b'] }), sheet({ id: 'b', duplicate_of: ['s'] })];
  expect(submitBlocker({ ...batch({}), block: '' }, twins)).toBe(
    '2 papers look like the same student as another paper (same name and grade). Leave out the extra paper, or say they are different students.');
  expect(submitBlocker(batch({}), [sheet({ duplicate_of: [] }), sheet({ id: 'b', duplicate_of: [] })])).toBe('');
  const many = batch({ schools: ['ZPPS One', 'ZPPS Two'], students_reached: 5 });
  expect(submitBlocker({ ...many, block: '' }, [ok])).toBe('Add the block of this batch first.');
  expect(submitBlocker(many, [ok, sheet({ id: 'b', school: 'ZPPS Two' })]))
    .toBe('1 paper has no school yet. Pick the school of each student first.');
  expect(submitBlocker(many, [sheet({ school: 'ZPPS One' }), sheet({ id: 'b', school: 'ZPPS Two' })])).toBe('');
  expect(submitBlocker(batch({ grade: '' }), [ok]))
    .toBe('1 paper has no grade yet. Type the grade of the session, or of each student.');
  expect(submitBlocker(batch({ grade: '' }), [sheet({ grade: '6' })])).toBe('');
});

test('the girls who completed the assessment: counted when every paper has a gender, else typed', () => {
  // No gender on the papers: the teacher types the girls, not more than the papers.
  const scored = [sheet({ hands_on_score: 4, fields: {} }), sheet({ id: 'c', hands_on_score: 0, fields: {} })];
  expect(batchSteps(batch({ students_reached: 40, girls_reached: null }), scored, 5)).toMatchObject({ girls: 'missing', girlsCounted: null });
  expect(batchSteps(batch({ students_reached: 40, girls_reached: 3 }), scored, 5).girls).toBe('more');
  expect(batchSteps(batch({ students_reached: 40, girls_reached: 2 }), scored, 5).girls).toBe('');
  expect(batchSteps(batch({ students_reached: 40, girls_reached: null }), scored, null).girls).toBe('missing');   // asked of every session
  expect(submitBlocker(batch({ students_reached: 40, girls_reached: null }), scored, 5))
    .toBe('Type how many girls completed the assessment first, or mark the gender on each sheet.');
  expect(submitBlocker(batch({ students_reached: 40, girls_reached: 3 }), scored, 5))
    .toBe('The girls who completed the assessment (3) cannot be more than the papers (2).');
  // The students come first: fewer than the papers is said before the girls.
  expect(submitBlocker(batch({ students_reached: 1, girls_reached: null }), scored, 5)).toMatch(/cannot be fewer than the papers/);
  expect(submitBlocker(batch({ students_reached: 40, girls_reached: 1 }), scored, 5)).toBe('');
  // A gender on every paper (a left out one does not count): counted, whatever was typed.
  const marked = [sheet({ fields: { gender: 'female' } }), sheet({ id: 'm', fields: { gender: 'Male' } }),
    sheet({ id: 'o', fields: {}, left_out: true })];
  expect(batchSteps(batch({ girls_reached: null }), marked)).toMatchObject({ girls: '', girlsCounted: 1 });
  expect(submitBlocker(batch({ girls_reached: 9 }), marked)).toBe('');
});

test('the cluster is part of the details of a batch', () => {
  expect(detailsOf(batch({ cluster: 'Niphad North' })).cluster).toBe('Niphad North');
  expect(detailsOf(batch({})).cluster).toBe('');
  expect(NO_DETAILS.cluster).toBe('');
});

test('a block marked Completed is found whatever the case or spaces', () => {
  const places: Places = {
    places: [{ state_id: 's1', district: 'Nashik', block: 'Chandwad', school: '', status: 'Completed' },
      { state_id: 's1', district: 'Nashik', block: 'Satana', school: '', status: 'In Progress' }],
    grades: [],
  };
  expect(blockCompleted(places, ' nashik', 'CHANDWAD ')).toBe(true);
  expect(blockCompleted(places, 'Nashik', 'Satana')).toBe(false);
  expect(blockCompleted(places, '', 'Chandwad')).toBe(false);
  expect(blockCompleted(null, 'Nashik', 'Chandwad')).toBe(false);
});

test('a place compares as the server compares it, and a blank never counts against a batch', () => {
  const names = { devla: 'Deola' };
  expect(placeKey('  Devla ', names)).toBe('deola');
  expect(placeKey('NANDGAON')).toBe('nandgaon');
  const at = (district: string, block: string) => ({ district, block });
  expect(atPlace(at('Nashik', 'Devla'), at('nashik', 'Deola'), names)).toBe(true);
  expect(atPlace(at('Nashik', 'Devla'), at('Nashik', 'Deola'))).toBe(false);          // no names: another block
  expect(atPlace(at('', ''), at('Nashik', 'Yeola'))).toBe(true);                     // an older batch, no place yet
  expect(atPlace(at('Nashik', 'Malegaon'), at('', ''))).toBe(true);                  // nothing typed yet
  expect(atPlace(at('Nashik', 'Malegaon'), at('Nashik', 'Yeola'))).toBe(false);
  expect(atPlace(at('Pune', ''), at('Nashik', ''))).toBe(false);
});

test('a chosen batch keeps what was typed only where it has nothing', () => {
  const own = { ...NO_DETAILS, district: 'Nashik', grade: '7', schools: ['Lotus Shala'] };
  const typed = { ...NO_DETAILS, district: 'Pune', block: 'Yeola', assessed_on: '2026-11-02', schools: ['Other'] };
  expect(fillBlanks(own, typed)).toEqual({
    district: 'Nashik', block: 'Yeola', cluster: '', grade: '7', assessed_on: '2026-11-02', schools: ['Lotus Shala'],
    division: '',
  });
});
