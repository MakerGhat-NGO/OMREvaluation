// The activity log's helpers: the sentence for every kind of row, the address and the query, the local time, the
// text of the details and the names of the people. Every name and address here is made up.
import { ApiError } from './api';
import {
  ACTIVITY_PAGE, ACTIVITY_TYPES, ActivityRow, activityFiltersFromParams, activityQuery, cleanName, countText, detailText,
  exportHref, hasFilters, isDay, liveText, NO_ACTIVITY_FILTERS, personChoices, personLabel, problemText, rangeText, toneOf,
  typeLabel, whatPhrase, whenText,
} from './activityLog';

const row = (over: Partial<ActivityRow> = {}): ActivityRow => ({
  id: 1, occurred_at: '2026-12-15T04:34:05.123Z', user_email: 'teacher@example.org', user_name: 'Test Teacher', user_role: 'teacher',
  event_type: 'edit', action: '', target_type: '', target_id: '', route: '', path: '', method: '', status_code: null, label: '',
  detail: null, session_id: '', ...over,
});

describe('what happened, in plain words', () => {
  /** Each kind of row from the contract: what the server wrote, and the sentence for it. */
  const SENTENCES: [Partial<ActivityRow>, string][] = [
    // Written by the server about the visit
    [{ event_type: 'login', action: 'session_start' }, 'Signed in'],
    // A session asked for again with school details it did not have is an edit, not a new session
    [{ event_type: 'edit', action: 'create_batch' }, 'Added school details to a session'],
    [{ event_type: 'create', action: 'create_batch' }, 'Started a session'],
    [{ event_type: 'signup', action: 'new_account' }, 'Signed up for an account'],
    // Written by the page
    [{ event_type: 'logout' }, 'Pressed Sign out'],
    [{ event_type: 'logout', action: 'sign_out' }, 'Pressed Sign out'],
    [{ event_type: 'page_view', route: '/evaluate', path: '/evaluate' }, 'Opened Check sheets'],
    [{ event_type: 'page_view', route: '/tests', path: '/tests' }, 'Opened Answer keys'],
    [{ event_type: 'page_view', route: '/batches', path: '/batches' }, 'Opened Results'],
    [{ event_type: 'page_view', route: '/batches/:id', path: '/batches/9f3a1c' }, "Opened a session's results"],
    [{ event_type: 'page_view', route: '/data', path: '/data' }, 'Opened Submitted data'],
    [{ event_type: 'page_view', route: '/users', path: '/users' }, 'Opened Users'],
    [{ event_type: 'page_view', route: '/activity', path: '/activity' }, 'Opened Activity log'],
    [{ event_type: 'page_view', route: '/somewhere/else', path: '/somewhere/else' }, 'Opened /somewhere/else'],
    [{ event_type: 'page_view', route: '', path: '/users' }, 'Opened Users'],
    [{ event_type: 'page_view', route: '/data/', path: '/data/' }, 'Opened Submitted data'],
    [{ event_type: 'click', label: 'Approve' }, 'Pressed "Approve"'],
    [{ event_type: 'click', action: 'sign_out', label: 'Sign out' }, 'Pressed "Sign out"'],
    [{ event_type: 'click', action: 'account_menu', label: 'Test Admin' }, 'Opened the account menu'],
    [{ event_type: 'click', label: '(hidden)' }, 'Pressed a button'],
    [{ event_type: 'click', label: '' }, 'Pressed a button'],
    // Uploads
    [{ event_type: 'upload', action: 'upload_sheet' }, 'Added sheets to a session'],
    [{ event_type: 'upload', action: 'ignite_import' }, 'Loaded the dashboard sheet'],
    [{ event_type: 'upload', action: 'load_old_sheet' }, 'Loaded the old master sheet'],
    // Made
    [{ event_type: 'create', action: 'create_batch' }, 'Started a session'],
    [{ event_type: 'create', action: 'create_test' }, 'Made an answer key'],
    [{ event_type: 'create', action: 'create_state' }, 'Added a state'],
    [{ event_type: 'create', action: 'add_district' }, 'Added a district'],
    [{ event_type: 'create', action: 'add_block' }, 'Added a block'],
    [{ event_type: 'create', action: 'ignite_publish' }, 'Published to the dashboard'],
    // Changed
    [{ event_type: 'edit', action: 'update_batch_details' }, "Changed a session's details"],
    [{ event_type: 'edit', action: 'correct_sheet' }, 'Changed a sheet'],
    [{ event_type: 'edit', action: 'finish_batch' }, 'Finished checking a session'],
    [{ event_type: 'edit', action: 'update_test' }, 'Changed an answer key'],
    [{ event_type: 'edit', action: 'set_test_ignite' }, "Changed an answer key's settings"],
    [{ event_type: 'edit', action: 'update_user' }, "Changed a person's account"],
    [{ event_type: 'edit', action: 'update_district' }, 'Changed a district'],
    [{ event_type: 'edit', action: 'update_block' }, 'Changed a block'],
    [{ event_type: 'edit', action: 'set_ignite_settings' }, 'Changed the dashboard settings'],
    [{ event_type: 'edit', action: 'set_batch_on_dashboard' }, 'Changed whether a session counts on the dashboard'],
    [{ event_type: 'edit', action: 'mark_top' }, 'Marked a top student'],
    [{ event_type: 'edit', action: 'restore_snapshot' }, 'Restored a dashboard snapshot'],
    [{ event_type: 'edit', action: 'set_reach' }, 'Typed the students reached for a block'],
    // Removed
    [{ event_type: 'delete', action: 'delete_batch' }, 'Deleted a session'],
    [{ event_type: 'delete', action: 'delete_district' }, 'Deleted a district'],
    [{ event_type: 'delete', action: 'delete_block' }, 'Deleted a block'],
    [{ event_type: 'delete', action: 'remove_old_sheet' }, 'Removed the old master sheet'],
    // Approval
    [{ event_type: 'approve', action: 'approve_batch' }, 'Approved a session'],
    [{ event_type: 'approve', action: 'approve_batch', detail: { undo: false } }, 'Approved a session'],
    [{ event_type: 'approve', action: 'approve_batch', detail: { undo: true } }, 'Took back the approval of a session'],
    [{ event_type: 'approve', action: 'update_user', detail: { keys: ['status'], status: 'approved' } }, "Approved a person's account"],
    [{ event_type: 'send_back', action: 'reopen_batch' }, 'Sent a session back to the fellow'],
    [{ event_type: 'submit', action: 'submit_batch' }, 'Submitted a session'],
    // Downloads
    [{ event_type: 'export', action: 'results_csv' }, "Downloaded a session's results"],
    [{ event_type: 'export', action: 'results_xlsx' }, "Downloaded a session's results"],
    [{ event_type: 'export', action: 'submitted_students_csv' }, 'Downloaded the Data page'],
    [{ event_type: 'export', action: 'submitted_students_xlsx' }, 'Downloaded the Data page'],
    [{ event_type: 'export', action: 'activity_csv' }, 'Downloaded the activity log'],
    [{ event_type: 'export', action: 'activity_xlsx' }, 'Downloaded the activity log'],
    // Refused, whatever the action
    [{ event_type: 'denied', action: 'approve_batch' }, 'Was refused: not allowed'],
    [{ event_type: 'denied', action: 'activity_csv', detail: { undo: true } }, 'Was refused: not allowed'],
    [{ event_type: 'denied', action: '' }, 'Was refused: not allowed'],
    // Anything else: the type, then the action in words
    [{ event_type: 'edit', action: 'brand_new_thing' }, 'Edits brand new thing'],
    [{ event_type: 'create', action: 'add_widget' }, 'Created add widget'],
    [{ event_type: 'upload', action: '' }, 'Uploads'],
    [{ event_type: 'something_new', action: 'do_it' }, 'something_new do it'],
    // A name that is also the name of a property of every object is only an action
    [{ event_type: 'edit', action: 'constructor' }, 'Edits constructor'],
  ];

  test.each(SENTENCES)('%j is told as: %s', (over, expected) => {
    expect(whatPhrase(row(over))).toBe(expected);
  });

  it('keeps no full stop and no dash in any sentence', () => {
    SENTENCES.forEach(([over]) => {
      const said = whatPhrase(row(over));
      expect(said).not.toMatch(/\.$/);
      expect(said).not.toMatch(/[\u2014\u2013]/);
    });
  });

  it('uses the names the server gave the types when it is told them', () => {
    expect(whatPhrase(row({ event_type: 'edit', action: 'brand_new_thing' }), { edit: 'Changes' })).toBe('Changes brand new thing');
  });

  it('needs only the fields it reads', () => {
    expect(whatPhrase({ event_type: 'click', action: '', label: 'Older' })).toBe('Pressed "Older"');
    expect(whatPhrase({ event_type: 'page_view', action: '' })).toBe('Opened a page');
  });
});

