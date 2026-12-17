// IGNITE: the admin "Data" page. Every submitted batch as a table of students in the order of the team's
// master sheet, with filters and a strip of numbers. These are the shapes the server sends and the small
// helpers the page uses; nothing here changes anything on the server.
import { ApiError } from './api';
import { capitalise } from './format';

/** One student: a row of the master sheet. */
export interface SubmittedRow {
  /** Place in the whole filtered list, from 1 (the master's Sr No). */
  n: number;
  sheet_id: string; batch_id: string; session: string; test: string;
  state: string; district: string; block: string; cluster: string;
  /** The day of the test as 2026-11-02, or null when the fellow did not type it. */
  assessed_on: string | null;
  fellow: string; fellow_email: string;
  school: string; student: string; gender: '' | 'Male' | 'Female'; grade: string;
  /** '' for none, and for every student of the old master sheet. */
  division?: string;
  hands_on: number | null; hands_on_max: number | null;
  score: number | null; max_score: number;
  /** The master's Percentage: the score over the most marks, as a fraction. */
  percent: number | null;
  /** The dashboard's own percent: test and activity together, as a fraction. */
  combined: number | null;
  /** The answer to each question, q1 first; '' for none. */
  answers: string[];
  /** 1 for each answer that earned its marks; a question with marks for each choice has the marks it earned. */
  marks: number[];
  skills: Record<string, number>;
  scan: string;
  left_out: boolean; by_hand: boolean; checked: boolean;
  /** What was corrected after the scan, as the server names it: "Name", "gender", "q7", "Hands-on score". */
  changed: string[];
  /** What each corrected box held at first, by field: student, gender, hands_on, school, grade or q7. */
  was: Record<string, string | number | boolean | null>;
  /** Of gender, school and grade: the ones nobody filled in. */
  missing: string[];
  /** How many other rows may be this same student. */
  duplicate: number;
  /** True for a student of the old master sheet (up to 3 November): read-only, with no picture of the sheet and no marks. */
  old: boolean;
  /** For an old student the sheet's "Data Source", such as "Upto 17 Sept"; '' for one from the app. */
  source: string;
  /** The score the old sheet saved itself (the score shown is its manual one, which can differ); null for a student from the app. */
  saved_score: number | null;
  /** What the old sheet itself said where the page shows it tidied: date, gender, hands_on, state, block. */
  said: Record<string, string>;
}

export interface StudentsPage { rows: SubmittedRow[]; total: number; offset: number; limit: number; questions: number; }

/** One submitted batch. */
export interface SubmittedSession {
  id: string; name: string; test: string; state: string; district: string; block: string; cluster: string;
  schools: string[]; grade: string; division?: string; assessed_on: string | null; fellow: string; fellow_email: string;
  submitted_at: string | null; submitted_by: string;
  papers: number;
  /** The students who came, and the girls among them, as the fellow typed them; null when not typed. */
  students_reached: number | null; girls_reached: number | null;
  girls_on_papers: number; boys_on_papers: number; hands_on_count: number;
  average_percent: number | null; average_combined: number | null;
  changed: number; duplicates: number; missing: number; by_hand: number;
  dashboard_left_out: boolean;
  /** The admin approved it (the final submit, the call on 1 December); null while it waits. */
  approved_at: string | null; approved_by: string;
}

export interface SubmittedTotals {
  sessions: number; students: number; came: number;
  /** Girls who completed the assessment over the papers, for the sessions where the girls are known; null when none. */
  girls_percent: number | null;
  girls_on_papers: number; boys_on_papers: number; with_activity: number;
  average_percent: number | null; average_combined: number | null;
  changed: number; duplicates: number; missing: number;
  /** How many of the students are from the app's batches and how many from the old master sheet. */
  from_app: number; from_old: number;
  /** Of the sessions: waiting for the admin's approval, and approved. */
  waiting: number; approved: number;
}

/** One block: the students reached an admin typed, the students who came on the fellows' sessions and the
 *  students assessed (counted from the papers, the old sheet's too). */
export interface ReachBlock {
  place: string; district: string; block: string;
  students_reached: number | null; came: number | null; assessed: number;
}

/** What the loaded old master sheet is, and what loading it found. */
export interface OldSheet {
  file: string; at: string | null; by: string;
  students: number;
  /** The sheet's "Data Source" labels and how many students each has. */
  sources: Record<string, number>;
  with_answers: number; with_skills: number;
  /** Students that were on the answers tab only (the list had no row for them). */
  from_answers_tab: number;
  /** Did the sheet's date cells have day and month the wrong way round (and was that undone)? */
  swapped_sheet: boolean;
  dates: { given: number; placed: number; swapped: number; year_fixed: number; unplaced: number; none: number };
  scores: { differ: number; only_manual: number; only_saved: number; none: number };
  no_grade: number; no_gender: number; no_school: number;
  tabs: { list: string; answers: string };
}

export interface SubmittedOptions {
  districts: string[];
  blocks: { district: string; block: string }[];
  schools: string[];
  /** students: how many students each one assessed (papers left out not counted). */
  fellows: { email: string; name: string; students?: number }[];
  grades: string[];
  days: { first: string; last: string } | null;
}

