// IGNITE on the results of a batch: correcting a sheet, hands-on scores and Submit, against a fake API.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from '../components/Toast';
import { api, ApiError, Batch, Me, Sheet, Test } from '../lib/api';
import BatchPage from './BatchPage';
import { batchStep } from './BatchesPage';

jest.mock('../lib/api', () => ({
  ...jest.requireActual('../lib/api'),
  api: { get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), del: jest.fn(), upload: jest.fn() },
}));

const teacher: Me = {
  signed_in: true,
  user: { id: 'u1', email: 'asha@example.org', name: 'Asha', role: 'teacher', status: 'approved', created_at: '', approved_by: null },
  sheet: { question_count: 5, field_labels: [] },
  features: { ignite: true },
};
const key: Test = {
  id: 't1', name: 'Shakti', question_count: 5, options: 'ABCD', marks_correct: 1, marks_incorrect: 0, marks_unmarked: 0,
  answer_key: { q1: 'A', q2: 'B', q3: 'C', q4: 'D', q5: 'A' }, created_by: 'asha@example.org', created_at: '', archived: false,
  skill_map: {}, hands_on_max: 5,
};
const sheet = (id: string, name: string, extra: Partial<Sheet> = {}): Sheet => ({
  id, batch_id: 'b1', source_name: `${name}.jpg`, page_no: 1, status: 'ok', error_reason: '',
  fields: { Name: name, 'Roll Number': '7', 'Mobile Number': '', gender: 'Female' },
  answers: { q1: 'A', q2: 'B', q3: 'C', q4: 'D', q5: 'A' }, score: 5, needs_review: false, review_reason: '',
  has_checked_image: true, created_at: '', created_by: 'asha@example.org', hands_on_score: null, left_out: false, ...extra,
});

let batch: Batch;
let sheets: Sheet[];

