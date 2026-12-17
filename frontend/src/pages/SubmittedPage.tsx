// IGNITE data, submitted (admins only): every batch the fellows have submitted, as the master sheet the
// team keeps by hand. Two views of the same data: the sessions (one row for each submitted batch) and the
// students (one row for each student, in the master's own column order, with the answers a click away).
// A box a fellow corrected after the scan is marked and says what the scan first read; students who may be
// on the list twice are marked. The table only shows: a change is made on the batch's own page, one click
// from each row, and the download has the master's columns. Once an admin has loaded the team's old master sheet
// (the students up to 3 November) they are in the table too, first, marked "Old sheet", with no sheet to open.
// The admin approves each submitted session here (the final submit) or sends it back with a note, and types
// the students reached in each block (the students assessed are counted from the papers).
import classNames from 'classnames';
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import DayPicker from '../components/DayPicker';
import { IconDownload, IconRefresh } from '../components/Icons';
import OldSheetCard from '../components/ignite/OldSheetCard';
import SelectBox, { Choice } from '../components/SelectBox';
import SubmittedSkeleton from '../components/skeletons/SubmittedSkeleton';
import { Chip, EmptyState, LiveCount, Notice } from '../components/ui';
import { api, ApiError, Batch } from '../lib/api';
import { fmtScore, friendlyDate, plural } from '../lib/format';
import { dayText, schoolsText, todayInIndia } from '../lib/ignite';
import {
  filterCount, filtersFromParams, FLAGS, missingText, percentText, problemText, queryOf, ReachBlock, saidText, SOURCES,
  STATUSES, StudentsPage, SubmittedOverview, SubmittedRow, SubmittedSession, SubmittedTotals, TEXT_KEYS, wasChanged, wasText,
} from '../lib/submitted';

const PAGE = 100;
const TH = 'sticky top-0 z-10 whitespace-nowrap border-b border-line bg-ivory px-3 py-2.5 text-left text-[13px] font-semibold uppercase tracking-wide text-muted';
const TD = 'whitespace-nowrap border-b border-line/60 px-3 py-2 align-top';
const HEAD = ['Sr No', 'State', 'District', 'Block', 'Cluster', 'Date', 'Fellow', 'School', 'Student', 'Gender', 'Grade',
  'Division', 'Activity', 'Score', '%', 'With activity'];

const all = (label: string): Choice => ({ value: '', label });

/** A figure and what it is. */
function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-2xl border border-line bg-white px-4 py-3">
      <p className="m-0 text-[14px] font-semibold text-muted">{label}</p>
      <p className="m-0 font-display text-[26px] font-semibold leading-8 text-heading">{value}</p>
      {note && <p className="hint">{note}</p>}
    </div>
  );
}

function Strip({ totals }: { totals: SubmittedTotals }) {
  return (
    <section aria-label="In numbers" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      <Stat label="Sessions" value={String(totals.sessions)} note={`${totals.waiting} waiting, ${totals.approved} approved`} />
      <Stat label="Students" value={String(totals.students)}
        note={`${totals.girls_on_papers} girls, ${totals.boys_on_papers} boys on the papers${totals.from_old ? `, ${totals.from_old} from the old sheet` : ''}`} />
      <Stat label="Total at the sessions" value={totals.came ? String(totals.came) : '–'} note="as the fellows typed it" />
      <Stat label="Girls" value={percentText(totals.girls_percent)} note="of the students who completed the assessment" />
      <Stat label="Average" value={percentText(totals.average_percent)} note="the test alone" />
      <Stat label="Average with activity" value={percentText(totals.average_combined)} note={`${plural(totals.with_activity, 'student')} with an activity score`} />
    </section>
  );
}

