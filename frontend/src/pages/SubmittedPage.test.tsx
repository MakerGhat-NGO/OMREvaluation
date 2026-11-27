// The admin's "Data" screen against a fake API: the sessions, a session's students, the marks on a row, the
// filters, the downloads and a failed load. Every name here is made up.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { StudentsPage, SubmittedOverview, SubmittedRow, SubmittedSession } from '../lib/submitted';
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
  duplicates: 1, missing: 1, by_hand: 0, dashboard_left_out: false, ...over,
});

const row = (over: Partial<SubmittedRow> = {}): SubmittedRow => ({
  n: 1, sheet_id: 's1', batch_id: 'b1', session: 'Ramnagar 7', test: 'Shakti', state: 'Maharashtra', district: 'Nashik',
  block: 'Dindori', cluster: '', assessed_on: '2026-11-02', fellow: 'Asha', fellow_email: 'asha@example.org',
  school: 'ZPPS Sunderpur', student: 'Asha Kale', gender: 'Female', grade: '7', hands_on: 4, hands_on_max: 5, score: 18,
  max_score: 25, percent: 0.72, combined: 0.733, answers: ['A', 'B', ''], marks: [1, 0, 0], skills: {}, scan: 'one.jpg',
  left_out: false, by_hand: false, checked: true, changed: ['Name', 'q2'], was: { student: 'ASHA PATIL', q2: 'C' }, missing: [],
  duplicate: 1, ...over,
});

const overview = (over: Partial<SubmittedOverview> = {}): SubmittedOverview => ({
  sessions: [session()],
  totals: {
    sessions: 1, students: 2, came: 30, girls_percent: 0.4, girls_on_papers: 1, boys_on_papers: 1, with_activity: 2,
    average_percent: 0.72, average_combined: 0.7, changed: 1, duplicates: 1, missing: 1,
  },
  options: {
    districts: ['Nashik'], blocks: [{ district: 'Nashik', block: 'Dindori' }, { district: 'Nashik', block: 'Yeola' }],
    schools: ['ZPPS Sunderpur'], fellows: [{ email: 'asha@example.org', name: 'Asha' }], grades: ['6', '7'],
    days: { first: '2026-11-02', last: '2026-11-02' },
  },
  left_out: 0, ...over,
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
    expect(screen.getByText('Students who came').nextSibling).toHaveTextContent('30');
  });

  it('opens the students of one session', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Students of Ramnagar 7' }));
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