export interface SubmittedOverview {
  sessions: SubmittedSession[]; totals: SubmittedTotals; options: SubmittedOptions;
  /** Sheets left out of the results, for the "Left out" filter. */
  left_out: number;
  /** The old master sheet, when one is loaded; null when none is. */
  old: OldSheet | null;
}

/** The things the page can filter by. flag lists switches that must all hold. */
export interface Filters {
  district: string; block: string; fellow: string; grade: string; school: string; from: string; to: string; q: string;
  session: string;
  /** Where the students come from: '' for everywhere, 'app' for the fellows' batches, 'old' for the old master sheet. */
  source: string;
  /** '' for every session, 'waiting' for the ones the admin has not approved yet, 'approved'. */
  status: string;
  flag: string[];
}

export const NO_FILTERS: Filters = {
  district: '', block: '', fellow: '', grade: '', school: '', from: '', to: '', q: '', session: '', source: '', status: '',
  flag: [],
};

/** The choices of "Approval". */
export const STATUSES: { value: string; label: string }[] = [
  { value: '', label: 'Every session' },
  { value: 'waiting', label: 'Waiting for approval' },
  { value: 'approved', label: 'Approved' },
];

/** The choices of "Where from", as the server knows them. */
export const SOURCES: { value: string; label: string }[] = [
  { value: '', label: 'Everywhere' },
  { value: 'app', label: 'From the app' },
  { value: 'old', label: 'Old sheet' },
];

/** The switches, in the order they show: the name the server knows, what the page calls it. */
export const FLAGS: { value: string; label: string }[] = [
  { value: 'changed', label: 'Changed after the scan' },
  { value: 'duplicate', label: 'Possible duplicates' },
  { value: 'missing', label: 'Missing something' },
  { value: 'hand', label: 'Typed in by hand' },
  { value: 'left_out', label: 'Left out' },
];

/** The filters that are one piece of text each (the switches are in flag). */
export const TEXT_KEYS = ['district', 'block', 'fellow', 'grade', 'school', 'from', 'to', 'q', 'session', 'source', 'status'] as const;

export function filtersFromParams(params: URLSearchParams): Filters {
  const found: Filters = { ...NO_FILTERS, flag: (params.get('flag') || '').split(',').filter(f => FLAGS.some(x => x.value === f)) };
  TEXT_KEYS.forEach(k => {
    found[k] = params.get(k) || '';
  });
  return found;
}

/** The query string (without "?") for the server: only what is filled in. */
export function queryOf(filters: Filters, extra: Record<string, string | number> = {}): string {
  const p = new URLSearchParams();
  TEXT_KEYS.forEach(k => {
    if (filters[k]) p.set(k, filters[k]);
  });
  if (filters.flag.length) p.set('flag', filters.flag.join(','));
  Object.entries(extra).forEach(([k, v]) => p.set(k, String(v)));
  return p.toString();
}

/** How many filters are on (the session counts as one). */
export const filterCount = (f: Filters) => TEXT_KEYS.filter(k => f[k]).length + f.flag.length;

/** "72%" or "72.4%"; "–" when there is none. */
export function percentText(share: number | null | undefined): string {
  if (share == null || Number.isNaN(share)) return '–';
  return `${(share * 100).toFixed(1).replace(/\.0$/, '')}%`;
}

/** What the server calls the change of a box on the page: the box is the page's name for it. */
const WHAT: Record<string, string> = { student: 'Name', gender: 'gender', hands_on: 'Hands-on score', school: 'School', grade: 'Grade',
  division: 'Division' };

/** Was this box corrected after the scan? field: student, gender, hands_on, school, grade or q7. */
export const wasChanged = (row: Pick<SubmittedRow, 'changed'>, field: string) => row.changed.includes(WHAT[field] || field);

/** "The scan read: ASHA PATIL" for a corrected box; '' for one nobody changed. */
export function wasText(row: Pick<SubmittedRow, 'changed' | 'was'>, field: string): string {
  if (!wasChanged(row, field)) return '';
  const before = row.was[field];
  return `First reading: ${before == null || before === '' ? 'empty' : String(before)}`;
}

/** "The sheet said: Make" for a box of an old student that the page shows tidied; '' when there is nothing to say. */
export function saidText(row: Pick<SubmittedRow, 'said'>, field: string): string {
  const said = row.said?.[field];
  return said ? `The sheet said: ${said}` : '';
}

/** "gender and school": the boxes a student is missing, in words. */
export const missingText = (missing: string[]) =>
  (missing.length <= 1 ? missing.join('') : `${missing.slice(0, -1).join(', ')} and ${missing[missing.length - 1]}`);

/** What went wrong, in plain words, from the server's message or a lost connection. */
export function problemText(e: unknown): string {
  if (!(e instanceof ApiError)) return 'Check your internet connection and try again.';
  if (e.status === 401) return 'You have been signed out. Reload the page to sign in again.';
  if (e.status >= 500) return 'The server had a problem. Try again in a minute.';
  const said = capitalise(e.message || 'that did not work');
  return /[.!?]$/.test(said) ? said : `${said}.`;
}