/** The marks on a row that a person should look at, as small labels. */
function Checks({ row }: { row: SubmittedRow }) {
  return (
    <span className="flex flex-wrap gap-1.5">
      {row.old && (
        <span className="pill tone-neutral py-0.5 text-[13px]" title={`From the old master sheet${row.source ? `, "${row.source}"` : ''}`}>Old sheet</span>
      )}
      {row.changed.length > 0 && (
        <span className="pill tone-check py-0.5 text-[13px]" title={`Corrected after the scan: ${row.changed.join(', ')}`}>Changed</span>
      )}
      {row.by_hand && <span className="pill tone-neutral py-0.5 text-[13px]" title="The scan could not read this sheet: it was typed in from the paper">Typed in</span>}
      {row.duplicate > 0 && (
        <span className="pill tone-check py-0.5 text-[13px]" title="Another student has the same name, school and grade">Duplicate?</span>
      )}
      {row.missing.length > 0 && <span className="pill tone-error py-0.5 text-[13px]">No {missingText(row.missing)}</span>}
      {row.left_out && <span className="pill tone-neutral py-0.5 text-[13px]">Left out</span>}
    </span>
  );
}

/** A box of the table: marked when the fellow corrected it, with what the scan first read. */
function Box({ row, field, children, className }: { row: SubmittedRow; field: string; children: React.ReactNode; className?: string }) {
  const changed = wasChanged(row, field);
  return (
    <td className={classNames(TD, changed && 'bg-sun-wash', className)} title={wasText(row, field) || saidText(row, field) || undefined}>
      {children}
      {changed && <span className="sr-only">, corrected. {wasText(row, field)}</span>}
    </td>
  );
}

/** Did the old sheet save a score that is not the one shown? */
const savedDiffers = (row: SubmittedRow) => row.old && row.saved_score != null && row.score != null && row.saved_score !== row.score;

function StudentRow({ row, showAnswers, questions }: { row: SubmittedRow; showAnswers: boolean; questions: number }) {
  return (
    <tr className={classNames('hover:bg-ivory/60', row.left_out && 'opacity-60')}>
      <td className={classNames(TD, 'text-muted')}>{row.n}</td>
      <td className={TD} title={saidText(row, 'state') || undefined}>{row.state}</td>
      <td className={TD}>{row.district}</td>
      <td className={TD} title={saidText(row, 'block') || undefined}>{row.block}</td>
      <td className={TD}>{row.cluster}</td>
      <td className={TD} title={saidText(row, 'date') || undefined}>
        {dayText(row.assessed_on) || (row.said.date ? <span className="text-muted">–</span> : '')}
        {row.said.date && <span className="sr-only">. {saidText(row, 'date')}</span>}
      </td>
      <td className={TD}>{row.fellow}</td>
      <Box row={row} field="school" className="max-w-[240px] whitespace-normal">{row.school || <span className="text-muted">–</span>}</Box>
      <Box row={row} field="student" className="max-w-[220px] whitespace-normal font-semibold text-heading">
        {row.student || <span className="font-normal text-muted">–</span>}
      </Box>
      <Box row={row} field="gender">{row.gender || <span className="text-muted">–</span>}</Box>
      <Box row={row} field="grade">{row.grade || <span className="text-muted">–</span>}</Box>
      <Box row={row} field="division">{row.division || <span className="text-muted">–</span>}</Box>
      <Box row={row} field="hands_on">
        {row.hands_on == null ? <span className="text-muted">–</span> : `${fmtScore(row.hands_on)}${row.hands_on_max ? ` / ${fmtScore(row.hands_on_max)}` : ''}`}
      </Box>
      <td className={TD} title={savedDiffers(row) ? `The old sheet also saved a score of ${fmtScore(row.saved_score)}` : undefined}>
        {row.score == null ? '–' : `${fmtScore(row.score)} / ${fmtScore(row.max_score)}`}
        {savedDiffers(row) && <><span aria-hidden="true"> *</span><span className="sr-only">. The old sheet also saved a score of {fmtScore(row.saved_score)}</span></>}
      </td>
      <td className={TD}>{percentText(row.percent)}</td>
      <td className={TD}>{percentText(row.combined)}</td>
      {showAnswers && Array.from({ length: questions }, (_, i) => {
        const letter = row.answers[i];
        const field = `q${i + 1}`;
        const changed = wasChanged(row, field);
        let tone = 'text-muted';
        // The old sheet has no answer key to mark them by: its letters are shown as they are.
        if (letter) tone = row.old ? 'text-heading' : row.marks[i] ? 'bg-leaf-wash text-leaf-ink' : 'text-danger';
        return (
          <td key={field} title={wasText(row, field) || undefined}
            className={classNames('border-b border-line/60 px-1.5 py-2 text-center align-top font-semibold', tone, changed && 'ring-2 ring-inset ring-sun')}>
            {letter || '·'}
            {changed && <span className="sr-only">, corrected. {wasText(row, field)}</span>}
          </td>
        );
      })}
      <td className={TD}><Checks row={row} /></td>
      <td className={TD}>
        {row.old ? (
          <span className="text-muted" title="The old sheet has no scan to open">–</span>
        ) : (
          <Link className="link" to={`/batches/${row.batch_id}?sheet=${row.sheet_id}`}>
            Open<span className="sr-only"> the sheet of {row.student || 'this student'}</span>
          </Link>
        )}
      </td>
    </tr>
  );
}

