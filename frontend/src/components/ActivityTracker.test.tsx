// The tracker that sits inside the Router: it draws nothing, reports each screen that is opened, notices
// clicks while it is mounted, and stops when it is taken away. The second half presses real controls on the
// real screens, to show that the parts marked data-private never put a name, roll number, mobile number,
// mark or file name into the log. fetch is a mock and the API is fake: nothing reaches a server.
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { ReactNode, StrictMode, useEffect, useState } from 'react';
import { MemoryRouter, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { flushActivity, resetActivityForTests } from '../lib/activity';
import { api, ApiError, Batch, Me, Places, Sheet, Test } from '../lib/api';
import { BatchDetails, NO_DETAILS } from '../lib/ignite';
import { StudentsPage, SubmittedOverview, SubmittedRow, SubmittedSession } from '../lib/submitted';
import BatchesPage from '../pages/BatchesPage';
import BatchPage from '../pages/BatchPage';
import SubmittedPage from '../pages/SubmittedPage';
import ActivityTracker, { SETTLE_MS } from './ActivityTracker';
import ScansCard from './evaluate/ScansCard';
import { ScanFile } from './evaluate/session';
import DetailFields from './ignite/DetailFields';
import PickBox from './PickBox';
import SelectBox from './SelectBox';
import { ToastProvider } from './Toast';

jest.mock('../lib/api', () => ({
  ...jest.requireActual('../lib/api'),
  api: { get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), del: jest.fn(), upload: jest.fn() },
}));
// The PDF library is not needed to show a list of files.
jest.mock('../lib/pages', () => ({
  isSupported: (f: File) => /\.(pdf|jpe?g|png)$/i.test(f.name),
  countPages: jest.fn(),
  pagesOf: jest.fn(),
}));

const FUTURE = { v7_startTransition: true, v7_relativeSplatPath: true };

let fetchMock: jest.Mock;
/** Moves the router to another address, without a click (a click would be recorded too). */
let go: (to: string) => void;

function Remote() {
  const navigate = useNavigate();
  useEffect(() => {
    go = navigate;
  }, [navigate]);
  return null;
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-12-15T10:00:00Z'));
  window.sessionStorage.clear();
  window.history.pushState({}, '', '/batches');
  resetActivityForTests();
  fetchMock = jest.fn().mockResolvedValue({ type: 'basic', status: 200, ok: true });
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  resetActivityForTests();
  jest.useRealTimers();
});

/** Every event of every request so far, in order. */
const sentEvents = () => fetchMock.mock.calls.flatMap(call => JSON.parse(call[1].body).events);

/** Stays on the screen long enough for it to count as opened. */
const settle = () => act(() => {
  jest.advanceTimersByTime(SETTLE_MS + 50);
});

test('it renders nothing', () => {
  const { container } = render(<MemoryRouter future={FUTURE}><ActivityTracker /></MemoryRouter>);
  expect(container).toBeEmptyDOMElement();
});

test('opening a screen sends a page view for its path, without the query string or the hash', async () => {
  render(
    <MemoryRouter initialEntries={['/batches']} future={FUTURE}>
      <ActivityTracker />
      <Remote />
    </MemoryRouter>,
  );
  settle();
  act(() => go('/data?q=Test%20Student&sheet=s1#top'));
  settle();
  await flushActivity();

  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(sentEvents().map(e => [e.type, e.path])).toEqual([['page_view', '/batches'], ['page_view', '/data']]);
  const text = fetchMock.mock.calls[0][1].body;
  expect(text).not.toContain('?');
  expect(text).not.toContain('#');
  expect(text).not.toContain('Student');
});

test('the bare address is not a screen: the screen it sends the person on to is the one reported', async () => {
  render(
    <MemoryRouter initialEntries={['/']} future={FUTURE}>
      <ActivityTracker />
      <Remote />
    </MemoryRouter>,
  );
  settle();
  act(() => go('/evaluate'));
  settle();
  await flushActivity();
  expect(sentEvents().map(e => [e.type, e.path])).toEqual([['page_view', '/evaluate']]);
});