describe('the event types', () => {
  it('lists the fourteen types of the contract, each with its words', () => {
    expect(ACTIVITY_TYPES.map(t => t.value)).toEqual(['login', 'logout', 'signup', 'page_view', 'click', 'upload', 'create', 'edit',
      'delete', 'approve', 'send_back', 'submit', 'export', 'denied']);
    expect(ACTIVITY_TYPES.map(t => t.label)).toEqual(['Sign-ins', 'Sign-outs', 'New accounts', 'Pages opened', 'Clicks', 'Uploads',
      'Created', 'Edits', 'Deletes', 'Approvals', 'Sent back', 'Submitted', 'Downloads', 'Refused']);
  });

  it('names a type from the server, else from the list, else as it is', () => {
    expect(typeLabel('login', { login: 'Visits' })).toBe('Visits');
    expect(typeLabel('login')).toBe('Sign-ins');
    expect(typeLabel('something_new')).toBe('something_new');
  });

  it('colours approvals, submits and downloads green, a refusal amber and the rest plain', () => {
    expect(['approve', 'submit', 'export'].map(toneOf)).toEqual(['tone-fine', 'tone-fine', 'tone-fine']);
    expect(toneOf('denied')).toBe('tone-check');
    expect(['login', 'logout', 'signup', 'page_view', 'click', 'upload', 'create', 'edit', 'delete', 'send_back', 'x'].map(toneOf))
      .toEqual(Array(11).fill('tone-neutral'));
  });
});

