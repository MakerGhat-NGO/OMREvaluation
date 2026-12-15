// The activity log (admins only): the shapes the server sends, what the Activity page keeps in its address, the
// query it asks with, and the plain words each row is told in. docs/ACTIVITY_LOG.md is the contract. Nothing
// here changes anything on the server.
import { User } from './api';

export { problemText } from './submitted';

/** One row of the table activity_log, as GET /api/activity sends it. */
export interface ActivityRow {
  id: number;
  /** UTC, as 2026-12-15T10:04:05.123Z. */
  occurred_at: string;
  user_email: string; user_name: string; user_role: string;
  event_type: string;
  /** The exact operation: a server function's name, `session_start`, `new_account`, a control's data-track name, or ''. */
  action: string;
  target_type: string; target_id: string;
  /** The address with ids replaced (/batches/:id) and the address as it was, without a query string. */
  route: string; path: string;
  method: string;
  status_code: number | null;
  /** For a click: the visible text of the control, or (hidden). */
  label: string;
  /** A small object of fixed facts: the names of the boxes that were sent (keys), pages, bytes, undo. Never personal data. */
  detail: Record<string, unknown> | null;
  session_id: string;
}

/** An event type and the words the page calls it. */
export interface ActivityType { value: string; label: string; }

export interface ActivityAnswer {
  rows: ActivityRow[];
  /** Every row that passes the filters, not only this page. */
  total: number;
  /** How many rows each type has under every filter except the type itself. */
  counts: Record<string, number>;
  types: ActivityType[];
  limit: number; offset: number;
  /** The most rows an Excel download takes (100,000); an older server does not say. */
  xlsx_max_rows?: number;
}

/** The event types, as the server lists them: what the page uses before the first answer comes. */
export const ACTIVITY_TYPES: ActivityType[] = [
  { value: 'login', label: 'Sign-ins' },
  { value: 'logout', label: 'Sign-outs' },
  { value: 'signup', label: 'New accounts' },
  { value: 'page_view', label: 'Pages opened' },
  { value: 'click', label: 'Clicks' },
  { value: 'upload', label: 'Uploads' },
  { value: 'create', label: 'Created' },
  { value: 'edit', label: 'Edits' },
  { value: 'delete', label: 'Deletes' },
  { value: 'approve', label: 'Approvals' },
  { value: 'send_back', label: 'Sent back' },
  { value: 'submit', label: 'Submitted' },
  { value: 'export', label: 'Downloads' },
  { value: 'denied', label: 'Refused' },
];

/** Rows to a page. */
export const ACTIVITY_PAGE = 50;

/** The words for an event type: the server's label for it, else the one this page knows, else the type itself. */
export function typeLabel(type: string, labels?: Record<string, string>): string {
  if (labels && labels[type]) return labels[type];
  const known = ACTIVITY_TYPES.find(t => t.value === type);
  return known ? known.label : type;
}

/** The colour of a type's pill: green for what moves work on, amber for a refusal, plain for the rest. */
export function toneOf(type: string): 'tone-fine' | 'tone-check' | 'tone-neutral' {
  if (type === 'approve' || type === 'submit' || type === 'export') return 'tone-fine';
  if (type === 'denied') return 'tone-check';
  return 'tone-neutral';
}

// ---- The filters, in the address and in the query -------------------------------------------------------------

/** The things the page can filter by. type lists the event types that may match (any of them). */
export interface ActivityFilters { user: string; type: string[]; from: string; to: string; q: string; }

export const NO_ACTIVITY_FILTERS: ActivityFilters = { user: '', type: [], from: '', to: '', q: '' };

/** Is this a real day, written 2026-12-15? The server reads nothing else from the page's boxes. */
export function isDay(text: string): boolean {
  const found = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!found) return false;
  const [y, m, d] = [Number(found[1]), Number(found[2]), Number(found[3])];
  const made = new Date(Date.UTC(y, m - 1, d));
  return made.getUTCFullYear() === y && made.getUTCMonth() === m - 1 && made.getUTCDate() === d;
}

/** The filters in an address. What the server would refuse is dropped, so a bad link still shows the page: an
 *  event type it does not list (known says which it lists) and a day that is not a day. Emails are kept in
 *  lower case, as the log keeps them. */
export function activityFiltersFromParams(
  params: URLSearchParams, known: string[] = ACTIVITY_TYPES.map(t => t.value),
): ActivityFilters {
  const type: string[] = [];
  (params.get('type') || '').split(',').forEach(t => {
    const value = t.trim();
    if (value && known.includes(value) && !type.includes(value)) type.push(value);
  });
  const day = (key: string) => {
    const text = (params.get(key) || '').trim();
    return isDay(text) ? text : '';
  };
  return {
    user: (params.get('user') || '').trim().toLowerCase(), type, from: day('from'), to: day('to'), q: (params.get('q') || '').trim(),
  };
}

