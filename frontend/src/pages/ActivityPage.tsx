// The activity log (admins only): one row for each thing the app wrote down about what people did. Who, when,
// what, and where, newest first, 50 to a page. The page only reads. Its filters (the person, the kinds of event,
// a first and a last day, some words to search for, and which page) are kept in the address, so a link or a
// reload shows the same list, and the two downloads carry the same filters. Student names and answers are never
// in the log. docs/ACTIVITY_LOG.md is the contract.
import classNames from 'classnames';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import DayPicker from '../components/DayPicker';
import { IconDownload, IconRefresh } from '../components/Icons';
import SelectBox from '../components/SelectBox';
import ActivitySkeleton from '../components/skeletons/ActivitySkeleton';
import { Chip, EmptyState, LiveCount, Notice } from '../components/ui';
import { api, User } from '../lib/api';
import {
  ACTIVITY_PAGE, ACTIVITY_TYPES, ActivityAnswer, activityFiltersFromParams, activityQuery, ActivityRow, cleanName, countText, detailText,
  exportHref, hasFilters, liveText, personChoices, problemText, rangeText, toneOf, typeLabel, whatPhrase, whenText, XLSX_MAX_ROWS,
} from '../lib/activityLog';
import { todayInIndia } from '../lib/ignite';

const TH = 'sticky top-0 z-10 whitespace-nowrap border-b border-line bg-ivory px-3 py-2.5 text-left text-[13px] font-semibold uppercase tracking-wide text-muted';
const TD = 'whitespace-nowrap border-b border-line/60 px-3 py-2 align-top';
const HEAD = ['When', 'Person', 'Event', 'What happened', 'Where', 'Details'];
/** How a paging button looks while it has nowhere to go (it stays a button, so the focus stays on it). */
const PAGER_OFF = 'aria-disabled:cursor-not-allowed aria-disabled:border-line aria-disabled:text-muted '
  + 'aria-disabled:hover:border-line aria-disabled:hover:text-muted';

function EventRow({ row, labels }: { row: ActivityRow; labels: Record<string, string> }) {
  const name = cleanName(row.user_name);
  const where = row.route || row.path;
  return (
    <tr className="hover:bg-ivory/60">
      <td className={TD}>
        <time dateTime={row.occurred_at} title={row.occurred_at}>{whenText(row.occurred_at)}</time>
      </td>
      <td className={classNames(TD, 'max-w-[260px] whitespace-normal break-words')}>
        {name ? (
          <>
            <span className="block font-semibold text-heading">{name}</span>
            <span className="block text-[13px] text-muted">{row.user_email}</span>
          </>
        ) : (
          <span className="block font-semibold text-heading">{row.user_email}</span>
        )}
      </td>
      <td className={TD}>
        <span className={classNames('pill py-0.5 text-[13px]', toneOf(row.event_type))}>{typeLabel(row.event_type, labels)}</span>
      </td>
      <td className={classNames(TD, 'max-w-[380px] whitespace-normal')}>{whatPhrase(row, labels)}</td>
      {/* The route keeps ids out of the way; the address as it was is a hover away. */}
      <td className={classNames(TD, 'max-w-[280px] whitespace-normal break-words text-muted')} title={row.path || undefined}>
        {where || '–'}
      </td>
      <td className={classNames(TD, 'max-w-[320px] whitespace-normal break-words')}>{detailText(row.detail)}</td>
    </tr>
  );
}

function EventsTable({ rows, labels }: { rows: ActivityRow[]; labels: Record<string, string> }) {
  // A new page of rows starts at its top, not wherever the last page was scrolled to.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (box.current) box.current.scrollTop = 0;
  }, [rows]);
  return (
    <div ref={box} className="relative max-h-[72vh] overflow-auto rounded-2xl border border-line bg-white">
      <table className="w-full border-separate border-spacing-0 text-[14px] leading-5">
        <caption className="sr-only">The events of the activity log, newest first</caption>
        <thead>
          <tr>
            {HEAD.map(h => <th key={h} scope="col" className={TH}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map(row => <EventRow key={row.id} row={row} labels={labels} />)}
        </tbody>
      </table>
    </div>
  );
}