describe('the filters and the query', () => {
  const on = { user: 'teacher@example.org', type: ['login', 'upload'], from: '2026-12-01', to: '2026-12-15', q: 'a b' };

  it('reads the filters from the address', () => {
    const f = activityFiltersFromParams(new URLSearchParams(
      'user=teacher@example.org&type=login,upload&from=2026-12-01&to=2026-12-15&q=approve&offset=50'));
    expect(f).toEqual({ user: 'teacher@example.org', type: ['login', 'upload'], from: '2026-12-01', to: '2026-12-15', q: 'approve' });
    expect(activityFiltersFromParams(new URLSearchParams(''))).toEqual(NO_ACTIVITY_FILTERS);
  });

  it('drops what the server would refuse, so a bad link still shows the page', () => {
    const f = activityFiltersFromParams(new URLSearchParams(
      'user= Teacher@Example.org &type=login,nonsense,,upload,login&from=yesterday&to=2026-02-31&q=%20approve%20'));
    expect(f).toEqual({ user: 'teacher@example.org', type: ['login', 'upload'], from: '', to: '', q: 'approve' });
    // The types the server lists are the ones that count.
    expect(activityFiltersFromParams(new URLSearchParams('type=login,brand_new'), ['brand_new']).type).toEqual(['brand_new']);
  });

  it('knows a day when it sees one', () => {
    expect(isDay('2026-12-15')).toBe(true);
    expect(isDay('2024-02-29')).toBe(true);
    expect(['2026-02-29', '2026-13-01', '2026-12-15T10:00:00', '15-12-2026', '', 'today'].some(isDay)).toBe(false);
  });

  it('asks the server only for what is filled in, then the page', () => {
    expect(activityQuery(NO_ACTIVITY_FILTERS)).toBe('');
    expect(activityQuery(NO_ACTIVITY_FILTERS, { offset: 0, limit: ACTIVITY_PAGE })).toBe('limit=50');
    expect(activityQuery({ ...NO_ACTIVITY_FILTERS, type: ['click'] }, { offset: 50, limit: 50 })).toBe('type=click&offset=50&limit=50');
    expect(activityQuery(on, { offset: 100, limit: 50 }))
      .toBe('user=teacher%40example.org&type=login%2Cupload&from=2026-12-01&to=2026-12-15&q=a+b&offset=100&limit=50');
  });

  it('gives the download the filters but no page', () => {
    expect(exportHref('csv', NO_ACTIVITY_FILTERS)).toBe('/api/activity.csv');
    expect(exportHref('xlsx', on)).toBe('/api/activity.xlsx?user=teacher%40example.org&type=login%2Cupload&from=2026-12-01&to=2026-12-15&q=a+b');
    expect(exportHref('csv', on)).not.toMatch(/offset|limit/);
  });

  it('knows when a filter is on', () => {
    expect(hasFilters(NO_ACTIVITY_FILTERS)).toBe(false);
    expect(hasFilters({ ...NO_ACTIVITY_FILTERS, type: ['click'] })).toBe(true);
    expect(hasFilters({ ...NO_ACTIVITY_FILTERS, from: '2026-12-01' })).toBe(true);
    expect(hasFilters({ ...NO_ACTIVITY_FILTERS, q: 'a' })).toBe(true);
  });
});