beforeAll(() => {
  // A wide screen: the open sheet sits beside the list.
  window.matchMedia = ((query: string) => ({
    matches: true, media: query, addEventListener: () => undefined, removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollIntoView = () => undefined;
});

beforeEach(() => {
  batch = {
    id: 'b1', test_id: 't1', test_name: key.name, state_id: 's1', state_name: 'Maharashtra', name: 'Saykheda 7',
    created_by: 'asha@example.org', created_at: new Date().toISOString(), finished_at: null, status: 'finished',
    sheet_count: 2, read_count: 2, review_count: 1, error_count: 0, average_score: 4, max_score: 5,
    district: 'Nashik', block: 'Niphad', school: 'Janta Highschool', grade: '7', assessed_on: '2026-11-02',
    students_reached: 40, girls_reached: 1, submitted_at: null, submitted_by: '', hands_on_count: 2, hands_on_max: 5,
  };
  sheets = [
    sheet('s1', 'ASHA PATIL', { hands_on_score: 4 }),
    sheet('s2', 'RAVI KALE', { answers: { q1: 'A', q2: 'BC', q3: 'C', q4: 'D', q5: 'A' }, score: 4, needs_review: true,
      review_reason: 'two bubbles filled for q2', hands_on_score: 3 }),
  ];
  (api.get as jest.Mock).mockImplementation(async (url: string) => {
    if (url === '/api/batches/b1') return batch;
    if (url === '/api/batches/b1/sheets') return sheets;
    if (url === '/api/tests/t1') return key;
    if (url.endsWith('/layout')) return new Promise(() => undefined);
    throw new ApiError(404, 'not found');
  });
  // The fake server saves what it is sent, the way the real one does.
  (api.patch as jest.Mock).mockImplementation(async (url: string, body: Record<string, any>) => {
    if (url === '/api/batches/b1') {
      batch = { ...batch, ...body };
      // The real server sends the school that counts for each student: the session's, while it has
      // one school, and none of its own once there are many.
      if (Array.isArray(body.schools)) {
        sheets = sheets.map(s => ({ ...s, school: body.schools.length === 1 ? body.schools[0] : '' }));
      }
      return batch;
    }
    const id = /^\/api\/sheets\/(\w+)$/.exec(url)![1];
    const before = sheets.find(s => s.id === id)!;
    const answers = { ...before.answers, ...(body.answers || {}) };
    const after: Sheet = {
      ...before, answers, fields: { ...before.fields, ...(body.fields || {}) },
      score: Object.keys(key.answer_key).filter(q => answers[q] === key.answer_key[q]).length,
      needs_review: body.confirm ? false : before.needs_review, review_reason: body.confirm ? '' : before.review_reason,
      confirmed_by: body.confirm ? 'asha@example.org' : before.confirmed_by,
      hands_on_score: 'hands_on_score' in body ? body.hands_on_score : before.hands_on_score,
      left_out: 'left_out' in body ? body.left_out : before.left_out,
      school: 'school' in body ? body.school : before.school,
      grade: 'grade' in body ? body.grade : before.grade,
    };
    sheets = sheets.map(s => (s.id === id ? after : s));
    // An answer about the same student twice settles every paper of that student, as on the server.
    if (body.not_duplicate || body.left_out) sheets = sheets.map(s => ({ ...s, duplicate_of: [] }));
    batch = { ...batch, review_count: sheets.filter(s => s.needs_review).length };
    return after;
  });
  (api.post as jest.Mock).mockImplementation(async () => {
    batch = { ...batch, submitted_at: new Date().toISOString(), submitted_by: 'asha@example.org' };
    return batch;
  });
});

afterEach(() => jest.restoreAllMocks());

function renderPage(me: Me = teacher) {
  return render(
    <MemoryRouter initialEntries={['/batches/b1']}>
      <ToastProvider>
        <Routes>
          <Route path="/batches/:id" element={<BatchPage me={me} />} />
        </Routes>
      </ToastProvider>
    </MemoryRouter>,
  );
}

test('switched off, the results look as they always did', async () => {
  renderPage({ ...teacher, features: { ignite: false } });
  await screen.findByRole('heading', { name: 'Saykheda 7' });
  expect(screen.queryByText('Submit this batch')).toBeNull();
  expect(screen.queryByText('Correct this sheet')).toBeNull();
  expect(screen.queryByLabelText(/Hands-on score of/)).toBeNull();
  // None of the IGNITE wording or layout: no steps, no folded details, the download is the main button.
  expect(screen.queryByText('What is left to do')).toBeNull();
  expect(screen.queryByText('More about this sheet')).toBeNull();
  expect(screen.queryByText(/Open it to/)).toBeNull();
  expect(screen.getByRole('link', { name: /Download for Google Sheets/ })).toHaveClass('btn-primary');
});

test('a flagged sheet is corrected, rescored and marked as checked, then the batch is submitted', async () => {
  renderPage();
  await screen.findByRole('heading', { name: 'Janta Highschool' });
  // The flagged sheet is first in the list, so it is the open one.
  const submit = screen.getByRole('button', { name: 'Submit this batch' });
  expect(submit).toBeDisabled();
  expect(screen.getByText(/1 sheet still needs a check/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Correct this sheet' }));
  fireEvent.change(screen.getByLabelText('Roll number'), { target: { value: '12' } });
  fireEvent.click(screen.getByRole('button', { name: /^Question 2:/ }));
  const picker = screen.getByRole('group', { name: 'Answer for question 2' });
  fireEvent.click(within(picker).getByRole('button', { name: 'B' }));
  expect(screen.getByText('Score with these answers: 5 of 5')).toBeInTheDocument();
  // Moving to another sheet is off while the form is open.
  expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Save and mark as checked' }));

  await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/api/sheets/s2',
    { fields: { 'Roll Number': '12' }, answers: { q2: 'B' }, confirm: true }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Submit this batch' })).toBeEnabled());
  expect(screen.getByRole('button', { name: /To check 0/ })).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Submit this batch' }));
  await screen.findByText(/Submitted by you/);
  expect(api.post).toHaveBeenCalledWith('/api/batches/b1/submit');
  // Submitted: a teacher can change nothing more.
  expect(screen.queryByRole('button', { name: 'Correct this sheet' })).toBeNull();
  expect(screen.getByText('This batch was submitted. An admin can open it again.')).toBeInTheDocument();
  expect(screen.queryByLabelText(/Hands-on score of/)).toBeNull();
  // The fellow can still download the results after submitting: the Excel button and the CSV link stay.
  expect(screen.getByRole('link', { name: /Download for Google Sheets/ })).toHaveAttribute('href', '/api/batches/b1/results.xlsx');
  expect(screen.getByRole('link', { name: 'CSV file instead' })).toHaveAttribute('href', '/api/batches/b1/results.csv');
});

test('the steps say what is left to do, in order, and what holds Submit back', async () => {
  batch = { ...batch, district: '', block: '', students_reached: null, hands_on_count: 0 };
  sheets = sheets.map(s => ({ ...s, hands_on_score: null }));
  renderPage();
  await screen.findByRole('heading', { name: 'What is left to do' });
  const titles = screen.getAllByRole('listitem').map(li => li.querySelector('h3')?.textContent).filter(Boolean);
  expect(titles).toEqual([
    'Step 1: Check the flagged sheets', 'Step 2: Type the activity scores',
    'Step 3: Add the district, the block and the total students at the session', 'Step 4: Submit to the admin',
  ]);
  expect(screen.getByText('1 left')).toBeInTheDocument();
  expect(screen.getByText('0 of 2')).toBeInTheDocument();
  expect(screen.getByText(/^2 papers have no activity score yet\./)).toBeInTheDocument();
  expect(screen.getByText('Finish steps 1, 2 and 3 first.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Submit this batch' })).toBeDisabled();
  // The flagged row says what to do with it, and each hands-on box says what it is for.
  expect(screen.getByText(/Open it to confirm or correct\./)).toBeInTheDocument();
  expect(screen.getAllByText('out of 5')).toHaveLength(2);
  // Submit is the main step now, so the download is the quieter button.
  expect(screen.getByRole('link', { name: /Download for Google Sheets/ })).toHaveClass('btn-secondary');

  // The place is typed inside its own step.
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
});

test('with every step done, the list shows ticks and Submit is open', async () => {
  sheets = [sheet('s1', 'ASHA PATIL', { hands_on_score: 4 })];
  batch = { ...batch, sheet_count: 1, review_count: 0, hands_on_count: 1 };
  renderPage();
  await screen.findByRole('heading', { name: 'What is left to do' });
  const titles = screen.getAllByRole('listitem').map(li => li.querySelector('h3')?.textContent).filter(Boolean);
  expect(titles).toEqual([
    'Done: Check the flagged sheets', 'Done: Type the activity scores', 'Done: Where the test was taken',
    'Step 4: Submit to the admin',
  ]);
  expect(screen.getByText(/Nashik · Niphad/)).toBeInTheDocument();
  expect(screen.getByText(/^Everything is ready\./)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Submit this batch' })).toBeEnabled();
});

test('the sheet panel shows the student under the picture and keeps the rest folded', async () => {
  renderPage();
  await screen.findByRole('heading', { name: 'Janta Highschool' });
  const student = within(screen.getByLabelText('Student details'));
  ['Name', 'Roll number', 'Gender', 'Activity score'].forEach(label => expect(student.getByText(label)).toBeInTheDocument());
  expect(student.queryByText('Answer key')).toBeNull();
  const rest = within(screen.getByText('More about this sheet').closest('details')!);
  ['State', 'Answer key', 'Scan', 'Checked'].forEach(label => expect(rest.getByText(label)).toBeInTheDocument());
  // A batch is one school's and the School row says it: no separate Batch row.
  expect(rest.queryByText('Batch')).toBeNull();
  expect(screen.getByText('More about this sheet').closest('details')).not.toHaveAttribute('open');
});

test('a batch is called by its school, and by its name only while no school is known', async () => {
  const first = renderPage();
  await screen.findByRole('heading', { name: 'Janta Highschool' });
  expect(screen.queryByRole('heading', { name: 'Saykheda 7' })).toBeNull();
  first.unmount();

  // No school known (a batch the server could not give one): the name is the title and the sheet keeps its Batch row.
  batch = { ...batch, school: '', schools: [] };
  renderPage();
  await screen.findByRole('heading', { name: 'Saykheda 7' });
  const rest = within(screen.getByText('More about this sheet').closest('details')!);
  expect(rest.getByText('Batch')).toBeInTheDocument();
});

test('switched off, the batch keeps its name as the title even when the server still sends a school', async () => {
  renderPage({ ...teacher, features: { ignite: false } });
  await screen.findByRole('heading', { name: 'Saykheda 7' });
  expect(screen.queryByRole('heading', { name: 'Janta Highschool' })).toBeNull();
});

test('the results list says where each batch stands', () => {
  expect(batchStep({ ...batch, sheet_count: 0 })).toBeNull();
  expect(batchStep(batch)).toEqual({ text: '1 sheet to check', tone: 'tone-check' });
  expect(batchStep({ ...batch, review_count: 0, error_count: 0, block: '' })?.text).toBe('Add district and block');
  expect(batchStep({ ...batch, review_count: 0, error_count: 0 })?.text).toBe('Ready to submit');
  expect(batchStep({ ...batch, review_count: 0, error_count: 0, hands_on_count: 1 })?.text).toBe('1 activity score to type');
  expect(batchStep({ ...batch, review_count: 0, error_count: 0, students_reached: null })?.text)
    .toBe('Add the total students');
  // The girls among them come after the students, and are not more than they are.
  expect(batchStep({ ...batch, review_count: 0, error_count: 0, girls_reached: null })?.text).toBe('Add the girls');
  expect(batchStep({ ...batch, review_count: 0, error_count: 0, girls_reached: 41 })?.text).toBe('Add the girls');   // more than the papers
  // With a gender on every paper the girls are counted: nothing to add.
  expect(batchStep({ ...batch, review_count: 0, error_count: 0, girls_reached: null, girls_counted: 1 })?.text).toBe('Ready to submit');
  // Asked of every session, with an activity score on the key or not (the call on 1 December).
  expect(batchStep({ ...batch, review_count: 0, error_count: 0, hands_on_max: null, hands_on_count: 0, students_reached: null })
    ?.text).toBe('Add the total students');
  // After Submit the admin approves it (the final submit) or sends it back with a note.
  expect(batchStep({ ...batch, submitted_at: '2026-11-03T05:30:00Z' })?.text).toBe('Waiting for approval');
  expect(batchStep({ ...batch, submitted_at: '2026-11-03T05:30:00Z', approved_at: '2026-11-04T05:30:00Z' })?.text)
    .toMatch(/^Approved /);
  expect(batchStep({ ...batch, returned_at: '2026-11-04T05:30:00Z', returned_note: 'Roll 12' })?.text).toBe('Sent back: see the note');
});

test('a hands-on score is typed beside the student and saved on Enter', async () => {
  renderPage();
  const box = await screen.findByLabelText('Hands-on score of Asha Patil, out of 5');
  fireEvent.change(box, { target: { value: '9' } });
  fireEvent.keyDown(box, { key: 'Enter' });
  expect(await screen.findByText('Type a number from 0 to 5.')).toBeInTheDocument();
  expect(api.patch).not.toHaveBeenCalled();
  fireEvent.change(box, { target: { value: '4.5' } });
  fireEvent.keyDown(box, { key: 'Enter' });
  await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/api/sheets/s1', { hands_on_score: 4.5 }));
});

test('a sheet left out is in no count and blocks nothing', async () => {
  renderPage();
  await screen.findByRole('heading', { name: 'Janta Highschool' });
  fireEvent.click(screen.getByRole('button', { name: 'Leave it out' }));
  await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/api/sheets/s2', { left_out: true }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Submit this batch' })).toBeEnabled());
  expect(screen.getByRole('button', { name: /^All 1$/ })).toBeInTheDocument();
  expect(screen.getByText('Left out of the results')).toBeInTheDocument();
});

test('the teacher types the total students at the session, never fewer than the papers', async () => {
  batch = { ...batch, students_reached: null, review_count: 0 };
  sheets = [sheet('s1', 'ASHA PATIL', { hands_on_score: 4 }), sheet('s2', 'RAVI KALE', { hands_on_score: 2 })];
  renderPage();
  await screen.findByRole('heading', { name: 'Step 3: Add the total students at the session' });
  expect(screen.getByText('Total students at the session: not typed yet')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Submit this batch' })).toBeDisabled();

  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  fireEvent.change(screen.getByLabelText(/Total students at the session/), { target: { value: '1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/api/batches/b1', expect.objectContaining({ students_reached: 1 })));
  // The fake server took it; the card says it is fewer than the papers and Submit stays shut.
  expect(await screen.findByText(/That is fewer than the 2 papers\./)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Submit this batch' })).toBeDisabled();

  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByLabelText(/Total students at the session/), { target: { value: '60' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Submit this batch' })).toBeEnabled());
  expect(screen.getByText('Total students at the session: 60')).toBeInTheDocument();
});

test('with a paper of no gender, the teacher types the girls who completed the assessment, never more than the papers', async () => {
  batch = { ...batch, girls_reached: null, review_count: 0 };
  const noGender = { Name: 'ASHA PATIL', 'Roll Number': '7', 'Mobile Number': '', gender: '' };
  sheets = [sheet('s1', 'ASHA PATIL', { hands_on_score: 4, fields: noGender }), sheet('s2', 'RAVI KALE', { hands_on_score: 2 })];
  renderPage();
  await screen.findByRole('heading', { name: 'Step 3: Add the girls who completed the assessment' });
  expect(screen.getByText('Girls who completed the assessment: not typed yet')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Submit this batch' })).toBeDisabled();

  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  fireEvent.change(screen.getByLabelText(/Girls who completed the assessment/), { target: { value: 'many' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('The number of girls must be a whole number.')).toBeInTheDocument();
  expect(api.patch).not.toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText(/Girls who completed the assessment/), { target: { value: '3' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/api/batches/b1', expect.objectContaining({ girls_reached: 3 })));
  // The fake server took it (the real one refuses it at Submit): the card says so and Submit stays shut.
  expect(await screen.findByText(/The girls \(3\) are more than the 2 papers\./)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Submit this batch' })).toBeDisabled();

  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByLabelText(/Girls who completed the assessment/), { target: { value: '1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Submit this batch' })).toBeEnabled());
  expect(screen.getByText('Girls who completed the assessment: 1')).toBeInTheDocument();
});

test('with a gender on every paper, the girls are counted and not typed', async () => {
  batch = { ...batch, girls_reached: null, review_count: 0 };
  sheets = [sheet('s1', 'ASHA PATIL', { hands_on_score: 4 }),
    sheet('s2', 'RAVI KALE', { hands_on_score: 2, fields: { Name: 'RAVI KALE', 'Roll Number': '8', gender: 'Male' } })];
  renderPage();
  await screen.findByRole('heading', { name: 'What is left to do' });
  expect(screen.getByText('Girls who completed the assessment: 1 (counted from the gender on each sheet)')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Submit this batch' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  expect(screen.queryByLabelText(/Girls who completed the assessment/)).toBeNull();
  expect(screen.getByText('Counted from the gender on each sheet.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.patch).toHaveBeenCalled());
  expect((api.patch as jest.Mock).mock.calls[0][1]).not.toHaveProperty('girls_reached');
});

test('the cluster is not asked for any more', async () => {
  renderPage();
  await screen.findByRole('heading', { name: 'What is left to do' });
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  expect(screen.queryByLabelText(/^Cluster/)).toBeNull();
});

const BLANK = { Name: 'ASHA PATIL', 'Roll Number': '7', 'Mobile Number': '', gender: '' };

test('a gender is optional; a missing roll number is typed under its row, and the step goes', async () => {
  batch = { ...batch, review_count: 0 };
  sheets = [sheet('s1', 'ASHA PATIL', { hands_on_score: 4, fields: { ...BLANK, 'Roll Number': '' } }), sheet('s2', 'RAVI KALE', { hands_on_score: 3 })];
  renderPage();
  await screen.findByRole('heading', { name: "Step 2: Fill in each student's details" });
  expect(screen.getByText(/^1 paper has no roll number/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Submit this batch' })).toBeDisabled();
  // No gender buttons: a gender is optional (the call on 1 December).
  expect(screen.queryByRole('group', { name: /^Gender of/ })).toBeNull();
  expect(screen.queryByLabelText('Roll number of Ravi Kale')).toBeNull();
  const box = screen.getByLabelText('Roll number of Asha Patil');
  fireEvent.change(box, { target: { value: '12' } });
  fireEvent.keyDown(box, { key: 'Enter' });
  await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/api/sheets/s1', { fields: { 'Roll Number': '12' } }));
  await waitFor(() => expect(screen.queryByRole('heading', { name: /Fill in each student/ })).toBeNull());
  expect(screen.getByRole('button', { name: 'Submit this batch' })).toBeEnabled();
});

test('with "no roll number" ticked on the key, a blank roll number holds nothing back', async () => {
  batch = { ...batch, review_count: 0 };
  sheets = [sheet('s1', 'ASHA PATIL', { hands_on_score: 4, fields: { ...BLANK, 'Roll Number': '' } }), sheet('s2', 'RAVI KALE', { hands_on_score: 3 })];
  (api.get as jest.Mock).mockImplementation(async (url: string) => {
    if (url === '/api/batches/b1') return batch;
    if (url === '/api/batches/b1/sheets') return sheets;
    if (url === '/api/tests/t1') return { ...key, roll_optional: true };
    if (url.endsWith('/layout')) return new Promise(() => undefined);
    throw new ApiError(404, 'not found');
  });
  renderPage();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Submit this batch' })).toBeEnabled());
  expect(screen.queryByLabelText('Roll number of Asha Patil')).toBeNull();
});

test('the same student twice is settled under the row: one paper is left out', async () => {
  batch = { ...batch, review_count: 0 };
  sheets = [sheet('s1', 'ASHA PATIL', { hands_on_score: 4, duplicate_of: ['s2'] }),
    sheet('s2', 'ASHA PATIL', { hands_on_score: 3, duplicate_of: ['s1'] })];
  renderPage();
  await screen.findByRole('heading', { name: /Keep each student once/ });
  expect(screen.getByRole('button', { name: 'Submit this batch' })).toBeDisabled();
  const twice = screen.getAllByRole('group', { name: 'Asha Patil may be on the list twice' });
  expect(twice).toHaveLength(2);
  fireEvent.click(within(twice[1]).getByRole('button', { name: 'Leave this paper out' }));
  await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/api/sheets/s2', { left_out: true }));
  await waitFor(() => expect(screen.queryByRole('group', { name: /may be on the list twice/ })).toBeNull());
  expect(screen.getByRole('button', { name: 'Submit this batch' })).toBeEnabled();
});

test('two students with the same name are said to be different', async () => {
  batch = { ...batch, review_count: 0 };
  sheets = [sheet('s1', 'ASHA PATIL', { hands_on_score: 4, duplicate_of: ['s2'] }),
    sheet('s2', 'ASHA PATIL', { hands_on_score: 3, duplicate_of: ['s1'] })];
  renderPage();
  const twice = await screen.findAllByRole('group', { name: 'Asha Patil may be on the list twice' });
  fireEvent.click(within(twice[0]).getByRole('button', { name: 'They are different students' }));
  await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/api/sheets/s1', { not_duplicate: true }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Submit this batch' })).toBeEnabled());
});

test('with students from many schools, each student is given a school, and Submit waits for it', async () => {
  batch = { ...batch, review_count: 0, schools: ['ZPPS One', 'ZPPS Two'], school: 'ZPPS One, ZPPS Two' };
  sheets = [sheet('s1', 'ASHA PATIL', { hands_on_score: 4 }), sheet('s2', 'RAVI KALE', { hands_on_score: 3, school: 'ZPPS Two' })];
  renderPage();
  await screen.findByRole('heading', { name: "Step 2: Fill in each student's details" });
  expect(screen.getByText(/^1 paper has no school\./)).toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: 'School of Ravi Kale' })).toBeNull();
  fireEvent.click(screen.getByRole('combobox', { name: 'School of Asha Patil' }));
  fireEvent.click(await screen.findByRole('option', { name: 'ZPPS Two' }));
  await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/api/sheets/s1', { school: 'ZPPS Two' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Submit this batch' })).toBeEnabled());
});

test('a paper with no grade is given one under its row, or the session gets a grade for all', async () => {
  batch = { ...batch, review_count: 0, grade: '' };
  sheets = [sheet('s1', 'ASHA PATIL', { hands_on_score: 4 }), sheet('s2', 'RAVI KALE', { hands_on_score: 3 })];
  renderPage();
  await screen.findByRole('heading', { name: "Step 2: Fill in each student's details" });
  expect(screen.getByText(/^2 papers have no grade\./)).toBeInTheDocument();
  expect(screen.getByText(/Type it once in step 4/)).toBeInTheDocument();
  const box = screen.getByLabelText('Grade of Asha Patil');
  fireEvent.change(box, { target: { value: '6th' } });
  fireEvent.keyDown(box, { key: 'Enter' });
  await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/api/sheets/s1', { grade: '6th' }));
  expect(await screen.findByText(/^1 paper has no grade\./)).toBeInTheDocument();

  // The grade of the session covers the paper that has none of its own.
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Grade' }), { target: { value: '7' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('heading', { name: /Fill in each student/ })).toBeNull());
  expect(screen.getByRole('button', { name: 'Submit this batch' })).toBeEnabled();
});

test('a session of one school shows its school in one box to correct, not a list to add schools to', async () => {
  batch = { ...batch, review_count: 0, schools: ['ZPPS One'], school: 'ZPPS One' };
  sheets = [sheet('s1', 'ASHA PATIL', { hands_on_score: 4, school: 'ZPPS One' }),
    sheet('s2', 'RAVI KALE', { hands_on_score: 3, school: 'ZPPS One' })];
  renderPage();
  await screen.findByRole('heading', { name: 'What is left to do' });
  // One school: every paper follows it, so nothing is asked.
  expect(screen.queryByRole('heading', { name: /Fill in each student/ })).toBeNull();
  expect(screen.queryByRole('combobox', { name: /^School of/ })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  // The school picked when the scans were added is there already; there is no list to add schools to.
  expect(screen.queryByRole('combobox', { name: /Schools at this session/ })).toBeNull();
  const school = screen.getByRole('combobox', { name: /^School/ });
  expect(school).toHaveValue('ZPPS One');
  fireEvent.change(school, { target: { value: 'ZPPS Uno' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/api/batches/b1', expect.objectContaining({ schools: ['ZPPS Uno'] })));
  expect(screen.queryByRole('heading', { name: /Fill in each student/ })).toBeNull();
});

test('an older test session with two schools is given its one school in the same box', async () => {
  batch = { ...batch, review_count: 0, schools: ['ZPPS One', 'ZPPS Two'], school: '' };
  sheets = [sheet('s1', 'ASHA PATIL', { hands_on_score: 4, school: 'ZPPS One' }),
    sheet('s2', 'RAVI KALE', { hands_on_score: 3, school: 'ZPPS Two' })];
  renderPage();
  await screen.findByRole('heading', { name: 'What is left to do' });
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  expect(screen.queryByRole('combobox', { name: /Schools at this session/ })).toBeNull();
  expect(screen.getByText('This session has 2 schools')).toBeInTheDocument();
  const school = screen.getByRole('combobox', { name: /^School/ });
  expect(school).toHaveValue('');
  fireEvent.change(school, { target: { value: 'ZPPS One' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/api/batches/b1', expect.objectContaining({ schools: ['ZPPS One'] })));
});

test('clearing the grade of the session asks for the grade of each student at once', async () => {
  batch = { ...batch, review_count: 0 };
  sheets = [sheet('s1', 'ASHA PATIL', { hands_on_score: 4, grade: '7' }), sheet('s2', 'RAVI KALE', { hands_on_score: 3, grade: '7' })];
  renderPage();
  await screen.findByRole('heading', { name: 'What is left to do' });
  expect(screen.queryByRole('heading', { name: /Fill in each student/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Grade' }), { target: { value: '' } });
  // The real server then sends no grade for a paper that had only the session's.
  (api.patch as jest.Mock).mockImplementationOnce(async (_url: string, body: Record<string, any>) => {
    batch = { ...batch, ...body };
    sheets = sheets.map(s => ({ ...s, grade: '' }));
    return batch;
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('heading', { name: "Step 2: Fill in each student's details" });
  expect(screen.getByText(/^2 papers have no grade\./)).toBeInTheDocument();
  expect(screen.getByLabelText('Grade of Asha Patil')).toBeInTheDocument();
});

test('a student can have a school and a grade of their own, set in the correction form', async () => {
  batch = { ...batch, schools: ['ZPPS One', 'ZPPS Two'], school: 'ZPPS One, ZPPS Two' };
  renderPage();
  await screen.findByRole('heading', { name: 'ZPPS One and ZPPS Two' });
  fireEvent.click(screen.getByRole('button', { name: 'Correct this sheet' }));
  fireEvent.click(screen.getByRole('combobox', { name: 'School' }));
  fireEvent.click(await screen.findByRole('option', { name: 'ZPPS Two' }));
  fireEvent.change(screen.getByLabelText(/^Grade/), { target: { value: '6' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save and mark as checked' }));
  await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/api/sheets/s2', { school: 'ZPPS Two', grade: '6', confirm: true }));
});

test('a block marked Completed is pointed out while the place is typed', async () => {
  (api.get as jest.Mock).mockImplementation(async (url: string) => {
    if (url === '/api/batches/b1') return batch;
    if (url === '/api/batches/b1/sheets') return sheets;
    if (url === '/api/tests/t1') return key;
    if (url === '/api/places') {
      return { places: [{ state_id: 's1', district: 'Nashik', block: 'Niphad', school: '', status: 'Completed' }], grades: [] };
    }
    if (url.endsWith('/layout')) return new Promise(() => undefined);
    throw new ApiError(404, 'not found');
  });
  renderPage();
  await screen.findByRole('heading', { name: 'What is left to do' });
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  expect(await screen.findByText('Niphad is marked Completed')).toBeInTheDocument();
});