export default function ActivityPage() {
  const [params, setParams] = useSearchParams();
  const offset = Math.max(0, Math.floor(Number(params.get('offset')) || 0));

  const [answer, setAnswer] = useState<ActivityAnswer | null>(null);
  const [people, setPeople] = useState<User[] | null>(null);
  const [peopleFailed, setPeopleFailed] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  // Only the newest load may update the page, so a slow older answer never replaces a newer one.
  const ticket = useRef(0);

  // The chips come from the server's own list; until its first answer the page uses the same list.
  const types = answer && answer.types && answer.types.length > 0 ? answer.types : ACTIVITY_TYPES;
  const known = useMemo(() => types.map(t => t.value), [types]);
  const labels = useMemo(() => Object.fromEntries(types.map((t): [string, string] => [t.value, t.label])), [types]);
  const filters = useMemo(() => activityFiltersFromParams(params, known), [params, known]);
  const query = activityQuery(filters, { offset, limit: ACTIVITY_PAGE });

  const load = useCallback(async () => {
    const mine = ++ticket.current;
    setBusy(true);
    try {
      const found = await api.get<ActivityAnswer>(`/api/activity?${query}`);
      if (mine !== ticket.current) return;
      setAnswer(found);
      setLoadError('');
    } catch (e) {
      if (mine === ticket.current) setLoadError(problemText(e));
    } finally {
      if (mine === ticket.current) setBusy(false);
    }
  }, [query]);

  useEffect(() => {
    load();
    return () => {
      ticket.current += 1;
    };
  }, [load]);

  // The people for the person box. The log is readable without them, so a failure here only costs the choices.
  const loadPeople = useCallback(async () => {
    try {
      const list = await api.get<User[]>('/api/users');
      setPeople(Array.isArray(list) ? list : []);
      setPeopleFailed(false);
    } catch {
      setPeopleFailed(true);
    }
  }, []);
  useEffect(() => {
    loadPeople();
  }, [loadPeople]);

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
    load();
    if (!people) loadPeople();
  }, [load, loadPeople, people]);

  // The search box types freely; the page asks the server a moment after the typing stops.
  // The address holds the words trimmed, so a space typed at the end of a word (before the next word) must not be
  // taken back out of the box when the address catches up.
  const [search, setSearch] = useState(filters.q);
  useEffect(() => setSearch(typed => (typed.trim() === filters.q ? typed : filters.q)), [filters.q]);
  useEffect(() => {
    if (search.trim() === filters.q) return undefined;
    const timer = window.setTimeout(() => change({ q: search.trim() || null }), 350);
    return () => window.clearTimeout(timer);
  }, [search, filters.q, change]);

  const rows = answer?.rows ?? [];
  const total = answer?.total ?? 0;
  const counts = answer?.counts ?? {};
  // The page on screen is the answer's, which can be a page behind the address while the next one loads: the
  // line above the table and the paging buttons follow the rows that are shown, so a double click cannot skip a page.
  const shown = answer?.offset ?? offset;

  // A page past the end (a link kept from when the log was longer) goes back to the first page.
  useEffect(() => {
    if (answer && answer.rows.length === 0 && answer.total > 0 && offset > 0) change({ offset: null }, true);
  }, [answer, offset, change]);

  const toggleType = (value: string) => change({
    type: (filters.type.includes(value) ? filters.type.filter(t => t !== value) : [...filters.type, value]).join(',') || null,
  });
  const clear = () => change({ user: null, type: null, from: null, to: null, q: null });
  const choices = useMemo(() => personChoices(people || [], filters.user), [people, filters.user]);
  const range = rangeText(shown, rows.length, total);
  // More rows than an Excel file takes: the download is off, and the page says so (the server would refuse).
  const xlsxMax = answer?.xlsx_max_rows ?? XLSX_MAX_ROWS;
  const tooBigForExcel = !!answer && total > xlsxMax;
  const atFirst = shown === 0;
  const atLast = shown + rows.length >= total;

  return (
    <div className="page flex flex-col gap-5 !max-w-[1560px]">
      <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-3">
        <div className="flex min-w-[260px] flex-1 flex-col gap-2">
          <h1 className="page-title">Activity log</h1>
          <p className="hint">
            Who did what and when: sign-ins, pages opened, buttons pressed, and every upload, approval, edit and delete.
            Student names and answers are never recorded here.
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:items-end">
          <div className="flex flex-wrap items-center gap-2">
            <a className="btn btn-secondary btn-small" href={exportHref('csv', filters)} download>
              <IconDownload size={20} /> Download CSV
            </a>
            {tooBigForExcel ? (
              <button type="button" className="btn btn-secondary btn-small" disabled aria-describedby="excel-limit">
                <IconDownload size={20} /> Download Excel
              </button>
            ) : (
              <a className="btn btn-secondary btn-small" href={exportHref('xlsx', filters)} download>
                <IconDownload size={20} /> Download Excel
              </a>
            )}
          </div>
          <p className="hint sm:max-w-[340px] sm:text-right">
            The CSV has one row per event and times in UTC. It is made to be copied into Microsoft Fabric.
          </p>
          {tooBigForExcel && (
            <p id="excel-limit" className="hint font-semibold sm:max-w-[340px] sm:text-right">
              Excel holds at most {countText(xlsxMax)} rows. Narrow the dates or download the CSV.
            </p>
          )}
        </div>
      </div>

      {loadError && (
        <div className="flex flex-col items-start gap-3">
          <Notice tone="error" className="w-full">
            {answer ? 'The log could not be refreshed, so it may be out of date.' : 'The activity log could not be loaded.'} {loadError}
          </Notice>
          <button type="button" className="btn btn-secondary" onClick={reload}>
            <IconRefresh /> Try again
          </button>
        </div>
      )}

      <section aria-label="Filters" className="card flex flex-col gap-4">
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
          {/* data-private: the box and its choices show people's names, which a click must not write down. */}
          <div className="field min-w-0" data-private>
            <span>Person</span>
            <SelectBox aria-label="Person" value={filters.user} options={choices} onChange={user => change({ user: user || null })} />
            {peopleFailed && !people && <span className="field-note">The list of people could not be loaded.</span>}
          </div>
          <DayPicker label="From the day" value={filters.from} max={filters.to || todayInIndia()}
            onChange={day => change({ from: day || null })} />
          <DayPicker label="To the day" value={filters.to} max={todayInIndia()} onChange={day => change({ to: day || null })} />
          <label className="field min-w-0">
            <span>Search</span>
            <input className="input" type="search" autoComplete="off" maxLength={80} value={search}
              placeholder="A button, a page or a name" onChange={e => setSearch(e.target.value)} />
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Kinds of event" className="flex flex-wrap items-center gap-2">
            {types.map(t => (
              <Chip key={t.value} pressed={filters.type.includes(t.value)} onClick={() => toggleType(t.value)}>
                {t.label}{answer ? ` (${countText(counts[t.value] ?? 0)})` : ''}
              </Chip>
            ))}
          </div>
          {hasFilters(filters) && (
            <button type="button" className="btn btn-quiet btn-small" onClick={clear}>Clear the filters</button>
          )}
        </div>
      </section>

      {answer && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          {range ? <p className="hint">{range}</p> : <span />}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-secondary btn-small" onClick={reload}>
              <IconRefresh size={20} /> Refresh
            </button>
            {total > 0 && (
              <>
                {/* aria-disabled, not disabled: a button that goes off while it has the focus would drop the focus. */}
                <button type="button" className={classNames('btn btn-secondary btn-small', PAGER_OFF)} aria-disabled={atFirst}
                  onClick={() => {
                    if (!atFirst) change({ offset: shown - ACTIVITY_PAGE > 0 ? String(shown - ACTIVITY_PAGE) : null }, true);
                  }}>
                  Newer
                </button>
                <button type="button" className={classNames('btn btn-secondary btn-small', PAGER_OFF)} aria-disabled={atLast}
                  onClick={() => {
                    if (!atLast) change({ offset: String(shown + ACTIVITY_PAGE) }, true);
                  }}>
                  Older
                </button>
              </>
            )}
          </div>
        </div>
      )}

      <div className={classNames('flex flex-col gap-3 transition-opacity', busy && 'opacity-60')} aria-busy={busy}>
        {!answer ? (
          !loadError && <ActivitySkeleton filters={false} />
        ) : (
          <>
            <LiveCount text={liveText(shown, total, ACTIVITY_PAGE)} />
            {rows.length > 0 ? (
              <EventsTable rows={rows} labels={labels} />
            ) : total === 0 || shown === 0 ? (
              <EmptyState title="No events match these filters.">
                {hasFilters(filters) ? 'Change or clear a filter to see more.' : 'Events show here once people use the app.'}
              </EmptyState>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