/** The query string (without "?") for the server: only what is filled in, then the page. */
export function activityQuery(filters: ActivityFilters, page: { offset?: number; limit?: number } = {}): string {
  const p = new URLSearchParams();
  if (filters.user) p.set('user', filters.user);
  if (filters.type.length) p.set('type', filters.type.join(','));
  if (filters.from) p.set('from', filters.from);
  if (filters.to) p.set('to', filters.to);
  if (filters.q) p.set('q', filters.q);
  if (page.offset) p.set('offset', String(page.offset));
  if (page.limit) p.set('limit', String(page.limit));
  return p.toString();
}

/** The address of a download with the filters that are on. A download is always the whole list, so it has no page. */
export function exportHref(kind: 'csv' | 'xlsx', filters: ActivityFilters): string {
  const query = activityQuery(filters);
  return `/api/activity.${kind}${query ? `?${query}` : ''}`;
}

/** Is any filter on? */
export const hasFilters = (f: ActivityFilters) => Boolean(f.user || f.type.length || f.from || f.to || f.q);

// ---- People ---------------------------------------------------------------------------------------------------

/** The name a person gave, or '' when there is none. "unknown" is what the sign-in sends when it knows no name. */
export function cleanName(name: string | null | undefined): string {
  const said = (name || '').trim();
  return said.toLowerCase() === 'unknown' ? '' : said;
}

/** "Test Teacher (teacher@example.org)", or the email alone when there is no name. */
export function personLabel(p: Pick<User, 'email'> & { name?: string | null }): string {
  const name = cleanName(p.name);
  return name ? `${name} (${p.email})` : p.email;
}

/** The choices of the person box: Everyone, then each person by name. A person the address names who is not on
 *  the list (the list is still on its way, or the account is gone) is added, so the box is never blank. */
export function personChoices(people: (Pick<User, 'email'> & { name?: string | null })[], current = ''): { value: string; label: string }[] {
  const seen: Record<string, boolean> = {};
  const unique = people.filter(p => {
    const key = (p.email || '').toLowerCase();
    if (!key || seen[key]) return false;
    seen[key] = true;
    return true;
  });
  unique.sort((a, b) => (cleanName(a.name) || a.email).localeCompare(cleanName(b.name) || b.email, undefined, { sensitivity: 'base' })
    || a.email.localeCompare(b.email));
  const choices = [{ value: '', label: 'Everyone' }, ...unique.map(p => ({ value: p.email.toLowerCase(), label: personLabel(p) }))];
  if (current && !seen[current.toLowerCase()]) choices.push({ value: current, label: current });
  return choices;
}

// ---- Words and numbers ----------------------------------------------------------------------------------------

/** "1,234": a count with the thousands marked, the way people here write it. */
export const countText = (n: number) => n.toLocaleString('en-IN');

/** "Showing 1 to 50 of 1,234 events"; '' when this page has no rows. offset is the place of the page's first row. */
export function rangeText(offset: number, shown: number, total: number): string {
  if (shown <= 0 || total <= 0) return '';
  const first = offset + 1;
  const last = offset + shown;
  const noun = total === 1 ? 'event' : 'events';
  return first === last
    ? `Showing ${countText(first)} of ${countText(total)} ${noun}`
    : `Showing ${countText(first)} to ${countText(last)} of ${countText(total)} ${noun}`;
}

/** What a screen reader is told when the list changes: how many events match and, past one page, which page is on. */
export function liveText(offset: number, total: number, pageSize: number): string {
  const count = total === 1 ? '1 event matches' : `${countText(total)} events match`;
  const pages = Math.ceil(total / pageSize);
  return pages > 1 ? `${count}. Page ${Math.floor(offset / pageSize) + 1} of ${pages}` : count;
}

/** The most rows Excel takes when the server does not say. */
export const XLSX_MAX_ROWS = 100000;

