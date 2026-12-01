// The admin's "Data" screen against a fake API: the sessions, a session's students, the marks on a row, the
// filters, the downloads, a failed load, and the students of the old master sheet. Every name here is made up.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { OldSheet, StudentsPage, SubmittedOverview, SubmittedRow, SubmittedSession } from '../lib/submitted';
import SubmittedPage from './SubmittedPage';

jest.mock('../lib/api', () => ({
  ...jest.requireActual('../lib/api'),
  api: { get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), del: jest.fn(), upload: jest.fn() },
}));

const session = (over: Partial<SubmittedSession> = {}): SubmittedSession => ({
  id: 'b1', name: 'Ramnagar 7', test: 'Shakti', state: 'Maharashtra', district: 'Nashik', block: 'Dindori', cluster: '',
  schools: ['ZPPS Sunderpur'], grade: '7', assessed_on: '2026-11-02', fellow: 'Asha', fellow_email: 'asha@example.org',
  submitted_at: new Date().toISOString(), submitted_by: 'asha@example.org', papers: 2, students_reached: 30, girls_reached: 12,
  girls_on_papers: 1, boys_on_papers: 1, hands_on_count: 2, average_percent: 0.72, average_combined: 0.7, changed: 1,
  duplicates: 1, missing: 1, by_hand: 0, dashboard_left_out: false, approved_at: null, approved_by: '', ...over,
});

const row = (over: Partial<SubmittedRow> = {}): SubmittedRow => ({
  n: 1, sheet_id: 's1', batch_id: 'b1', session: 'Ramnagar 7', test: 'Shakti', state: 'Maharashtra', district: 'Nashik',
  block: 'Dindori', cluster: '', assessed_on: '2026-11-02', fellow: 'Asha', fellow_email: 'asha@example.org',
  school: 'ZPPS Sunderpur', student: 'Asha Kale', gender: 'Female', grade: '7', hands_on: 4, hands_on_max: 5, score: 18,
  max_score: 25, percent: 0.72, combined: 0.733, answers: ['A', 'B', ''], marks: [1, 0, 0], skills: {}, scan: 'one.jpg',
  left_out: false, by_hand: false, checked: true, changed: ['Name', 'q2'], was: { student: 'ASHA PATIL', q2: 'C' }, missing: [],
  duplicate: 1, old: false, source: '', saved_score: null, said: {}, ...over,
});

/** A student of the old master sheet: no scan, no marks, and some of what the sheet said put right. */
const oldRow = (over: Partial<SubmittedRow> = {}): SubmittedRow => row({
  n: 3, sheet_id: 'o1', batch_id: '', session: 'Upto 17 Sept', test: '', student: 'Meena Jadhav', gender: 'Male', grade: '', assessed_on: null,
  fellow_email: '', hands_on: null, hands_on_max: null, score: 12, max_score: 25, percent: 0.48, combined: 0.48, answers: ['A', 'BD', ''],
  marks: [], scan: '', changed: [], was: {}, missing: ['grade'], duplicate: 0, old: true, source: 'Upto 17 Sept', saved_score: 14,
  said: { date: '2026-01-13', gender: 'Make' }, ...over,
});

const oldSheet = (over: Partial<OldSheet> = {}): OldSheet => ({
  file: 'master.xlsx', at: new Date().toISOString(), by: 'admin@example.org', students: 11,
  sources: { '18 Sept to 2 Nov': 6, 'Upto 17 Sept': 5 }, with_answers: 7, with_skills: 9, from_answers_tab: 0, swapped_sheet: true,
  dates: { given: 5, placed: 4, swapped: 1, year_fixed: 1, unplaced: 1, none: 6 },
  scores: { differ: 2, only_manual: 4, only_saved: 1, none: 1 }, no_grade: 6, no_gender: 2, no_school: 0,
  tabs: { list: 'Combined_data_upto_2Nov', answers: 'Combined' }, ...over,
});