describe('the time of a row', () => {
  const at = (month: number, day: number, hour: number, minute: number) => new Date(2026, month, day, hour, minute, 7).toISOString();

  it("runs in India's time zone, so that the reader's own time is not the same as UTC here", () => {
    expect(new Date(2026, 11, 15, 10, 4, 5).getTimezoneOffset()).toBe(-330);
  });

  it('is told in India time for a time in UTC: 04:34 UTC is 10:04 in the morning', () => {
    expect(whenText('2026-12-15T04:34:05.123Z')).toBe('15 Dec 2026, 10:04:05 am');
    expect(whenText('2026-12-15T18:30:00.000Z')).toBe('16 Dec 2026, 12:00:00 am');
  });

  it("is the reader's own time, in words", () => {
    expect(whenText(at(11, 15, 10, 4))).toBe('15 Dec 2026, 10:04:07 am');
    expect(whenText(at(11, 1, 16, 40))).toBe('1 Dec 2026, 4:40:07 pm');
    expect(whenText(at(11, 1, 0, 5))).toBe('1 Dec 2026, 12:05:07 am');
    expect(whenText(at(11, 1, 12, 0))).toBe('1 Dec 2026, 12:00:07 pm');
  });

  it('turns the no-break space that some browsers put before am and pm into a plain one', () => {
    const narrow = String.fromCharCode(0x202f);
    const spy = jest.spyOn(Date.prototype, 'toLocaleTimeString').mockReturnValue(`10:04:07${narrow}AM`);
    try {
      expect(whenText(at(11, 15, 10, 4))).toBe('15 Dec 2026, 10:04:07 am');
    } finally {
      spy.mockRestore();
    }
  });

  it('reads a time with no UTC offset as UTC, the same as one that says so', () => {
    expect(whenText('2026-12-15T10:04:05.123')).toBe(whenText('2026-12-15T10:04:05.123Z'));
    expect(whenText('2026-12-15T10:04:05+00:00')).toBe(whenText('2026-12-15T10:04:05Z'));
  });

  it('gives back what is not a time, and nothing for nothing', () => {
    expect(whenText('not a time')).toBe('not a time');
    expect(whenText('')).toBe('');
    expect(whenText(null)).toBe('');
    expect(whenText(undefined)).toBe('');
  });
});

describe('the details of a row', () => {
  it('names the boxes that were sent, then the other fixed facts', () => {
    expect(detailText({ keys: ['fields.Name', 'confirm'] })).toBe('fields.Name, confirm');
    expect(detailText({ pages: 1, bytes: 140213 })).toBe('pages 1, bytes 140213');
    expect(detailText({ keys: ['status'], status: 'approved' })).toBe('status, status approved');
    expect(detailText({ pages: 2, keys: ['a', 'b'], bytes: 5 })).toBe('a, b, pages 2, bytes 5');
    expect(detailText({ undo: true })).toBe('undo true');
    expect(detailText({ tag: 'button' })).toBe('');
    expect(detailText({ keys: ['a'], tag: 'a', pages: 1 })).toBe('a, pages 1');
  });

  it('is empty when there is none', () => {
    expect(detailText(null)).toBe('');
    expect(detailText(undefined)).toBe('');
    expect(detailText({})).toBe('');
    expect(detailText({ keys: [] })).toBe('');
    expect(detailText({ pages: null, note: '' })).toBe('');
    expect(detailText('text')).toBe('');
    expect(detailText(['a'])).toBe('');
  });

  it('keeps a fact that is a list or an object short and in one piece', () => {
    expect(detailText({ keys: 'nonsense' })).toBe('keys nonsense');
    expect(detailText({ tabs: ['a', 'b'] })).toBe('tabs ["a","b"]');
  });
});