function StudentsTable({ page, showAnswers }: { page: StudentsPage; showAnswers: boolean }) {
  return (
    <div className="relative max-h-[72vh] overflow-auto rounded-2xl border border-line bg-white">
      <table className="w-full border-separate border-spacing-0 text-[14px] leading-5">
        <caption className="sr-only">The students of the submitted sessions, in the order of the master sheet</caption>
        <thead>
          <tr>
            {HEAD.map(h => <th key={h} scope="col" className={TH}>{h}</th>)}
            {showAnswers && Array.from({ length: page.questions }, (_, i) => (
              <th key={i} scope="col" className={classNames(TH, 'px-1.5 text-center')}>{i + 1}</th>
            ))}
            <th scope="col" className={TH}>Checks</th>
            <th scope="col" className={TH}><span className="sr-only">Sheet</span></th>
          </tr>
        </thead>
        {/* A name, marks and answers in every row: a click on a row's link is logged as "(hidden)". */}
        <tbody data-private>
          {page.rows.map(row => <StudentRow key={row.sheet_id} row={row} showAnswers={showAnswers} questions={page.questions} />)}
        </tbody>
      </table>
    </div>
  );
}

/** Approve a submitted session, take the approval back, or send it back to the fellow with a note. */
function Approval({ session: s, onDone }: { session: SubmittedSession; onDone: () => void }) {
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const where = `for ${schoolsText(s.schools) || s.name}`;
  const send = async (path: string, body: Record<string, unknown>) => {
    setBusy(true);
    setProblem('');
    try {
      await api.post<Batch>(`/api/batches/${s.id}/${path}`, body);
      setNote(null);
      onDone();
    } catch (e) {
      setProblem(e instanceof ApiError && e.status === 400 ? `${e.message}.` : problemText(e));
    } finally {
      setBusy(false);
    }
  };
  const sendBack = (e: FormEvent) => {
    e.preventDefault();
    send('reopen', { note: note || '' });
  };
  if (note !== null) {
    return (
      <form className="flex min-w-[260px] flex-col gap-2 whitespace-normal" onSubmit={sendBack}>
        <label className="field min-w-0">
          <span className="text-[14px]">What should the fellow fix?</span>
          <textarea className="input min-h-[72px] py-2 text-[14px]" maxLength={1000} value={note} disabled={busy}
            onChange={e => setNote(e.target.value)} />
        </label>
        <span className="flex flex-wrap gap-2">
          <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
            {busy ? 'Sending…' : 'Send it back'}<span className="sr-only"> ({where})</span>
          </button>
          <button type="button" className="btn btn-quiet btn-small" disabled={busy} onClick={() => setNote(null)}>Cancel</button>
        </span>
        {problem && <p role="alert" className="m-0 text-[13px] text-danger">{problem}</p>}
      </form>
    );
  }
  return (
    <span className="flex flex-col items-start gap-1.5">
      {s.approved_at ? (
        <>
          <span className="pill tone-fine py-0.5 text-[13px]" title={`Approved by ${s.approved_by}`}>Approved {friendlyDate(s.approved_at)}</span>
          <button type="button" className="link text-[13px]" disabled={busy} onClick={() => send('approve', { undo: true })}>
            Take the approval back<span className="sr-only"> ({where})</span>
          </button>
        </>
      ) : (
        <span className="flex flex-wrap gap-1.5">
          <button type="button" className="btn btn-primary btn-small" disabled={busy} onClick={() => send('approve', {})}>
            {busy ? 'Approving…' : 'Approve'}<span className="sr-only"> {where}</span>
          </button>
          <button type="button" className="btn btn-secondary btn-small" disabled={busy} onClick={() => setNote('')}>
            Send back<span className="sr-only"> {where}</span>
          </button>
        </span>
      )}
      {problem && <p role="alert" className="m-0 text-[13px] text-danger">{problem}</p>}
    </span>
  );
}