const overview = (over: Partial<SubmittedOverview> = {}): SubmittedOverview => ({
  sessions: [session()],
  totals: {
    sessions: 1, students: 2, came: 30, girls_percent: 0.4, girls_on_papers: 1, boys_on_papers: 1, with_activity: 2,
    average_percent: 0.72, average_combined: 0.7, changed: 1, duplicates: 1, missing: 1, from_app: 2, from_old: 0, waiting: 1, approved: 0,
  },
  options: {
    districts: ['Nashik'], blocks: [{ district: 'Nashik', block: 'Dindori' }, { district: 'Nashik', block: 'Yeola' }],
    schools: ['ZPPS Sunderpur'], fellows: [{ email: 'asha@example.org', name: 'Asha' }], grades: ['6', '7'],
    days: { first: '2026-11-02', last: '2026-11-02' },
  },
  left_out: 0, old: null, ...over,
});

const studentsPage = (rows: SubmittedRow[] = [row(), row({ n: 2, sheet_id: 's2', student: 'Ravi More', gender: '', missing: ['gender'],
  duplicate: 0, changed: [], was: {} })]): StudentsPage => ({ rows, total: rows.length, offset: 0, limit: 100, questions: 3 });

function show(path = '/data') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes><Route path="/data" element={<SubmittedPage />} /></Routes>
    </MemoryRouter>,
  );
}

const asked = () => (api.get as jest.Mock).mock.calls.map(c => c[0] as string);

beforeAll(() => {
  Element.prototype.scrollIntoView = () => undefined;          // the choice lists scroll their chosen row into view
});

beforeEach(() => {
  (api.get as jest.Mock).mockReset();
  (api.get as jest.Mock).mockImplementation(async (url: string) => {
    if (url.startsWith('/api/ignite/submitted/sessions')) return overview();
    if (url.startsWith('/api/ignite/submitted/students')) return studentsPage();
    throw new ApiError(404, 'not found');
  });
});

describe('the sessions', () => {
  it('shows each submitted session with what the fellow typed and what needs a look', async () => {
    show();
    const table = await screen.findByRole('table', { name: 'The submitted sessions' });
    expect(within(table).getByText('ZPPS Sunderpur')).toBeInTheDocument();
    expect(within(table).getByText('1 changed')).toBeInTheDocument();
    expect(within(table).getByText('1 duplicate?')).toBeInTheDocument();
    expect(within(table).getByText('1 missing')).toBeInTheDocument();
    expect(within(table).getByText('1 girls, 1 boys')).toBeInTheDocument();
    expect(screen.getByText('Total at the sessions').nextSibling).toHaveTextContent('30');
  });

  it('opens the students of one session', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Students of ZPPS Sunderpur' }));
    expect(await screen.findByRole('table', { name: /The students of the submitted sessions/ })).toBeInTheDocument();
    await waitFor(() => expect(asked().some(u => u.startsWith('/api/ignite/submitted/students?') && u.includes('session=b1'))).toBe(true));
    expect(screen.getByText('Ramnagar 7: Nashik, Dindori, ZPPS Sunderpur')).toBeInTheDocument();
  });

  it('says so when nothing was submitted yet', async () => {
    (api.get as jest.Mock).mockImplementation(async () => overview({ sessions: [], totals: { ...overview().totals, sessions: 0, students: 0 } }));
    show();
    expect(await screen.findByText('Nothing submitted yet')).toBeInTheDocument();
  });
});

