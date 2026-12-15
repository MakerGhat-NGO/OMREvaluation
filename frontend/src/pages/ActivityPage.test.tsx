// The admin's Activity log against a fake API: the shape while it loads, the rows, the filters kept in the address,
// the paging, the downloads, a failed load and slow answers that arrive late. Every name and address here is made up.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import PageSkeleton from '../components/skeletons/PageSkeleton';
import { ACTIVITY_TYPES, ActivityAnswer, ActivityRow } from '../lib/activityLog';
import { api, ApiError, User } from '../lib/api';
import { dayText, todayInIndia } from '../lib/ignite';
import ActivityPage from './ActivityPage';

jest.mock('../lib/api', () => ({
  ...jest.requireActual('../lib/api'),
  api: { get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), del: jest.fn(), upload: jest.fn() },
}));

const TABLE = 'The events of the activity log, newest first';
/** 15 Dec 2026, 10:04:05 am in India, where the tests run (jest.global-setup.js). */
const WHEN = '2026-12-15T04:34:05.123Z';

const person = (name: string, email: string, role: User['role'] = 'teacher'): User => ({
  id: email, email, name, role, status: 'approved', created_at: '2026-10-01T09:00:00Z', approved_by: 'admin@example.org',
});
const admin = person('Test Admin', 'admin@example.org', 'admin');
const teacher = person('Test Teacher', 'teacher@example.org');
const nameless = person('', 'apps@example.org');

const row = (over: Partial<ActivityRow> = {}): ActivityRow => ({
  id: 1, occurred_at: WHEN, user_email: 'teacher@example.org', user_name: 'Test Teacher', user_role: 'teacher', event_type: 'click',
  action: '', target_type: '', target_id: '', route: '/batches/:id', path: '/batches/9f3a1c', method: '', status_code: null,
  label: 'Approve', detail: null, session_id: 'k3j2h1', ...over,
});

/** What each kind of event has, as the server counts it: a kind that is not here has none. */
const COUNTS = { login: 12, page_view: 40, click: 1234, upload: 3, approve: 2 };

const answer = (over: Partial<ActivityAnswer> = {}): ActivityAnswer => ({
  rows: [row()], total: 1, counts: COUNTS, types: ACTIVITY_TYPES, limit: 50, offset: 0, ...over,
});

/** A page of a log of 120 events, as the server would answer for the offset that was asked. */
const pageOf120 = (url: string): ActivityAnswer => {
  const offset = Number(new URLSearchParams(url.split('?')[1]).get('offset') || 0);
  const rows = Array.from({ length: Math.min(50, 120 - offset) }, (_, i) => row({ id: 120 - offset - i, label: `Button ${120 - offset - i}` }));
  return answer({ rows, total: 120, offset });
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Says where the router is, so a test can see what the page put in the address. */
function Where() {
  const here = useLocation();
  return <p data-testid="where">{here.pathname}{here.search}</p>;
}

function show(path = '/activity') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes><Route path="/activity" element={<ActivityPage />} /></Routes>
      <Where />
    </MemoryRouter>,
  );
}

const address = () => screen.getByTestId('where').textContent as string;
const addressParams = () => Object.fromEntries(new URLSearchParams(address().split('?')[1] || ''));
const calls = () => (api.get as jest.Mock).mock.calls.map(c => c[0] as string);
const logCalls = () => calls().filter(u => u.startsWith('/api/activity?'));
const parsed = (url: string) => Object.fromEntries(new URLSearchParams(url.split('?')[1] || ''));
const lastAsked = () => parsed(logCalls()[logCalls().length - 1]);
const bodyRows = () => within(screen.getByRole('table', { name: TABLE })).getAllByRole('row').slice(1);
const cellsOf = (r: HTMLElement) => within(r).getAllByRole('cell');

/** Both of the page's questions get this answer unless a test says otherwise. */
function answerWith(log: (url: string) => unknown = () => answer(), people: unknown = [admin, teacher, nameless]) {
  (api.get as jest.Mock).mockImplementation(async (url: string) => {
    if (url === '/api/users') {
      if (people instanceof Error) throw people;
      return people;
    }
    if (url.startsWith('/api/activity?')) {
      const found = log(url);
      if (found instanceof Error) throw found;
      return found;
    }
    throw new ApiError(404, 'not found');
  });
}

beforeAll(() => {
  Element.prototype.scrollIntoView = () => undefined; // the choice lists scroll their chosen row into view
});