describe('the people', () => {
  const people = [
    { name: 'Test Teacher', email: 'teacher@example.org' },
    { name: 'Test Admin', email: 'Admin@example.org' },
    { name: '', email: 'apps@example.org' },
    { name: 'unknown', email: 'zed@example.org' },
    { name: 'Test Admin again', email: 'admin@example.org' },
  ];

  it('leaves out a name the sign-in made up', () => {
    expect(cleanName('Test Teacher')).toBe('Test Teacher');
    expect(cleanName('  Unknown ')).toBe('');
    expect(cleanName('')).toBe('');
    expect(cleanName(null)).toBe('');
  });

  it('puts the name before the email, or gives the email alone', () => {
    expect(personLabel({ name: 'Test Teacher', email: 'teacher@example.org' })).toBe('Test Teacher (teacher@example.org)');
    expect(personLabel({ name: '', email: 'apps@example.org' })).toBe('apps@example.org');
    expect(personLabel({ name: 'unknown', email: 'zed@example.org' })).toBe('zed@example.org');
  });

  it('offers Everyone, then each person once by name, with the email as the value', () => {
    expect(personChoices(people)).toEqual([
      { value: '', label: 'Everyone' },
      { value: 'apps@example.org', label: 'apps@example.org' },
      { value: 'admin@example.org', label: 'Test Admin (Admin@example.org)' },
      { value: 'teacher@example.org', label: 'Test Teacher (teacher@example.org)' },
      { value: 'zed@example.org', label: 'zed@example.org' },
    ]);
  });

  it('adds a person the address names who is not on the list', () => {
    expect(personChoices([], 'gone@example.org')).toEqual([
      { value: '', label: 'Everyone' }, { value: 'gone@example.org', label: 'gone@example.org' },
    ]);
    expect(personChoices(people, 'teacher@example.org').map(c => c.value)).not.toContain('gone@example.org');
    expect(personChoices(people, 'teacher@example.org')).toHaveLength(5);
  });
});

describe('counts and ranges', () => {
  it('marks the thousands the way people here write them', () => {
    expect(countText(12)).toBe('12');
    expect(countText(1234)).toBe('1,234');
    expect(countText(100000)).toBe('1,00,000');
  });

  it('says which rows are on the page', () => {
    expect(rangeText(0, 50, 1234)).toBe('Showing 1 to 50 of 1,234 events');
    expect(rangeText(50, 50, 1234)).toBe('Showing 51 to 100 of 1,234 events');
    expect(rangeText(1200, 34, 1234)).toBe('Showing 1,201 to 1,234 of 1,234 events');
    expect(rangeText(50, 1, 51)).toBe('Showing 51 of 51 events');
    expect(rangeText(0, 1, 1)).toBe('Showing 1 of 1 event');
    expect(rangeText(0, 0, 0)).toBe('');
    expect(rangeText(100, 0, 30)).toBe('');
  });
});

describe('what a screen reader is told', () => {
  it('says how many events match and, past one page, which page is on', () => {
    expect(liveText(0, 0, 50)).toBe('0 events match');
    expect(liveText(0, 1, 50)).toBe('1 event matches');
    expect(liveText(0, 50, 50)).toBe('50 events match');
    expect(liveText(0, 120, 50)).toBe('120 events match. Page 1 of 3');
    expect(liveText(50, 120, 50)).toBe('120 events match. Page 2 of 3');
    expect(liveText(100, 120, 50)).toBe('120 events match. Page 3 of 3');
    expect(liveText(0, 1234, 50)).toBe('1,234 events match. Page 1 of 25');
  });
});

describe('problemText', () => {
  it('says what went wrong in plain words, with a full stop', () => {
    expect(problemText(new Error('offline'))).toBe('Check your internet connection and try again.');
    expect(problemText(new ApiError(401, 'no'))).toBe('You have been signed out. Reload the page to sign in again.');
    expect(problemText(new ApiError(503, 'boom'))).toBe('The server had a problem. Try again in a minute.');
    expect(problemText(new ApiError(400, 'unknown event type: nonsense'))).toBe('Unknown event type: nonsense.');
    expect(problemText(new ApiError(403, 'admin only'))).toBe('Admin only.');
  });
});