/** The students reached in each block, typed by the admin, beside what the papers count. */
function ReachTable({ blocks, onSaved }: { blocks: ReachBlock[]; onSaved: () => void }) {
  return (
    <div className="relative max-h-[72vh] overflow-auto rounded-2xl border border-line bg-white">
      <table className="w-full border-separate border-spacing-0 text-[14px] leading-5">
        <caption className="sr-only">The students reached in each block</caption>
        <thead>
          <tr>
            {['District', 'Block', 'Students reached', 'Total at the sessions', 'Assessed (papers)'].map(h => (
              <th key={h} scope="col" className={TH}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {blocks.map(b => <ReachRow key={b.place} block={b} onSaved={onSaved} />)}
        </tbody>
      </table>
    </div>
  );
}

function ReachRow({ block: b, onSaved }: { block: ReachBlock; onSaved: () => void }) {
  const stored = b.students_reached == null ? '' : String(b.students_reached);
  const [typed, setTyped] = useState(stored);
  const [state, setState] = useState<'' | 'saving' | 'saved' | 'error'>('');
  const [problem, setProblem] = useState('');
  useEffect(() => setTyped(stored), [stored]);
  const save = async () => {
    const value = typed.trim();
    if (value === stored) return;
    if (value !== '' && !/^\d+$/.test(value)) {
      setState('error');
      setProblem('A whole number, or empty.');
      return;
    }
    setState('saving');
    setProblem('');
    try {
      await api.put('/api/ignite/submitted/reach', { district: b.district, block: b.block, students_reached: value });
      setState('saved');
      onSaved();
    } catch (e) {
      setState('error');
      setProblem(problemText(e));
    }
  };
  return (
    <tr className="hover:bg-ivory/60">
      <td className={TD}>{b.district || <span className="text-muted">–</span>}</td>
      <td className={TD}>{b.block || <span className="text-muted">–</span>}</td>
      <td className={TD}>
        <span className="flex items-center gap-2">
          <input className="input h-10 w-[120px] px-3 text-[14px]" type="text" inputMode="numeric" maxLength={7} autoComplete="off"
            aria-label={`Students reached in ${b.block || 'this block'}`} value={typed} placeholder="Type"
            onChange={e => setTyped(e.target.value)} onBlur={save}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault();
                save();
              }
            }} />
          <span aria-live="polite" className="text-[13px] text-muted">
            {state === 'saving' ? 'Saving…' : state === 'saved' ? 'Saved' : ''}
          </span>
        </span>
        {state === 'error' && <p role="alert" className="m-0 mt-1 text-[13px] text-danger">{problem}</p>}
      </td>
      <td className={TD}>{b.came ?? <span className="text-muted">–</span>}</td>
      <td className={TD}>{b.assessed}</td>
    </tr>
  );
}