test('a screen the app sends the person away from at once is not reported, only the one they land on', async () => {
  // A teacher who types /users is sent to Check sheets in the same moment: the log must not say they opened Users.
  render(
    <MemoryRouter initialEntries={['/users']} future={FUTURE}>
      <ActivityTracker />
      <Routes>
        <Route path="/evaluate" element={<p>Check sheets</p>} />
        <Route path="*" element={<Navigate to="/evaluate" replace />} />
      </Routes>
    </MemoryRouter>,
  );
  expect(screen.getByText('Check sheets')).toBeInTheDocument();
  settle();
  await flushActivity();
  expect(sentEvents().map(e => [e.type, e.path])).toEqual([['page_view', '/evaluate']]);
});

test('a screen is stamped with the time the person arrived, not the time it was written down', async () => {
  render(<MemoryRouter initialEntries={['/batches']} future={FUTURE}><ActivityTracker /></MemoryRouter>);
  settle();
  await flushActivity();
  const [view] = sentEvents();
  // Arrived at 0; written down SETTLE_MS later; sent 50 ms after that.
  expect(view).toMatchObject({ type: 'page_view', path: '/batches', ago_ms: SETTLE_MS + 50 });
});

test('a screen is reported each time it is opened', async () => {
  render(
    <MemoryRouter initialEntries={['/batches']} future={FUTURE}>
      <ActivityTracker />
      <Remote />
    </MemoryRouter>,
  );
  settle();
  act(() => go('/data'));
  jest.advanceTimersByTime(2000);
  act(() => go('/batches'));
  settle();
  await flushActivity();
  expect(sentEvents().map(e => e.path)).toEqual(['/batches', '/data', '/batches']);
});

test('while it is mounted a click on a control is recorded, and after it is taken away nothing is', async () => {
  const { unmount } = render(
    <MemoryRouter initialEntries={['/batches']} future={FUTURE}>
      <ActivityTracker />
      <button type="button">Approve</button>
    </MemoryRouter>,
  );
  settle();
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  unmount();

  const later = document.createElement('button');
  later.textContent = 'Delete this batch';
  document.body.appendChild(later);
  fireEvent.click(later);
  // Nobody is listening any more: a page that is closed sends nothing by itself.
  window.dispatchEvent(new Event('pagehide'));
  expect(fetchMock).not.toHaveBeenCalled();

  await flushActivity();
  // What was queued before it was taken away is still sent. The click after is not in it.
  expect(sentEvents().map(e => [e.type, e.label])).toEqual([['page_view', ''], ['click', 'Approve']]);
  later.remove();
});

test('a click is kept as the address of the page it was on, not the router in a test', async () => {
  render(
    <MemoryRouter initialEntries={['/batches']} future={FUTURE}>
      <ActivityTracker />
      <button type="button">Approve</button>
    </MemoryRouter>,
  );
  settle();
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  await flushActivity();
  expect(sentEvents()[1]).toMatchObject({ type: 'click', path: '/batches', label: 'Approve', tag: 'button' });
});

test('in development, where effects run twice, a screen is one view and a click is one click', async () => {
  render(
    <StrictMode>
      <MemoryRouter initialEntries={['/batches']} future={FUTURE}>
        <ActivityTracker />
        <button type="button">Approve</button>
      </MemoryRouter>
    </StrictMode>,
  );
  settle();
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  await flushActivity();
  expect(sentEvents().map(e => [e.type, e.path])).toEqual([['page_view', '/batches'], ['click', '/batches']]);
});

// ---- The privacy marks on the screens -----------------------------------------------------------------

/** What none of the sent events may hold. */
const PERSONAL = ['Test Student', 'Second Student', '2301', '2302', '9876500012',
  // Names of schools and fellows, picked from a list or typed into one:
  'Quillfeather', 'Marigold', 'Lotus Primary', 'Plumtree', 'Zyxwv'];