/** A time from the server. One with no UTC offset is UTC: older servers on SQLite drop the offset. */
function toDate(iso: string): Date {
  const hasZone = /(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(iso);
  return new Date(/T\d/.test(iso) && !hasZone ? `${iso}Z` : iso);
}

/** "15 Dec 2026, 10:04:05 am": the moment in the reader's own time zone, to the second: the order of events that
 *  happen within a minute is what an activity log is read for. The text as it came when it is not a time. */
export function whenText(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = toDate(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const day = d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  // Newer browsers put a narrow no-break space before am and pm. A plain space reads the same and can be searched for.
  const time = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', second: '2-digit' }).toLowerCase().replace(/[\u202f\u00a0]/g, ' ');
  return `${day}, ${time}`;
}

/** What a row's detail says in a few words: the names of the boxes that were sent, then any other fixed facts as
 *  "pages 1, bytes 140213". '' when there is none. */
export function detailText(detail: unknown): string {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return '';
  const facts = detail as Record<string, unknown>;
  const keys = Array.isArray(facts.keys) ? facts.keys : null;
  const parts: string[] = keys ? keys.map(k => String(k)).filter(Boolean) : [];
  Object.keys(facts).forEach(name => {
    if (keys && name === 'keys') return;
    // The kind of control a click was on (button, a) is in the download, not worth a line in every row.
    if (name === 'tag') return;
    const value = facts[name];
    if (value === null || value === undefined || value === '') return;
    parts.push(`${name} ${typeof value === 'object' ? JSON.stringify(value) : String(value)}`);
  });
  return parts.join(', ');
}

// ---- What happened, in plain words ----------------------------------------------------------------------------

/** What each operation is called, by the action the server wrote. A new route is told in words from the type and
 *  the action until a sentence is added here. */
const BY_ACTION: Record<string, string> = {
  session_start: 'Signed in',
  new_account: 'Signed up for an account',
  upload_sheet: 'Added sheets to a session',
  ignite_import: 'Loaded the dashboard sheet',
  load_old_sheet: 'Loaded the old master sheet',
  create_batch: 'Started a session',
  create_test: 'Made an answer key',
  create_state: 'Added a state',
  add_district: 'Added a district',
  add_block: 'Added a block',
  ignite_publish: 'Published to the dashboard',
  update_batch_details: "Changed a session's details",
  correct_sheet: 'Changed a sheet',
  finish_batch: 'Finished checking a session',
  update_test: 'Changed an answer key',
  set_test_ignite: "Changed an answer key's settings",
  update_user: "Changed a person's account",
  update_district: 'Changed a district',
  update_block: 'Changed a block',
  set_ignite_settings: 'Changed the dashboard settings',
  set_batch_on_dashboard: 'Changed whether a session counts on the dashboard',
  mark_top: 'Marked a top student',
  restore_snapshot: 'Restored a dashboard snapshot',
  set_reach: 'Typed the students reached for a block',
  delete_batch: 'Deleted a session',
  delete_district: 'Deleted a district',
  delete_block: 'Deleted a block',
  remove_old_sheet: 'Removed the old master sheet',
  approve_batch: 'Approved a session',
  reopen_batch: 'Sent a session back to the fellow',
  submit_batch: 'Submitted a session',
  results_csv: "Downloaded a session's results",
  results_xlsx: "Downloaded a session's results",
  submitted_students_csv: 'Downloaded the Data page',
  submitted_students_xlsx: 'Downloaded the Data page',
  activity_csv: 'Downloaded the activity log',
  activity_xlsx: 'Downloaded the activity log',
};

/** The screens, by the route the server wrote for them. */
const SCREENS: Record<string, string> = {
  '/evaluate': 'Check sheets',
  '/tests': 'Answer keys',
  '/batches': 'Results',
  '/batches/:id': "a session's results",
  '/data': 'Submitted data',
  '/users': 'Users',
  '/activity': 'Activity log',
};

const has = (table: Record<string, string>, key: string) => Object.prototype.hasOwnProperty.call(table, key);

/** The screen a route is: its name, else the route itself. */
function screenOf(route: string): string {
  if (!route) return 'a page';
  const plain = route.length > 1 ? route.replace(/\/+$/, '') : route;
  return has(SCREENS, plain) ? SCREENS[plain] : route;
}

/** What a row needs to be told in words. */
export type PhraseRow = Pick<ActivityRow, 'event_type' | 'action'> & Partial<Pick<ActivityRow, 'route' | 'path' | 'label' | 'detail'>>;

/** What happened, in plain words. The type comes first where the action is free text (a control's data-track
 *  name), then the few rows that depend on more than the action. labels is the server's list of type names. */
export function whatPhrase(row: PhraseRow, labels?: Record<string, string>): string {
  const type = row.event_type;
  const action = row.action || '';
  if (type === 'denied') return 'Was refused: not allowed';
  if (type === 'logout') return 'Pressed Sign out';
  if (type === 'page_view') return `Opened ${screenOf(row.route || row.path || '')}`;
  if (type === 'click') {
    // The account button's words are the person's own name: the page names it by what it does instead.
    if (action === 'account_menu') return 'Opened the account menu';
    const label = (row.label || '').trim();
    return label && label !== '(hidden)' ? `Pressed "${label}"` : 'Pressed a button';
  }
  if (action === 'update_user' && type === 'approve') return "Approved a person's account";
  if (action === 'approve_batch' && row.detail && row.detail.undo === true) return 'Took back the approval of a session';
  // The server writes a session asked for again, with school details it did not have, as an edit of that session.
  if (action === 'create_batch' && type === 'edit') return 'Added school details to a session';
  if (has(BY_ACTION, action)) return BY_ACTION[action];
  const said = action.replace(/_/g, ' ').trim();
  return said ? `${typeLabel(type, labels)} ${said}` : typeLabel(type, labels);
}