beforeEach(() => {
  (api.get as jest.Mock).mockReset();
  answerWith();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('opening the page', () => {
  it('shows its shape while the first events load, then the events', async () => {
    const first = deferred<ActivityAnswer>();
    answerWith(() => first.promise);
    show();
    expect(screen.getByRole('heading', { level: 1, name: 'Activity log' })).toBeInTheDocument();
    expect(screen.getByText('Loading the activity log…')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
    // The filters do not wait for the events: the kinds of event are there at once, with no counts yet.
    expect(screen.getByRole('button', { name: 'Sign-ins' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Refused' })).toBeInTheDocument();
    await act(async () => {
      first.resolve(answer());
    });
    expect(await screen.findByRole('table', { name: TABLE })).toBeInTheDocument();
    expect(screen.queryByText('Loading the activity log…')).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign-ins (12)' })).toBeInTheDocument();
  });

  it('says what the log is for and that students are never in it', async () => {
    show();
    await screen.findByRole('table');
    expect(screen.getByText('Who did what and when: sign-ins, pages opened, buttons pressed, and every upload, approval, edit and '
      + 'delete. Student names and answers are never recorded here.')).toBeInTheDocument();
  });

  it('asks for the newest 50 events with no filter', async () => {
    show();
    await screen.findByRole('table');
    expect(logCalls()).toEqual(['/api/activity?limit=50']);
    expect(calls()).toContain('/api/users');
    expect(address()).toBe('/activity');
  });

  it('tells which events are on the page', async () => {
    answerWith(pageOf120);
    show();
    expect(await screen.findByText('Showing 1 to 50 of 120 events')).toBeInTheDocument();
  });

  it('has the same title and shape on the opening screen, before the app knows who is signed in', () => {
    render(<PageSkeleton path="/activity" />);
    expect(screen.getByText('Activity log')).toBeInTheDocument();
    expect(screen.getByText(/Who did what and when/)).toBeInTheDocument();
    expect(screen.getByText(/made to be copied into Microsoft Fabric/)).toBeInTheDocument();
    // Nothing in it can be pressed, and a screen reader skips all of it: the opening screen says what is loading.
    expect(screen.queryByRole('button', { hidden: true })).toBeNull();
    expect(screen.queryByRole('link', { hidden: true })).toBeNull();
    expect(screen.queryByRole('heading', { hidden: true })).toBeNull();
  });
});

describe('the rows', () => {
  const events = [
    row({ id: 5 }),
    row({
      id: 4, user_email: 'admin@example.org', user_name: 'Test Admin', user_role: 'admin', event_type: 'upload', action: 'upload_sheet',
      target_type: 'batch', target_id: '9f3a1c', route: '/api/batches/:id/sheets', path: '/api/batches/9f3a1c/sheets', method: 'POST',
      status_code: 200, label: '', detail: { keys: ['fields.Name', 'confirm'], pages: 1, bytes: 140213 },
    }),
    row({
      id: 3, event_type: 'denied', action: 'approve_batch', route: '/api/batches/:id/approve', path: '/api/batches/9f3a1c/approve',
      method: 'POST', status_code: 403, label: '',
    }),
    row({
      id: 2, user_email: 'apps@example.org', user_name: '', event_type: 'login', action: 'session_start', route: '/api/me', path: '/api/me',
      method: 'GET', status_code: 200, label: '',
    }),
    row({
      id: 1, user_email: 'admin@example.org', user_name: 'Test Admin', user_role: 'admin', event_type: 'approve', action: 'approve_batch',
      route: '/api/batches/:id/approve', path: '/api/batches/9f3a1c/approve', method: 'POST', status_code: 200, label: '',
      detail: { keys: ['undo'], undo: true },
    }),
  ];

  it('tells each event: when, who, what kind, what happened, where, and the details', async () => {
    answerWith(() => answer({ rows: events, total: 5 }));
    show();
    await screen.findByRole('table', { name: TABLE });
    const [click, upload, , login, undo] = bodyRows();

    // The person's own time, in words, with the exact moment in the time element.
    const when = within(cellsOf(click)[0]).getByText('15 Dec 2026, 10:04:05 am');
    expect(when.tagName).toBe('TIME');
    expect(when).toHaveAttribute('datetime', WHEN);
    expect(when).toHaveAttribute('title', WHEN);
    expect(cellsOf(click)[2]).toHaveTextContent('Clicks');
    expect(within(cellsOf(click)[2]).getByText('Clicks')).toHaveClass('pill', 'tone-neutral');
    expect(cellsOf(click)[3]).toHaveTextContent('Pressed "Approve"');
    // The route is shown, so the id does not clutter; the address as it was is a hover away.
    const where = within(cellsOf(click)[4]).getByText('/batches/:id');
    expect(where).toHaveAttribute('title', '/batches/9f3a1c');
    expect(where).toHaveClass('text-muted');
    expect(cellsOf(click)[5]).toBeEmptyDOMElement();

    expect(within(cellsOf(upload)[2]).getByText('Uploads')).toHaveClass('pill', 'tone-neutral');
    expect(cellsOf(upload)[3]).toHaveTextContent('Added sheets to a session');
    expect(within(cellsOf(upload)[4]).getByText('/api/batches/:id/sheets')).toHaveAttribute('title', '/api/batches/9f3a1c/sheets');
    expect(cellsOf(upload)[5]).toHaveTextContent('fields.Name, confirm, pages 1, bytes 140213');

    expect(cellsOf(login)[3]).toHaveTextContent('Signed in');
    expect(within(cellsOf(login)[2]).getByText('Sign-ins')).toHaveClass('tone-neutral');
    expect(cellsOf(undo)[3]).toHaveTextContent('Took back the approval of a session');
    expect(within(cellsOf(undo)[2]).getByText('Approvals')).toHaveClass('tone-fine');
    expect(cellsOf(undo)[5]).toHaveTextContent('undo, undo true');
  });

  it('says in the words of the contract that a request was refused', async () => {
    answerWith(() => answer({ rows: events, total: 5 }));
    show();
    await screen.findByRole('table', { name: TABLE });
    const denied = bodyRows()[2];
    expect(cellsOf(denied)[3]).toHaveTextContent('Was refused: not allowed');
    expect(within(cellsOf(denied)[2]).getByText('Refused')).toHaveClass('pill', 'tone-check');
  });

  it('shows a name with the email under it, and the email alone when there is no name', async () => {
    answerWith(() => answer({
      rows: [row({ id: 3 }), row({ id: 2, user_email: 'apps@example.org', user_name: '' }),
        row({ id: 1, user_email: 'zed@example.org', user_name: 'unknown' })],
      total: 3,
    }));
    show();
    await screen.findByRole('table', { name: TABLE });
    const [named, none, unknown] = bodyRows();
    expect(cellsOf(named)[1]).toHaveTextContent(/^Test Teacherteacher@example\.org$/);
    expect(within(cellsOf(named)[1]).getByText('teacher@example.org')).toHaveClass('text-muted');
    expect(within(cellsOf(named)[1]).getByText('Test Teacher')).not.toHaveClass('text-muted');
    expect(cellsOf(none)[1]).toHaveTextContent(/^apps@example\.org$/);
    // "unknown" is what the sign-in sends when it knows no name.
    expect(cellsOf(unknown)[1]).toHaveTextContent(/^zed@example\.org$/);
  });

  it('has a caption for screen readers, column headings and labelled controls', async () => {
    show();
    const table = await screen.findByRole('table', { name: TABLE });
    expect(screen.getByText(TABLE)).toHaveClass('sr-only');
    expect(within(table).getAllByRole('columnheader').map(h => h.textContent))
      .toEqual(['When', 'Person', 'Event', 'What happened', 'Where', 'Details']);
    expect(screen.getByRole('region', { name: 'Filters' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Person' })).toBeInTheDocument();
    expect(screen.getByLabelText('From the day')).toBeInTheDocument();
    expect(screen.getByLabelText('To the day')).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Search' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Kinds of event' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Newer' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Older' })).toBeInTheDocument();
  });

  it('says so when no event matches', async () => {
    answerWith(() => answer({ rows: [], total: 0, counts: {} }));
    show();
    expect(await screen.findByText('No events match these filters.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear the filters' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Older' })).toBeNull();
    // Every kind of event is still there to choose, with none of them.
    expect(screen.getByRole('button', { name: 'Uploads (0)' })).toBeInTheDocument();
  });

  it('offers to clear the filters when they leave nothing', async () => {
    answerWith(() => answer({ rows: [], total: 0, counts: {} }));
    show('/activity?q=nothing');
    expect(await screen.findByText('No events match these filters.')).toBeInTheDocument();
    expect(screen.getByText('Change or clear a filter to see more.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear the filters' }));
    await waitFor(() => expect(lastAsked()).toEqual({ limit: '50' }));
  });
});

describe('the kinds of event', () => {
  it('puts the count of each kind on its chip, and keeps a kind that has none', async () => {
    show();
    await screen.findByRole('button', { name: 'Clicks (1,234)' });
    const chips = within(screen.getByRole('group', { name: 'Kinds of event' })).getAllByRole('button');
    expect(chips.map(c => c.textContent)).toEqual([
      'Sign-ins (12)', 'Sign-outs (0)', 'New accounts (0)', 'Pages opened (40)', 'Clicks (1,234)', 'Uploads (3)', 'Created (0)', 'Edits (0)',
      'Deletes (0)', 'Approvals (2)', 'Sent back (0)', 'Submitted (0)', 'Downloads (0)', 'Refused (0)',
    ]);
    chips.forEach(c => expect(c).toHaveAttribute('aria-pressed', 'false'));
  });

  it('uses the kinds and the words the server sent', async () => {
    answerWith(() => answer({
      types: [{ value: 'login', label: 'Visits' }, { value: 'click', label: 'Presses' }, { value: 'brand_new', label: 'Brand new' }],
      counts: { login: 2, brand_new: 5 },
      rows: [row({ id: 2, event_type: 'brand_new', action: 'do_it', label: '' }), row({ id: 1 })],
      total: 2,
    }));
    show();
    await screen.findByRole('button', { name: 'Visits (2)' });
    expect(within(screen.getByRole('group', { name: 'Kinds of event' })).getAllByRole('button').map(c => c.textContent))
      .toEqual(['Visits (2)', 'Presses (0)', 'Brand new (5)']);
    const [fresh, press] = bodyRows();
    expect(within(cellsOf(fresh)[2]).getByText('Brand new')).toBeInTheDocument();
    expect(cellsOf(fresh)[3]).toHaveTextContent('Brand new do it');
    expect(within(cellsOf(press)[2]).getByText('Presses')).toBeInTheDocument();
  });

  it('asks for the kinds that are switched on, any of them, and keeps them in the address', async () => {
    show();
    await screen.findByRole('table');
    fireEvent.click(screen.getByRole('button', { name: 'Uploads (3)' }));
    await waitFor(() => expect(lastAsked()).toEqual({ type: 'upload', limit: '50' }));
    expect(addressParams()).toEqual({ type: 'upload' });
    expect(screen.getByRole('button', { name: 'Uploads (3)' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Sign-ins (12)' }));
    await waitFor(() => expect(lastAsked()).toEqual({ type: 'upload,login', limit: '50' }));
    expect(addressParams()).toEqual({ type: 'upload,login' });

    // Switching one off leaves the other.
    fireEvent.click(screen.getByRole('button', { name: 'Uploads (3)' }));
    await waitFor(() => expect(lastAsked()).toEqual({ type: 'login', limit: '50' }));
    expect(screen.getByRole('button', { name: 'Uploads (3)' })).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'Sign-ins (12)' }));
    await waitFor(() => expect(lastAsked()).toEqual({ limit: '50' }));
    expect(address()).toBe('/activity');
  });

  it('has the kinds from the address switched on', async () => {
    show('/activity?type=login,upload');
    await screen.findByRole('table');
    expect(lastAsked()).toEqual({ type: 'login,upload', limit: '50' });
    expect(screen.getByRole('button', { name: 'Sign-ins (12)' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Uploads (3)' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Clicks (1,234)' })).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('the person', () => {
  it('lists everyone from the people of the app, by name, with the email as the value', async () => {
    show();
    await screen.findByRole('table');
    fireEvent.click(screen.getByRole('combobox', { name: 'Person' }));
    expect(await screen.findByRole('option', { name: 'Test Teacher (teacher@example.org)' })).toBeInTheDocument();
    expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual([
      'Everyone', 'apps@example.org', 'Test Admin (admin@example.org)', 'Test Teacher (teacher@example.org)',
    ]);
    expect(calls()).toContain('/api/users');
  });

  it('asks for one person when the person is chosen, and for everyone when Everyone is', async () => {
    show();
    await screen.findByRole('table');
    fireEvent.click(screen.getByRole('combobox', { name: 'Person' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Test Teacher (teacher@example.org)' }));
    await waitFor(() => expect(lastAsked()).toEqual({ user: 'teacher@example.org', limit: '50' }));
    expect(addressParams()).toEqual({ user: 'teacher@example.org' });
    expect(screen.getByRole('combobox', { name: 'Person' })).toHaveTextContent('Test Teacher (teacher@example.org)');

    fireEvent.click(screen.getByRole('combobox', { name: 'Person' }));
    fireEvent.click(screen.getByRole('option', { name: 'Everyone' }));
    await waitFor(() => expect(lastAsked()).toEqual({ limit: '50' }));
    expect(address()).toBe('/activity');
  });

  it('keeps the click on the person box out of the log, as it shows people\'s names', async () => {
    show();
    await screen.findByRole('table');
    // The tracker writes a click inside an element marked data-private as "(hidden)".
    // eslint-disable-next-line testing-library/no-node-access
    expect(screen.getByRole('combobox', { name: 'Person' }).closest('[data-private]')).not.toBeNull();
  });

  it('still shows the log, and the person from the address, when the list of people cannot be loaded', async () => {
    answerWith(() => answer(), new ApiError(500, 'boom'));
    show('/activity?user=gone%40example.org');
    await screen.findByRole('table', { name: TABLE });
    expect(lastAsked()).toEqual({ user: 'gone@example.org', limit: '50' });
    expect(screen.getByRole('combobox', { name: 'Person' })).toHaveTextContent('gone@example.org');
    expect(await screen.findByText('The list of people could not be loaded.')).toBeInTheDocument();
    expect(screen.queryByText(/could not be loaded\. The/)).toBeNull();

    // Refresh asks for the people again, and the note goes.
    answerWith();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.queryByText('The list of people could not be loaded.')).toBeNull());
    fireEvent.click(screen.getByRole('combobox', { name: 'Person' }));
    expect(await screen.findByRole('option', { name: 'Test Admin (admin@example.org)' })).toBeInTheDocument();
  });
});

describe('the days', () => {
  it('asks for the days from the address, and changes the first day from its calendar', async () => {
    show('/activity?from=2026-12-02&to=2026-12-10');
    await screen.findByRole('table');
    expect(lastAsked()).toEqual({ from: '2026-12-02', to: '2026-12-10', limit: '50' });
    expect(screen.getByLabelText('From the day')).toHaveTextContent('2 Dec 2026');
    expect(screen.getByLabelText('To the day')).toHaveTextContent('10 Dec 2026');

    fireEvent.click(screen.getByLabelText('From the day'));
    const calendar = screen.getByRole('dialog', { name: 'From the day: pick a day' });
    // The first day cannot come after the last.
    expect(within(calendar).getByRole('button', { name: dayText('2026-12-11') })).toBeDisabled();
    fireEvent.click(within(calendar).getByRole('button', { name: dayText('2026-12-05') }));
    await waitFor(() => expect(lastAsked()).toEqual({ from: '2026-12-05', to: '2026-12-10', limit: '50' }));
    expect(addressParams()).toEqual({ from: '2026-12-05', to: '2026-12-10' });
    expect(screen.getByLabelText('From the day')).toHaveTextContent('5 Dec 2026');
  });

  it('sets the last day to today from its calendar, and clears it again', async () => {
    show();
    await screen.findByRole('table');
    fireEvent.click(screen.getByLabelText('To the day'));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'To the day: pick a day' })).getByRole('button', { name: 'Today' }));
    await waitFor(() => expect(lastAsked()).toEqual({ to: todayInIndia(), limit: '50' }));
    expect(addressParams()).toEqual({ to: todayInIndia() });

    fireEvent.click(screen.getByLabelText('To the day'));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'To the day: pick a day' })).getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(lastAsked()).toEqual({ limit: '50' }));
    expect(address()).toBe('/activity');
  });
});

describe('the search', () => {
  it('asks 350 ms after the typing stops, not before, and puts the words in the address', async () => {
    jest.useFakeTimers();
    show();
    await screen.findByRole('table');
    const asks = logCalls().length;
    const box = screen.getByRole('searchbox', { name: 'Search' });

    fireEvent.change(box, { target: { value: 'appr' } });
    act(() => {
      jest.advanceTimersByTime(300);
    });
    // More typing starts the wait again.
    fireEvent.change(box, { target: { value: ' approve ' } });
    act(() => {
      jest.advanceTimersByTime(349);
    });
    expect(logCalls()).toHaveLength(asks);
    expect(address()).toBe('/activity');
    act(() => {
      jest.advanceTimersByTime(1);
    });
    await waitFor(() => expect(lastAsked()).toEqual({ q: 'approve', limit: '50' }));
    expect(logCalls()).toHaveLength(asks + 1);
    expect(addressParams()).toEqual({ q: 'approve' });
  });

  it('keeps a space typed after a word, so the next word can be typed after it', async () => {
    jest.useFakeTimers();
    show();
    await screen.findByRole('table');
    const box = screen.getByRole('searchbox', { name: 'Search' });
    fireEvent.change(box, { target: { value: 'approve ' } });
    act(() => {
      jest.advanceTimersByTime(400);
    });
    await waitFor(() => expect(addressParams()).toEqual({ q: 'approve' }));
    // The address holds the word trimmed; the box still holds what was typed.
    expect(box).toHaveValue('approve ');
    fireEvent.change(box, { target: { value: 'approve batch' } });
    act(() => {
      jest.advanceTimersByTime(400);
    });
    await waitFor(() => expect(addressParams()).toEqual({ q: 'approve batch' }));
    expect(box).toHaveValue('approve batch');
  });

  it('shows the words from the address in the box, and empties the box with the filters', async () => {
    show('/activity?q=approve');
    await screen.findByRole('table');
    expect(lastAsked()).toEqual({ q: 'approve', limit: '50' });
    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveValue('approve');
    fireEvent.click(screen.getByRole('button', { name: 'Clear the filters' }));
    await waitFor(() => expect(lastAsked()).toEqual({ limit: '50' }));
    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'Clear the filters' })).toBeNull();
  });
});

describe('the filters in the address', () => {
  it('drops what the server would refuse, so a bad link still shows the log', async () => {
    show('/activity?type=nonsense,login&from=yesterday&to=2026-02-31&user=Teacher%40Example.org');
    await screen.findByRole('table');
    expect(logCalls()).toEqual(['/api/activity?user=teacher%40example.org&type=login&limit=50']);
    expect(screen.getByRole('button', { name: 'Sign-ins (12)' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('From the day')).toHaveTextContent('Pick a day');
    expect(screen.getByLabelText('To the day')).toHaveTextContent('Pick a day');
  });

  it('clears every filter at once and goes back to the first page', async () => {
    show('/activity?user=teacher%40example.org&type=login&from=2026-12-01&to=2026-12-10&q=approve&offset=50');
    await screen.findByRole('table');
    fireEvent.click(screen.getByRole('button', { name: 'Clear the filters' }));
    await waitFor(() => expect(lastAsked()).toEqual({ limit: '50' }));
    expect(address()).toBe('/activity');
  });
});

describe('the pages', () => {
  it('goes to older events and back to newer ones, 50 at a time', async () => {
    answerWith(pageOf120);
    show();
    expect(await screen.findByText('Showing 1 to 50 of 120 events')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Newer' })).toHaveAttribute('aria-disabled', 'true');
    expect(lastAsked()).toEqual({ limit: '50' });

    fireEvent.click(screen.getByRole('button', { name: 'Older' }));
    expect(await screen.findByText('Showing 51 to 100 of 120 events')).toBeInTheDocument();
    expect(lastAsked()).toEqual({ offset: '50', limit: '50' });
    expect(addressParams()).toEqual({ offset: '50' });
    expect(screen.getByText('Pressed "Button 70"')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Older' }));
    expect(await screen.findByText('Showing 101 to 120 of 120 events')).toBeInTheDocument();
    expect(lastAsked()).toEqual({ offset: '100', limit: '50' });
    expect(screen.getByRole('button', { name: 'Older' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Newer' })).toHaveAttribute('aria-disabled', 'false');

    fireEvent.click(screen.getByRole('button', { name: 'Newer' }));
    expect(await screen.findByText('Showing 51 to 100 of 120 events')).toBeInTheDocument();
    expect(addressParams()).toEqual({ offset: '50' });
    fireEvent.click(screen.getByRole('button', { name: 'Newer' }));
    expect(await screen.findByText('Showing 1 to 50 of 120 events')).toBeInTheDocument();
    // The first page has no offset in the question or the address.
    expect(lastAsked()).toEqual({ limit: '50' });
    expect(address()).toBe('/activity');
  });

  it('keeps the focus on a paging button that has nowhere further to go, and tells a screen reader the page', async () => {
    jest.useFakeTimers();
    answerWith(pageOf120);
    show();
    await screen.findByRole('table');
    expect(screen.getByRole('status')).toHaveTextContent('120 events match. Page 1 of 3');
    // Newer is off on the first page, but it is not "disabled": a button that went off under the focus would lose it.
    const newer = screen.getByRole('button', { name: 'Newer' });
    expect(newer).toHaveAttribute('aria-disabled', 'true');
    expect(newer).toBeEnabled();
    fireEvent.click(newer);
    expect(lastAsked()).toEqual({ limit: '50' });

    for (const [text, page] of [['Showing 51 to 100 of 120 events', 2], ['Showing 101 to 120 of 120 events', 3]] as const) {
      const older = screen.getByRole('button', { name: 'Older' });
      older.focus();
      fireEvent.click(older);
      await screen.findByText(text);
      act(() => {
        jest.advanceTimersByTime(900);
      });
      expect(screen.getByRole('status')).toHaveTextContent(`120 events match. Page ${page} of 3`);
    }
    // On the last page Older is off and still has the focus; pressing it asks for nothing more.
    const last = screen.getByRole('button', { name: 'Older' });
    expect(last).toHaveAttribute('aria-disabled', 'true');
    expect(last).toHaveFocus();
    fireEvent.click(last);
    expect(lastAsked()).toEqual({ offset: '100', limit: '50' });
  });

  it('goes back to the first page when a filter changes', async () => {
    answerWith(pageOf120);
    show('/activity?offset=50');
    expect(await screen.findByText('Showing 51 to 100 of 120 events')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clicks (1,234)' }));
    await waitFor(() => expect(lastAsked()).toEqual({ type: 'click', limit: '50' }));
    expect(addressParams()).toEqual({ type: 'click' });
  });

  it('goes back to the first page when the address is past the end', async () => {
    answerWith(url => (url.includes('offset=200') ? answer({ rows: [], total: 30, offset: 200 }) : answer({ total: 30 })));
    show('/activity?offset=200');
    await waitFor(() => expect(address()).toBe('/activity'));
    expect(await screen.findByRole('table', { name: TABLE })).toBeInTheDocument();
    expect(screen.queryByText('No events match these filters.')).toBeNull();
    expect(lastAsked()).toEqual({ limit: '50' });
  });
});

describe('the downloads', () => {
  it('are plain links to the CSV and the Excel file, with no filters when none is on', async () => {
    show();
    await screen.findByRole('table');
    const csv = screen.getByRole('link', { name: 'Download CSV' });
    const xlsx = screen.getByRole('link', { name: 'Download Excel' });
    expect(csv).toHaveAttribute('href', '/api/activity.csv');
    expect(csv).toHaveAttribute('download');
    expect(xlsx).toHaveAttribute('href', '/api/activity.xlsx');
    expect(xlsx).toHaveAttribute('download');
    expect(screen.getByText('The CSV has one row per event and times in UTC. It is made to be copied into Microsoft Fabric.'))
      .toBeInTheDocument();
  });

  it('carry the filters that are on, and never the page', async () => {
    show('/activity?user=teacher%40example.org&type=login,upload&from=2026-12-01&to=2026-12-10&q=approve&offset=50');
    await screen.findByRole('table');
    const query = 'user=teacher%40example.org&type=login%2Cupload&from=2026-12-01&to=2026-12-10&q=approve';
    expect(screen.getByRole('link', { name: 'Download CSV' })).toHaveAttribute('href', `/api/activity.csv?${query}`);
    expect(screen.getByRole('link', { name: 'Download Excel' })).toHaveAttribute('href', `/api/activity.xlsx?${query}`);
  });

  it('turn the Excel one off, and say why, when more rows match than an Excel file takes', async () => {
    answerWith(() => answer({ total: 250000, xlsx_max_rows: 100000 }));
    show();
    await screen.findByRole('table');
    const excel = screen.getByRole('button', { name: 'Download Excel' });
    expect(excel).toBeDisabled();
    expect(excel).toHaveAccessibleDescription('Excel holds at most 1,00,000 rows. Narrow the dates or download the CSV.');
    expect(screen.queryByRole('link', { name: 'Download Excel' })).toBeNull();
    // The CSV has no such limit.
    expect(screen.getByRole('link', { name: 'Download CSV' })).toHaveAttribute('href', '/api/activity.csv');
  });

  it('keep the Excel one on up to the limit, and use the usual limit when the server does not say', async () => {
    answerWith(() => answer({ total: 100000, xlsx_max_rows: 100000 }));
    const { unmount } = show();
    await screen.findByRole('table');
    expect(screen.getByRole('link', { name: 'Download Excel' })).toHaveAttribute('href', '/api/activity.xlsx');
    expect(screen.queryByText(/Excel holds at most/)).toBeNull();
    unmount();

    // An older server sends no limit: 100,000 is assumed.
    answerWith(() => answer({ total: 100001 }));
    show();
    await screen.findByRole('table');
    expect(screen.getByRole('button', { name: 'Download Excel' })).toBeDisabled();
  });

  it('follow the filters as they change', async () => {
    show();
    await screen.findByRole('table');
    fireEvent.click(screen.getByRole('button', { name: 'Uploads (3)' }));
    await waitFor(() => expect(screen.getByRole('link', { name: 'Download CSV' })).toHaveAttribute('href', '/api/activity.csv?type=upload'));
    expect(screen.getByRole('link', { name: 'Download Excel' })).toHaveAttribute('href', '/api/activity.xlsx?type=upload');
  });
});

describe('when the log cannot be loaded', () => {
  it('says so, keeps the filters to change, and offers to try again', async () => {
    answerWith(() => new ApiError(500, 'boom'));
    show();
    expect(await screen.findByText(/The activity log could not be loaded\./)).toBeInTheDocument();
    expect(screen.getByText(/The server had a problem/)).toBeInTheDocument();
    expect(screen.queryByText('Loading the activity log…')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByRole('button', { name: 'Uploads' })).toBeInTheDocument();

    answerWith();
    fireEvent.click(screen.getByRole('button', { name: /Try again/ }));
    expect(await screen.findByRole('table', { name: TABLE })).toBeInTheDocument();
    expect(screen.queryByText(/could not be loaded/)).toBeNull();
  });

  it('says the server\'s reason when the filters were refused', async () => {
    answerWith(() => new ApiError(400, 'bad day'));
    show();
    expect(await screen.findByText(/The activity log could not be loaded\. Bad day\./)).toBeInTheDocument();
  });

  it('keeps the events that are on the page when a later load fails, and says they may be out of date', async () => {
    show();
    await screen.findByRole('table');
    answerWith(() => new ApiError(500, 'boom'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText(/The log could not be refreshed, so it may be out of date\./)).toBeInTheDocument();
    expect(screen.getByRole('table', { name: TABLE })).toBeInTheDocument();

    answerWith();
    fireEvent.click(screen.getByRole('button', { name: /Try again/ }));
    await waitFor(() => expect(screen.queryByText(/could not be refreshed/)).toBeNull());
  });

  it('loads again when Refresh is pressed', async () => {
    show();
    await screen.findByRole('table');
    expect(logCalls()).toHaveLength(1);
    answerWith(() => answer({ rows: [row({ id: 9, label: 'Older' })], total: 1 }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('Pressed "Older"')).toBeInTheDocument();
    expect(logCalls()).toHaveLength(2);
    expect(logCalls()[1]).toBe(logCalls()[0]);
  });
});

describe('slow answers', () => {
  it('never lets an old slow answer replace a newer one', async () => {
    const slow = deferred<ActivityAnswer>();
    const quick = deferred<ActivityAnswer>();
    answerWith(url => (url.includes('type=upload') ? quick.promise : slow.promise));
    show();
    // The first page is still on its way when a kind of event is chosen.
    fireEvent.click(screen.getByRole('button', { name: 'Uploads' }));
    await waitFor(() => expect(logCalls()).toHaveLength(2));
    await act(async () => {
      quick.resolve(answer({ rows: [row({ id: 7, event_type: 'upload', action: 'upload_sheet', label: '' })] }));
    });
    expect(await screen.findByText('Added sheets to a session')).toBeInTheDocument();

    // The slow first answer comes last and is ignored.
    await act(async () => {
      slow.resolve(answer({ rows: [row({ id: 8, label: 'Approve' })] }));
    });
    expect(screen.getByText('Added sheets to a session')).toBeInTheDocument();
    expect(screen.queryByText('Pressed "Approve"')).toBeNull();
    expect(screen.getByRole('button', { name: 'Uploads (3)' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('never lets an old answer that fails speak over a newer one that worked', async () => {
    const slow = deferred<ActivityAnswer>();
    answerWith(url => (url.includes('type=upload') ? answer({ rows: [row({ id: 7, label: 'Newer one' })] }) : slow.promise));
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Uploads' }));
    expect(await screen.findByText('Pressed "Newer one"')).toBeInTheDocument();
    await act(async () => {
      slow.reject(new ApiError(500, 'boom'));
    });
    expect(screen.queryByText(/could not be/)).toBeNull();
    expect(screen.getByText('Pressed "Newer one"')).toBeInTheDocument();
  });
});
