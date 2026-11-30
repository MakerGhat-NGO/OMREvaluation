// IGNITE: the team's old master sheet (the students up to 3 November) on the admin Data page. An admin chooses
// the sheet's Excel file here; its students then show in the table beside the ones the fellows submit, marked
// "Old sheet". The file is read once and not kept, loading another replaces the first, and Remove takes the
// students out again. The card says what the load found, so a person can see at once what was put right and
// what could not be.
import { ChangeEvent, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { friendlyDate, plural } from '../../lib/format';
import { OldSheet, problemText } from '../../lib/submitted';
import { IconTrash, IconUpload } from '../Icons';
import { Notice } from '../ui';

const URL = '/api/ignite/submitted/old';

/** What the load found, one short line for each thing a person may want to check. */
export function findings(old: OldSheet): string[] {
  const { dates, scores } = old;
  const students = (n: number) => plural(n, 'student');
  const out = [
    `Answers found for ${old.with_answers} of the ${old.students} students.`,
    `Day of the test: placed for ${students(dates.placed)}, not in the sheet for ${dates.none}`
      + (dates.unplaced ? `, and ${dates.unplaced} could not be placed (left empty: the sheet's own text shows when you point at the empty box).` : '.'),
  ];
  if (old.swapped_sheet) {
    out.push(`The sheet's date cells had day and month the wrong way round (7 October saved as 10 July): turned back for ${students(dates.swapped)}.`
      + `${dates.year_fixed ? ` A wrong year (2027, 2028 ...) was put to 2026 for ${students(dates.year_fixed)}.` : ''}`);
  } else if (dates.year_fixed) {
    out.push(`A wrong year (2027, 2028 ...) was put to 2026 for ${students(dates.year_fixed)}.`);
  }
  if (scores.differ) {
    out.push(`The saved score differs from the manual score for ${students(scores.differ)}. The page shows the manual one (the one the sheet's percent uses), `
      + 'marked with a star; the download has both.');
  }
  if (scores.only_manual) out.push(`Only a manual score: ${students(scores.only_manual)}.`);
  if (scores.only_saved) out.push(`Only a saved score: ${students(scores.only_saved)}.`);
  if (scores.none) out.push(`No score at all: ${students(scores.none)}.`);
  out.push(`No grade: ${students(old.no_grade)}. No gender: ${students(old.no_gender)}.`);
  if (old.from_answers_tab) out.push(`Only on the answers tab: ${students(old.from_answers_tab)}.`);
  return out;
}

export default function OldSheetCard({ old, onChanged }: { old: OldSheet | null; onChanged: (removed: boolean) => void }) {
  const picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<'' | 'load' | 'remove'>('');
  const [problem, setProblem] = useState('');
  const [done, setDone] = useState('');

  async function picked(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';                                    // so the same file can be chosen again
    if (!file) return;
    if (old && !window.confirm(`Replace the students loaded from ${old.file} with the ones in ${file.name}?`)) return;
    setBusy('load');
    setProblem('');
    setDone('');
    try {
      const form = new FormData();
      form.append('file', file);
      const found = await api.upload<OldSheet>(URL, form);
      setDone(`${plural(found.students, 'student')} from ${file.name} ${found.students === 1 ? 'is' : 'are'} on the page now.`);
      onChanged(false);
    } catch (err) {
      setProblem(problemText(err));
    } finally {
      setBusy('');
    }
  }

  async function remove() {
    if (!old || !window.confirm(`Take the ${old.students} students of the old sheet off this page? The students from the app stay, and you can load the file again.`)) return;
    setBusy('remove');
    setProblem('');
    setDone('');
    try {
      await api.del(URL);
      onChanged(true);
    } catch (err) {
      setProblem(problemText(err));
    } finally {
      setBusy('');
    }
  }

  return (
    <section aria-labelledby="old-sheet-title" className="card flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id="old-sheet-title" className="section-title">The old master sheet</h2>
          <p className="hint">
            {old
              ? `${plural(old.students, 'student')} from ${old.file}, loaded ${friendlyDate(old.at)} by ${old.by}. They show in the table marked Old sheet, before the students from the app. `
                + 'The dashboard does not count them.'
              : "The team's master sheet up to 3 November is not on this page yet. Choose its Excel file to add its students here, "
                + 'before the ones the fellows submit. The file is read once and not kept.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-secondary btn-small" disabled={busy !== ''} onClick={() => picker.current?.click()}>
            <IconUpload size={20} /> {busy === 'load' ? 'Reading the file…' : old ? 'Load another file' : 'Choose the Excel file'}
          </button>
          {old && (
            <button type="button" className="btn btn-quiet btn-small" disabled={busy !== ''} onClick={remove}>
              <IconTrash size={20} /> {busy === 'remove' ? 'Removing…' : 'Remove the old sheet'}
            </button>
          )}
        </div>
      </div>
      <input ref={picker} type="file" accept=".xlsx,.xlsm" className="hidden" aria-label="The master sheet's Excel file" onChange={picked} />
      {problem && <Notice tone="error">{problem}</Notice>}
      {done && <Notice tone="success" onClose={() => setDone('')}>{done}</Notice>}
      {old && (
        <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-[15px] leading-6 text-heading">
          <li>{Object.entries(old.sources).map(([label, n]) => `${n} in "${label}"`).join(', ')}.</li>
          {findings(old).map(line => <li key={line}>{line}</li>)}
        </ul>
      )}
    </section>
  );
}