const teacher: Me = {
  signed_in: true,
  user: { id: 'u1', email: 'teacher@example.org', name: 'Teacher', role: 'teacher', status: 'approved', created_at: '', approved_by: null },
  sheet: { question_count: 3, field_labels: [] },
  features: { ignite: true },
};

const endline: Test = {
  id: 't1', name: 'Endline Test', question_count: 3, options: 'ABCD', marks_correct: 1, marks_incorrect: 0, marks_unmarked: 0,
  answer_key: { q1: 'A', q2: 'B', q3: 'C' }, created_by: 'teacher@example.org', created_at: '', archived: false,
};

const oneBatch: Batch = {
  id: 'b1', test_id: 't1', test_name: 'Endline Test', state_id: 's1', state_name: 'Example State', name: 'ZPPS Example',
  created_by: 'teacher@example.org', created_at: new Date().toISOString(), finished_at: null, status: 'finished', sheet_count: 2,
  read_count: 2, review_count: 0, error_count: 0, average_score: 2, max_score: 3, school: 'ZPPS Example', schools: ['ZPPS Example'],
  grade: '7',
};

const paper = (n: number, name: string, roll: string): Sheet => ({
  id: `s${n}`, batch_id: 'b1', source_name: 'Test Student.pdf', page_no: n, status: 'ok', error_reason: '',
  fields: { Name: name, 'Roll Number': roll, 'Mobile Number': '9876500012', gender: 'Female' },
  answers: { q1: 'A', q2: 'B', q3: 'D' }, score: 2, needs_review: false, review_reason: '', has_checked_image: false,
  created_at: '', created_by: 'teacher@example.org',
});
const papers = [paper(1, 'TEST STUDENT', '2301'), paper(2, 'SECOND STUDENT', '2302')];

const session: SubmittedSession = {
  id: 'b1', name: 'ZPPS Example', test: 'Endline Test', state: 'Example State', district: 'Example District', block: 'Example Block', cluster: '',
  schools: ['ZPPS Example'], grade: '7', assessed_on: '2026-11-02', fellow: 'Teacher', fellow_email: 'teacher@example.org',
  submitted_at: new Date().toISOString(), submitted_by: 'teacher@example.org', papers: 1, students_reached: 30, girls_reached: 12,
  girls_on_papers: 1, boys_on_papers: 0, hands_on_count: 1, average_percent: 0.72, average_combined: 0.7, changed: 0,
  duplicates: 0, missing: 0, by_hand: 0, dashboard_left_out: false, approved_at: null, approved_by: '',
};
const studentRow: SubmittedRow = {
  n: 1, sheet_id: 's1', batch_id: 'b1', session: 'ZPPS Example', test: 'Endline Test', state: 'Example State', district: 'Example District',
  block: 'Example Block', cluster: '', assessed_on: '2026-11-02', fellow: 'Teacher', fellow_email: 'teacher@example.org',
  school: 'ZPPS Example', student: 'Test Student', gender: 'Female', grade: '7', hands_on: 4, hands_on_max: 5, score: 2,
  max_score: 3, percent: 0.67, combined: 0.7, answers: ['A', 'B', 'D'], marks: [1, 1, 0], skills: {}, scan: 'Test Student.pdf',
  left_out: false, by_hand: false, checked: true, changed: [], was: {}, missing: [], duplicate: 0, old: false, source: '',
  saved_score: null, said: {},
};
const overview: SubmittedOverview = {
  sessions: [session],
  totals: {
    sessions: 1, students: 1, came: 30, girls_percent: 0.4, girls_on_papers: 1, boys_on_papers: 0, with_activity: 1,
    average_percent: 0.72, average_combined: 0.7, changed: 0, duplicates: 0, missing: 0, from_app: 1, from_old: 0, waiting: 1,
    approved: 0,
  },
  options: {
    districts: ['Example District'], blocks: [{ district: 'Example District', block: 'Example Block' }], schools: ['ZPPS Example'],
    fellows: [{ email: 'teacher@example.org', name: 'Teacher' }], grades: ['7'], days: { first: '2026-11-02', last: '2026-11-02' },
  },
  left_out: 0, old: null,
};
const studentsPage: StudentsPage = { rows: [studentRow], total: 1, offset: 0, limit: 100, questions: 3 };