function SessionsTable({ sessions, onStudents, onChanged }: {
  sessions: SubmittedSession[]; onStudents: (s: SubmittedSession) => void; onChanged: () => void;
}) {
  const heads = ['Date', 'District', 'Block', 'Schools', 'Grade', 'Fellow', 'Papers', 'Came', 'Girls came', 'On the papers',
    'Average', 'Checks', 'Submitted', 'Approval'];
  return (
    <div className="relative max-h-[72vh] overflow-auto rounded-2xl border border-line bg-white">
      <table className="w-full border-separate border-spacing-0 text-[14px] leading-5">
        <caption className="sr-only">The submitted sessions</caption>
        <thead>
          <tr>
            {heads.map(h => <th key={h} scope="col" className={TH}>{h}</th>)}
            <th scope="col" className={TH}><span className="sr-only">Open</span></th>
          </tr>
        </thead>
        <tbody>
          {sessions.map(s => (
            <tr key={s.id} className="hover:bg-ivory/60">
              <td className={TD}>{dayText(s.assessed_on) || <span className="text-muted">–</span>}</td>
              <td className={TD}>{s.district}</td>
              <td className={TD}>{s.block}</td>
              <td className={classNames(TD, 'max-w-[240px] whitespace-normal')} title={s.schools.join(', ')}>{schoolsText(s.schools) || '–'}</td>
              <td className={TD}>{s.grade ? `${s.grade}${s.division ? ` ${s.division}` : ''}` : <span className="text-muted">–</span>}</td>
              <td className={TD}>{s.fellow}</td>
              <td className={TD}>{s.papers}</td>
              <td className={TD}>{s.students_reached ?? <span className="text-muted">–</span>}</td>
              <td className={TD}>{s.girls_reached ?? <span className="text-muted">–</span>}</td>
              <td className={TD}>{s.girls_on_papers} girls, {s.boys_on_papers} boys</td>
              <td className={TD}>{percentText(s.average_percent)}</td>
              <td className={TD}>
                <span className="flex flex-wrap gap-1.5">
                  {s.changed > 0 && <span className="pill tone-check py-0.5 text-[13px]">{s.changed} changed</span>}
                  {s.duplicates > 0 && <span className="pill tone-check py-0.5 text-[13px]">{s.duplicates} duplicate?</span>}
                  {s.missing > 0 && <span className="pill tone-error py-0.5 text-[13px]">{s.missing} missing</span>}
                  {s.by_hand > 0 && <span className="pill tone-neutral py-0.5 text-[13px]">{s.by_hand} typed in</span>}
                  {s.dashboard_left_out && <span className="pill tone-neutral py-0.5 text-[13px]">Not on the dashboard</span>}
                </span>
              </td>
              <td className={TD}>{friendlyDate(s.submitted_at)}</td>
              <td className={TD}><Approval session={s} onDone={onChanged} /></td>
              <td className={TD}>
                <span className="flex items-center gap-3">
                  <button type="button" className="btn btn-secondary btn-small" onClick={() => onStudents(s)}>
                    Students<span className="sr-only"> of {schoolsText(s.schools) || s.name}</span>
                  </button>
                  <Link className="link" to={`/batches/${s.id}`}>Results<span className="sr-only"> of {schoolsText(s.schools) || s.name}</span></Link>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function SubmittedPage() {
  const [params, setParams] = useSearchParams();
  const asked = params.get('view');
  const view: 'sessions' | 'students' | 'reach' = asked === 'students' ? 'students' : asked === 'reach' ? 'reach' : 'sessions';
  const showAnswers = params.get('answers') === '1';
  const offset = Math.max(0, Number(params.get('offset')) || 0);
  const filters = useMemo(() => filtersFromParams(params), [params]);
  const query = queryOf(filters);

  const [overview, setOverview] = useState<SubmittedOverview | null>(null);
  const [page, setPage] = useState<StudentsPage | null>(null);
  const [reach, setReach] = useState<ReachBlock[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  // Only the newest load may update the page, so a slow older answer never replaces a newer one.
  const sessionsTicket = useRef(0);
  const studentsTicket = useRef(0);

  const loadSessions = useCallback(async () => {
    const mine = ++sessionsTicket.current;
    setBusy(true);
    try {
      const found = await api.get<SubmittedOverview>(`/api/ignite/submitted/sessions?${query}`);
      if (mine !== sessionsTicket.current) return;
      setOverview(found);
      setLoadError('');
    } catch (e) {
      if (mine === sessionsTicket.current) setLoadError(problemText(e));
    } finally {
      if (mine === sessionsTicket.current) setBusy(false);
    }
  }, [query]);

  const loadStudents = useCallback(async () => {
    const mine = ++studentsTicket.current;
    try {
      const found = await api.get<StudentsPage>(`/api/ignite/submitted/students?${queryOf(filters, { offset, limit: PAGE })}`);
      if (mine !== studentsTicket.current) return;
      setPage(found);
      setLoadError('');
    } catch (e) {
      if (mine === studentsTicket.current) setLoadError(problemText(e));
    }
    // filters is read through query
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, offset]);

  useEffect(() => {
    loadSessions();
    return () => {
      sessionsTicket.current += 1;
    };
  }, [loadSessions]);
  const loadReach = useCallback(async () => {
    try {
      setReach((await api.get<{ blocks: ReachBlock[] }>('/api/ignite/submitted/reach')).blocks);
      setLoadError('');
    } catch (e) {
      setLoadError(problemText(e));
    }
  }, []);
  useEffect(() => {
    if (view === 'reach') loadReach();
  }, [view, loadReach]);
  useEffect(() => {
    if (view !== 'students') return undefined;
    loadStudents();
    return () => {
      studentsTicket.current += 1;
    };
  }, [view, loadStudents]);

  const change = useCallback((patch: Record<string, string | null>, keepOffset = false) => {
    setParams(prev => {
      const next = new URLSearchParams(prev);
      Object.entries(patch).forEach(([k, v]) => {
        if (v) next.set(k, v);
        else next.delete(k);
      });
      if (!keepOffset) next.delete('offset');
      return next;
    }, { replace: true });
  }, [setParams]);

  const reload = useCallback(() => {
    setLoadError('');
    loadSessions();
    if (view === 'students') loadStudents();
    if (view === 'reach') loadReach();
  }, [loadSessions, loadStudents, loadReach, view]);

  // After the old sheet is loaded or removed: back to the first page, off the "Old sheet" choice when it is gone.
  const oldChanged = useCallback((removed: boolean) => {
    change(removed && filters.source === 'old' ? { source: null } : {});
    reload();
  }, [change, filters.source, reload]);

  // The search box types freely; the page asks the server a moment after the typing stops.
  const [search, setSearch] = useState(filters.q);
  useEffect(() => setSearch(filters.q), [filters.q]);
  useEffect(() => {
    if (search.trim() === filters.q) return undefined;
    const timer = window.setTimeout(() => change({ q: search.trim() || null }), 350);
    return () => window.clearTimeout(timer);
  }, [search, filters.q, change]);

  const options = overview?.options;
  const blocks = useMemo(() => {
    const here = (options?.blocks || []).filter(b => !filters.district || b.district.toLowerCase() === filters.district.toLowerCase());
    return Array.from(new Set(here.map(b => b.block)));
  }, [options, filters.district]);

  const setFlag = (value: string) => change({
    flag: (filters.flag.includes(value) ? filters.flag.filter(f => f !== value) : [...filters.flag, value]).join(',') || null,
  });
  const clear = () => change(Object.fromEntries([...TEXT_KEYS, 'flag'].map(k => [k, null])));
  const counts: Record<string, number | undefined> = {
    changed: overview?.totals.changed, duplicate: overview?.totals.duplicates, missing: overview?.totals.missing,
    left_out: overview?.left_out,
  };
  const exportQuery = queryOf(filters);
  const openedSession = filters.session ? overview?.sessions.find(s => s.id === filters.session) : undefined;
  const total = page?.total ?? 0;
  const first = total === 0 ? 0 : offset + 1;
  const last = Math.min(total, offset + PAGE);

  return (
    <div className="page flex flex-col gap-5 !max-w-[1560px]">
      <div className="flex flex-col gap-2">
        <h1 className="page-title">Submitted data</h1>
        <p className="hint">
          Everything the fellows have submitted, as the master sheet. A box the fellow corrected after the scan is marked, and
          says what the scan first read. To change something, open the sheet. Approve each session once it is checked, or
          send it back to the fellow with a note.
        </p>
      </div>

      {loadError && (
        <div className="flex flex-col items-start gap-3">
          <Notice tone="error" className="w-full">
            {overview ? 'The data could not be refreshed, so it may be out of date.' : 'The data could not be loaded.'} {loadError}
          </Notice>
          <button type="button" className="btn btn-secondary" onClick={reload}>
            <IconRefresh /> Try again
          </button>
        </div>
      )}

      {!overview ? (
        !loadError && <SubmittedSkeleton />
      ) : (
        <>
          <OldSheetCard old={overview.old} onChanged={oldChanged} />

          <section aria-label="Filters" className="card flex flex-col gap-4">
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
              {(overview.old || filters.source) && (
                <div className="field min-w-0">
                  <span>Where from</span>
                  <SelectBox aria-label="Where from" value={filters.source} options={SOURCES}
                    onChange={source => change({ source: source || null })} />
                </div>
              )}
              <div className="field min-w-0">
                <span>Approval</span>
                <SelectBox aria-label="Approval" value={filters.status} options={STATUSES}
                  onChange={status => change({ status: status || null })} />
              </div>
              <div className="field min-w-0">
                <span>District</span>
                <SelectBox aria-label="District" value={filters.district}
                  options={[all('All districts'), ...(options?.districts || []).map(d => ({ value: d, label: d }))]}
                  onChange={district => change({ district: district || null, block: null })} />
              </div>
              <div className="field min-w-0">
                <span>Block</span>
                <SelectBox aria-label="Block" value={filters.block}
                  options={[all('All blocks'), ...blocks.map(b => ({ value: b, label: b }))]}
                  onChange={block => change({ block: block || null })} />
              </div>
              <div className="field min-w-0">
                <span>Fellow</span>
                <SelectBox aria-label="Fellow" value={filters.fellow}
                  options={[all('All fellows'), ...(options?.fellows || []).map(f => ({
                    value: f.email, label: f.students != null ? `${f.name} (${f.students} students)` : f.name }))]}
                  onChange={fellow => change({ fellow: fellow || null })} />
              </div>
              <div className="field min-w-0">
                <span>School</span>
                <SelectBox aria-label="School" value={filters.school}
                  options={[all('All schools'), ...(options?.schools || []).map(s => ({ value: s, label: s }))]}
                  onChange={school => change({ school: school || null })} />
              </div>
              <div className="field min-w-0">
                <span>Grade</span>
                <SelectBox aria-label="Grade" value={filters.grade}
                  options={[all('All grades'), ...(options?.grades || []).map(g => ({ value: g, label: `Grade ${g}` }))]}
                  onChange={grade => change({ grade: grade || null })} />
              </div>
              <label className="field min-w-0">
                <span>Search <span className="field-note">(student or school)</span></span>
                <input className="input" type="search" autoComplete="off" maxLength={80} value={search}
                  placeholder="e.g. Asha" onChange={e => setSearch(e.target.value)} />
              </label>
              <DayPicker label="From the day" value={filters.from} max={filters.to || todayInIndia()}
                onChange={day => change({ from: day || null })} />
              <DayPicker label="To the day" value={filters.to} max={todayInIndia()} onChange={day => change({ to: day || null })} />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {FLAGS.map(f => {
                const n = counts[f.value];
                const on = filters.flag.includes(f.value);
                if (f.value === 'left_out' && !on && !n) return null;
                if (f.value === 'hand' && !on && view === 'sessions') return null;
                return (
                  <Chip key={f.value} pressed={on} onClick={() => setFlag(f.value)}>
                    {f.label}{n ? ` (${n})` : ''}
                  </Chip>
                );
              })}
              {filterCount(filters) > 0 && (
                <button type="button" className="btn btn-quiet btn-small" onClick={clear}>Clear the filters</button>
              )}
            </div>
          </section>

          <Strip totals={overview.totals} />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="What to show">
              <Chip pressed={view === 'sessions'} onClick={() => change({ view: null, session: null, offset: null })}>Sessions</Chip>
              <Chip pressed={view === 'students'} onClick={() => change({ view: 'students' })}>Students</Chip>
              <Chip pressed={view === 'reach'} onClick={() => change({ view: 'reach', session: null })}>Reach by block</Chip>
              {view === 'students' && (
                <Chip pressed={showAnswers} onClick={() => change({ answers: showAnswers ? null : '1' }, true)}>Show the answers</Chip>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <a className="btn btn-secondary btn-small" href={`/api/ignite/submitted/students.xlsx?${exportQuery}`} download>
                <IconDownload size={20} /> Excel
              </a>
              <a className="btn btn-secondary btn-small" href={`/api/ignite/submitted/students.csv?${exportQuery}`} download>
                <IconDownload size={20} /> CSV
              </a>
            </div>
          </div>
          <p className="hint -mt-2.5">The downloads have the master sheet&apos;s columns and follow the filters above.</p>

          {openedSession && (
            <div className="flex flex-wrap items-center gap-3">
              <p className="m-0 font-semibold text-heading">
                {openedSession.name}: {[openedSession.district, openedSession.block, schoolsText(openedSession.schools)].filter(Boolean).join(', ')}
              </p>
              <button type="button" className="btn btn-quiet btn-small" onClick={() => change({ session: null })}>Show every session</button>
              <Link className="link" to={`/batches/${openedSession.id}`}>Open the batch</Link>
            </div>
          )}

          <div className={classNames('flex flex-col gap-3 transition-opacity', busy && 'opacity-60')} aria-busy={busy}>
            {view === 'reach' ? (
              !reach ? (
                !loadError && <SubmittedSkeleton />
              ) : (
                <>
                  <p className="hint">
                    Type the students reached in each block. The students assessed are counted from the papers: the
                    old sheet&apos;s and every submitted session&apos;s. This list does not follow the filters.
                  </p>
                  {reach.length === 0 ? (
                    <EmptyState title="No block yet">A block shows here once a session or the old sheet has one.</EmptyState>
                  ) : (
                    <ReachTable blocks={reach} onSaved={loadReach} />
                  )}
                </>
              )
            ) : view === 'sessions' ? (
              overview.sessions.length === 0 && filters.source === 'old' ? (
                <EmptyState title="The old sheet has no sessions"
                  action={<button type="button" className="btn btn-secondary" onClick={() => change({ view: 'students' })}>Show its students</button>}>
                  It was kept by hand, so its students are not grouped into sessions.
                </EmptyState>
              ) : overview.sessions.length === 0 ? (
                <EmptyState title={filterCount(filters) ? 'No session matches' : 'Nothing submitted yet'}
                  action={filterCount(filters) ? <button type="button" className="btn btn-secondary" onClick={clear}>Clear the filters</button> : undefined}>
                  {filterCount(filters) ? 'Change or clear a filter to see more.' : 'A batch shows here once a teacher submits it.'}
                </EmptyState>
              ) : (
                <>
                  <LiveCount text={`${plural(overview.sessions.length, 'session')} shown`} />
                  <SessionsTable sessions={overview.sessions} onChanged={loadSessions}
                    onStudents={s => change({ view: 'students', session: s.id })} />
                </>
              )
            ) : !page ? (
              !loadError && <SubmittedSkeleton />
            ) : page.total === 0 ? (
              <EmptyState title={filterCount(filters) ? 'No student matches' : 'Nothing submitted yet'}
                action={filterCount(filters) ? <button type="button" className="btn btn-secondary" onClick={clear}>Clear the filters</button> : undefined}>
                {filterCount(filters) ? 'Change or clear a filter to see more.' : 'A batch shows here once a teacher submits it.'}
              </EmptyState>
            ) : (
              <>
                <LiveCount text={`${plural(total, 'student')} match`} />
                <StudentsTable page={page} showAnswers={showAnswers} />
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="hint">Students {first} to {last} of {total}</p>
                  <div className="flex gap-2">
                    <button type="button" className="btn btn-secondary btn-small" disabled={offset === 0}
                      onClick={() => change({ offset: offset - PAGE > 0 ? String(offset - PAGE) : null }, true)}>
                      Earlier
                    </button>
                    <button type="button" className="btn btn-secondary btn-small" disabled={last >= total}
                      onClick={() => change({ offset: String(offset + PAGE) }, true)}>
                      Later
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