describe('the students', () => {
  it('marks a corrected box with what the scan first read, and what needs a look', async () => {
    show('/data?view=students');
    const asha = await screen.findByText('Asha Kale');
    expect(asha.closest('td')).toHaveAttribute('title', 'First reading: ASHA PATIL');
    expect(screen.getByText('Ravi More').closest('td')).not.toHaveAttribute('title');
    expect(screen.getByText('Duplicate?')).toBeInTheDocument();
    expect(screen.getByText('No gender')).toBeInTheDocument();
    expect(screen.getByText('Changed')).toBeInTheDocument();
    // Each row opens its own sheet on the batch's page.
    const links = screen.getAllByRole('link', { name: /Open the sheet of/ });
    expect(links[0]).toHaveAttribute('href', '/batches/b1?sheet=s1');
  });

  it('shows the answers on request, the wrong ones apart and the corrected one marked', async () => {
    show('/data?view=students');
    await screen.findByText('Asha Kale');
    expect(screen.queryByRole('columnheader', { name: '1' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show the answers' }));
    expect(await screen.findByRole('columnheader', { name: '3' })).toBeInTheDocument();
    const rowOfAsha = screen.getByText('Asha Kale').closest('tr') as HTMLElement;
    const cells = within(rowOfAsha).getAllByRole('cell');
    const b = cells.find(c => c.textContent?.startsWith('B')) as HTMLElement;
    expect(b).toHaveAttribute('title', 'First reading: C');
    expect(b.className).toContain('text-danger');
  });

  it('asks the server for the filter that is switched on, and keeps it in the downloads', async () => {
    show('/data?view=students');
    await screen.findByText('Asha Kale');
    fireEvent.click(screen.getByRole('button', { name: 'Changed after the scan (1)' }));
    await waitFor(() => expect(asked().some(u => u.startsWith('/api/ignite/submitted/students?') && u.includes('flag=changed'))).toBe(true));
    expect(screen.getByRole('link', { name: /Excel/ })).toHaveAttribute('href', '/api/ignite/submitted/students.xlsx?flag=changed');
    expect(screen.getByRole('link', { name: /CSV/ })).toHaveAttribute('href', '/api/ignite/submitted/students.csv?flag=changed');
    fireEvent.click(screen.getByRole('button', { name: 'Clear the filters' }));
    await waitFor(() => expect(screen.getByRole('link', { name: /Excel/ })).toHaveAttribute('href', '/api/ignite/submitted/students.xlsx?'));
  });

  it('pages through a long list', async () => {
    const many = Array.from({ length: 100 }, (_, i) => row({ n: i + 1, sheet_id: `s${i}`, student: `Student ${i + 1}` }));
    (api.get as jest.Mock).mockImplementation(async (url: string) => (url.startsWith('/api/ignite/submitted/sessions')
      ? overview() : { rows: many, total: 230, offset: 0, limit: 100, questions: 3 }));
    show('/data?view=students');
    expect(await screen.findByText('Students 1 to 100 of 230')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Earlier' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    await waitFor(() => expect(asked().some(u => u.startsWith('/api/ignite/submitted/students?') && u.includes('offset=100'))).toBe(true));
  });
});

describe('when the data cannot be loaded', () => {
  it('says so and offers to try again', async () => {
    (api.get as jest.Mock).mockRejectedValue(new ApiError(500, 'boom'));
    show();
    expect(await screen.findByText(/The data could not be loaded\./)).toBeInTheDocument();
    expect(screen.getByText(/The server had a problem/)).toBeInTheDocument();
    (api.get as jest.Mock).mockImplementation(async () => overview());
    fireEvent.click(screen.getByRole('button', { name: /Try again/ }));
    expect(await screen.findByRole('table', { name: 'The submitted sessions' })).toBeInTheDocument();
  });
});

describe('the old master sheet', () => {
  /** The page with an old sheet loaded: its students first, then the one from the app. */
  function withOldSheet(path = '/data?view=students') {
    const total = overview().totals;
    (api.get as jest.Mock).mockImplementation(async (url: string) => {
      if (url.startsWith('/api/ignite/submitted/sessions')) {
        return overview({ old: oldSheet(), totals: { ...total, students: 3, from_app: 1, from_old: 2 } });
      }
      return studentsPage([oldRow(), oldRow({ n: 2, sheet_id: 'o2', student: 'Kiran Shinde', saved_score: null, said: {} }), row({ n: 3 })]);
    });
    return show(path);
  }

  it('marks its students, gives them no sheet to open and says what the sheet itself said', async () => {
    withOldSheet();
    const meena = (await screen.findByText('Meena Jadhav')).closest('tr') as HTMLElement;
    expect(within(meena).getByText('Old sheet')).toHaveAttribute('title', 'From the old master sheet, "Upto 17 Sept"');
    expect(within(meena).queryByRole('link', { name: /Open the sheet of/ })).toBeNull();
    // The score shown is the manual one; the one the sheet saved is a hover and a star away.
    const score = within(meena).getByText(/12 \/ 25/);
    expect(score.closest('td')).toHaveAttribute('title', 'The old sheet also saved a score of 14');
    expect(within(meena).getByText('Male').closest('td')).toHaveAttribute('title', 'The sheet said: Make');
    // A day that fits nowhere is empty, with the sheet's own text on hover.
    const day = within(meena).getByTitle('The sheet said: 2026-01-13');
    expect(day.tagName).toBe('TD');
    expect(day).toHaveTextContent('–');
    // A student from the app is as before: no mark, an Open link.
    const asha = (await screen.findByText('Asha Kale')).closest('tr') as HTMLElement;
    expect(within(asha).queryByText('Old sheet')).toBeNull();
    expect(within(asha).getByRole('link', { name: /Open the sheet of Asha Kale/ })).toBeInTheDocument();
    // No star where the sheet saved no other score.
    const kiran = screen.getByText('Kiran Shinde').closest('tr') as HTMLElement;
    expect(within(kiran).getByText(/12 \/ 25/).closest('td')).not.toHaveAttribute('title');
  });

  it('shows the old answers as the sheet has them, not marked right or wrong', async () => {
    withOldSheet();
    await screen.findByText('Meena Jadhav');
    fireEvent.click(screen.getByRole('button', { name: 'Show the answers' }));
    const meena = screen.getByText('Meena Jadhav').closest('tr') as HTMLElement;
    const double = within(meena).getAllByRole('cell').find(c => c.textContent === 'BD') as HTMLElement;
    expect(double.className).toContain('text-heading');
    expect(double.className).not.toContain('text-danger');
    expect(double.className).not.toContain('bg-leaf-wash');
    // The same page marks a student from the app's batches as before.
    const asha = screen.getByText('Asha Kale').closest('tr') as HTMLElement;
    expect(within(asha).getAllByRole('cell').find(c => c.textContent?.startsWith('B'))?.className).toContain('text-danger');
  });

  it('offers "Where from" only once an old sheet is loaded, and asks the server for the choice', async () => {
    show();
    await screen.findByRole('table', { name: 'The submitted sessions' });
    expect(screen.queryByRole('combobox', { name: 'Where from' })).toBeNull();
    cleanup();
    (api.get as jest.Mock).mockClear();
    withOldSheet('/data');
    fireEvent.click(await screen.findByRole('combobox', { name: 'Where from' }));
    expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual(['Everywhere', 'From the app', 'Old sheet']);
    fireEvent.click(screen.getByRole('option', { name: 'Old sheet' }));
    await waitFor(() => expect(asked().some(u => u.startsWith('/api/ignite/submitted/sessions?') && u.includes('source=old'))).toBe(true));
    expect(screen.getByRole('link', { name: /Excel/ })).toHaveAttribute('href', '/api/ignite/submitted/students.xlsx?source=old');
    expect(screen.getByRole('button', { name: 'Clear the filters' })).toBeInTheDocument();
  });

  it('counts the students of the old sheet in the strip, and says the old sheet has no sessions', async () => {
    withOldSheet('/data?source=old');
    expect(await screen.findByText(/2 from the old sheet/)).toBeInTheDocument();
    (api.get as jest.Mock).mockImplementation(async (url: string) => (url.startsWith('/api/ignite/submitted/sessions')
      ? overview({ old: oldSheet(), sessions: [], totals: { ...overview().totals, sessions: 0, students: 2, from_app: 0, from_old: 2 } })
      : studentsPage([oldRow()])));
    fireEvent.click(screen.getByRole('button', { name: /Clear the filters/ }));
    fireEvent.click(await screen.findByRole('combobox', { name: 'Where from' }));
    fireEvent.click(screen.getByRole('option', { name: 'Old sheet' }));
    expect(await screen.findByText('The old sheet has no sessions')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show its students' }));
    expect(await screen.findByText('Meena Jadhav')).toBeInTheDocument();
  });

  it('drops the choice and the old students when the sheet is removed', async () => {
    withOldSheet('/data?view=students&source=old');
    await screen.findByText('Meena Jadhav');
    (api.get as jest.Mock).mockClear();
    window.confirm = jest.fn(() => true);
    (api.del as jest.Mock).mockResolvedValue(undefined);
    (api.get as jest.Mock).mockImplementation(async (url: string) => (url.startsWith('/api/ignite/submitted/sessions')
      ? overview() : studentsPage()));
    fireEvent.click(screen.getByRole('button', { name: /Remove the old sheet/ }));
    await waitFor(() => expect(api.del).toHaveBeenCalledWith('/api/ignite/submitted/old'));
    // Back to everything the app has: no "Where from" left to ask by.
    await waitFor(() => expect(asked().some(u => u.startsWith('/api/ignite/submitted/students?') && !u.includes('source='))).toBe(true));
    await waitFor(() => expect(screen.queryByRole('combobox', { name: 'Where from' })).toBeNull());
    expect(screen.queryByText('Meena Jadhav')).toBeNull();
  });
});