describe('the privacy marks on the screens', () => {
  // Whether the stand-in browser is wide enough for the list and the sheet to sit side by side.
  let wide = false;

  beforeAll(() => {
    window.matchMedia = ((query: string) => ({
      matches: wide, media: query, addEventListener: () => undefined, removeEventListener: () => undefined,
    })) as unknown as typeof window.matchMedia;
    window.scrollTo = (() => undefined) as typeof window.scrollTo;
    Element.prototype.scrollIntoView = () => undefined;
  });

  beforeEach(() => {
    // The screens load through promises: real time lets Testing Library wait for them as it does everywhere else.
    jest.useRealTimers();
    wide = false;
    (api.get as jest.Mock).mockImplementation(async (url: string) => {
      if (url === '/api/batches') return [oneBatch];
      if (url === '/api/batches/b1') return oneBatch;
      if (url === '/api/batches/b1/sheets') return papers;
      if (url === '/api/tests/t1') return endline;
      if (url.startsWith('/api/ignite/submitted/sessions')) return overview;
      if (url.startsWith('/api/ignite/submitted/students')) return studentsPage;
      throw new ApiError(404, 'not found');
    });
  });

  const renderAt = (path: string, routes: ReactNode) => render(
    <MemoryRouter initialEntries={[path]} future={FUTURE}>
      <ToastProvider>
        <ActivityTracker />
        <Routes>{routes}</Routes>
      </ToastProvider>
    </MemoryRouter>,
  );

  /** The words kept for each click so far. Nothing personal may be in anything that was sent. */
  const loggedClicks = async () => {
    await flushActivity();
    const events = sentEvents();
    const text = JSON.stringify(events);
    PERSONAL.forEach(word => expect(text).not.toContain(word));
    return events.filter(e => e.type === 'click').map(e => e.label);
  };

  test('the results of a batch: the students, the open sheet and its buttons are hidden, the rest keeps its words', async () => {
    wide = true;
    renderAt('/batches/b1', <Route path="/batches/:id" element={<BatchPage me={teacher} />} />);
    const list = await screen.findByRole('list', { name: 'Students' });
    // The first student opens beside the list by itself.
    const panel = await screen.findByRole('region', { name: 'Test Student' });

    fireEvent.click(within(list).getByRole('button', { name: /Test Student/ }));
    fireEvent.click(within(panel).getByRole('button', { name: /^Question 1:/ }));
    // This button says the next student's name.
    fireEvent.click(within(panel).getByRole('button', { name: 'Next: Second Student' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Correct this sheet' }));
    fireEvent.click(screen.getByRole('button', { name: 'To check 0' }));

    expect(await loggedClicks()).toEqual(['(hidden)', '(hidden)', '(hidden)', '(hidden)', 'To check 0']);
  });

  test('on a phone the sheet that fills the screen is hidden too', async () => {
    renderAt('/batches/b1', <Route path="/batches/:id" element={<BatchPage me={teacher} />} />);
    fireEvent.click(await screen.findByRole('button', { name: /Test Student/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Next: Second Student' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Back to the list' }));

    expect(await loggedClicks()).toEqual(['(hidden)', '(hidden)', '(hidden)']);
  });

  test('the Results list hides a row, which ends with the average of its sheets', async () => {
    renderAt('/batches', (
      <>
        <Route path="/batches" element={<BatchesPage me={teacher} />} />
        <Route path="/batches/:id" element={<p>One batch</p>} />
      </>
    ));
    fireEvent.click(await screen.findByRole('button', { name: 'Mine' }));
    fireEvent.click(screen.getByRole('link', { name: /ZPPS Example/ }));

    expect(await loggedClicks()).toEqual(['Mine', '(hidden)']);
    expect(JSON.stringify(sentEvents())).not.toContain('average');
  });

  test('the list of chosen files hides a remove button, which is named after its file', async () => {
    const scan: ScanFile = {
      key: 'k1', file: new File(['x'], 'Test Student.pdf', { type: 'application/pdf' }), kind: 'pdf', pages: 2, unreadable: false,
    };
    renderAt('/evaluate', <Route path="/evaluate" element={<ScansCard files={[scan]} locked={false} finished={false} />} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Test Student.pdf' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove all' }));
    // The button opens the browser's file window through a hidden file input: that is not a click to keep.
    fireEvent.click(screen.getByRole('button', { name: 'Choose PDF or photos' }));

    expect(await loggedClicks()).toEqual(['(hidden)', 'Remove all', 'Choose PDF or photos']);
    expect(JSON.stringify(sentEvents())).not.toContain('Test Student.pdf');
  });

  test('the drop-downs, the names typed into them and the buttons that take a school off are never recorded', async () => {
    const places: Places = {
      places: [{ state_id: 's1', district: 'Nashik', block: 'Dindori', school: 'Plumtree Secondary' }], grades: [],
    };
    function Form() {
      const [fellow, setFellow] = useState('f1');
      const [school, setSchool] = useState('');
      const [fresh, setFresh] = useState('');
      const [details, setDetails] = useState<BatchDetails>({ ...NO_DETAILS, district: 'Nashik', block: 'Dindori' });
      return (
        <>
          <SelectBox aria-label="Fellow" value={fellow} onChange={setFellow}
            options={[{ value: 'f1', label: 'Fellow Quillfeather (23 students)' }, { value: 'f2', label: 'Fellow Marigold (41 students)' }]} />
          <PickBox value={school} newName={fresh} noun="school" placeholder="School"
            options={[{ value: 'sc1', name: 'Lotus Primary', label: 'Lotus Primary' }]} onPick={setSchool} onNew={setFresh} />
          <DetailFields value={details} places={places} stateId="s1" onChange={patch => setDetails(d => ({ ...d, ...patch }))} />
          <button type="button">Save</button>
        </>
      );
    }
    renderAt('/evaluate', <Route path="/evaluate" element={<Form />} />);

    // The app's own drop-down: open it, choose.
    fireEvent.click(screen.getByRole('combobox', { name: 'Fellow' }));
    fireEvent.click(screen.getByRole('option', { name: /Fellow Marigold/ }));
    // A new school typed into a box with a list, taken from the last row of the list.
    fireEvent.change(screen.getByPlaceholderText('School'), { target: { value: 'Zyxwv Quillfeather' } });
    fireEvent.click(screen.getByRole('option', { name: /Add .Zyxwv Quillfeather. as a new school/ }));
    // A school from the suggestions, added and taken off again.
    fireEvent.click(screen.getByRole('combobox', { name: /Schools at this session/ }));
    fireEvent.click(screen.getByRole('option', { name: /Plumtree Secondary/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Take off Plumtree Secondary' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    // The drop-downs say nothing; taking a school off is the fact of a click, in the words of nobody; Save is Save.
    expect(await loggedClicks()).toEqual(['(hidden)', 'Save']);
  });

  test('the Data page hides the table of students, and a session button keeps its words without the school', async () => {
    renderAt('/data', (
      <>
        <Route path="/data" element={<SubmittedPage />} />
        <Route path="*" element={null} />
      </>
    ));
    fireEvent.click(await screen.findByRole('button', { name: 'Students of ZPPS Example' }));
    fireEvent.click(await screen.findByRole('link', { name: 'Open the sheet of Test Student' }));

    expect(await loggedClicks()).toEqual(['Students', '(hidden)']);
  });
});
