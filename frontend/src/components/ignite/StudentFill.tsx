// IGNITE: what one paper still lacks before Submit, filled in right under the student in the results
// list: a school (when the session has students from many schools), a grade (when neither the student,
// the session nor the answer key has one) and a roll number (when the answer key uses them). Each is
// saved as soon as it is typed or picked, so a class can be done in one go. Shown only while something is
// missing, so a batch that was read well has none of it. A gender is optional (the call on 1 December):
// it is added in the sheet's correction form. TwinFix, below, settles a student on the list twice.
import { useState } from 'react';
import { api, ApiError, Sheet } from '../../lib/api';
import { capitalise } from '../../lib/format';
import SelectBox from '../SelectBox';

export interface Lacks { gender: boolean; school: boolean; grade: boolean; roll?: boolean; }

function problemText(e: unknown): string {
  if (!(e instanceof ApiError) || e.status >= 500 || e.status === 401) return 'Not saved. Try again.';
  const said = capitalise(e.message || 'that did not work');
  return /[.!?]$/.test(said) ? said : `${said}.`;
}

export default function StudentFill({ sheet, schools, lacks, who, onSaved }: {
  sheet: Sheet;
  /** The schools of the session: the school of a student is one of them. */
  schools: string[];
  lacks: Lacks;
  /** The student's name (or file), for screen readers. */
  who: string;
  onSaved: (sheet: Sheet) => void;
}) {
  const [grade, setGrade] = useState('');
  const [roll, setRoll] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  const send = async (body: Record<string, unknown>) => {
    setBusy(true);
    setProblem('');
    try {
      onSaved(await api.patch<Sheet>(`/api/sheets/${sheet.id}`, body));
    } catch (e) {
      setProblem(problemText(e));
    } finally {
      setBusy(false);
    }
  };
  const saveGrade = () => {
    const typed = grade.trim();
    if (typed) send({ grade: typed });
  };
  const saveRoll = () => {
    const typed = roll.trim();
    if (typed) send({ fields: { 'Roll Number': typed } });
  };

  const label = 'text-[13px] font-semibold leading-4 text-sun-ink';
  return (
    <div role="group" aria-label={`Details missing for ${who}`}
      className="flex flex-wrap items-end gap-x-4 gap-y-2.5 rounded-2xl border border-line bg-ivory px-4 py-3">
      {lacks.gender && (
        <div role="group" aria-label={`Gender of ${who}`} className="flex flex-col gap-1">
          <span aria-hidden="true" className={label}>No gender yet</span>
          <span className="flex gap-2">
            {(['Male', 'Female'] as const).map(g => (
              <button key={g} type="button" className="btn btn-secondary btn-small" disabled={busy}
                onClick={() => send({ fields: { gender: g } })}>
                {g}
              </button>
            ))}
          </span>
        </div>
      )}
      {lacks.school && (
        <div className="flex min-w-[180px] flex-1 flex-col gap-1">
          <span aria-hidden="true" className={label}>No school yet</span>
          <SelectBox className="select select-small" aria-label={`School of ${who}`} value="" placeholder="Pick the school"
            disabled={busy} options={schools.map(name => ({ value: name, label: name }))}
            onChange={name => send({ school: name })} />
        </div>
      )}
      {lacks.grade && (
        <div className="flex w-[130px] flex-col gap-1">
          <span aria-hidden="true" className={label}>No grade yet</span>
          <input type="text" maxLength={50} autoComplete="off" value={grade} disabled={busy} placeholder="e.g. 7"
            aria-label={`Grade of ${who}`} className="input h-11 px-3 text-[15px]"
            onChange={e => setGrade(e.target.value)} onBlur={saveGrade}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault();
                saveGrade();
              }
            }} />
        </div>
      )}
      {lacks.roll && (
        <div className="flex w-[150px] flex-col gap-1">
          <span aria-hidden="true" className={label}>No roll number yet</span>
          <input type="text" maxLength={20} autoComplete="off" value={roll} disabled={busy} placeholder="As on the paper"
            aria-label={`Roll number of ${who}`} className="input h-11 px-3 text-[15px]"
            onChange={e => setRoll(e.target.value)} onBlur={saveRoll}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault();
                saveRoll();
              }
            }} />
        </div>
      )}
      {problem && <p role="alert" className="m-0 basis-full text-[14px] leading-5 text-danger">{problem}</p>}
    </div>
  );
}

/** Under a paper that looks like the same student as another one (same name and grade): the fellow keeps
 *  one paper and leaves the other out, or says they are two students. Submit waits until it is settled.
 *  onChanged: the papers of the session are asked for again (an answer settles the others too). */
export function TwinFix({ sheet, others, who, onChanged }: {
  sheet: Sheet;
  /** How the other papers like it are called in the list ("Asha Kale, page 3"). */
  others: string[];
  who: string;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const send = async (body: Record<string, unknown>) => {
    setBusy(true);
    setProblem('');
    try {
      await api.patch<Sheet>(`/api/sheets/${sheet.id}`, body);
      onChanged();
    } catch (e) {
      setProblem(problemText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="group" aria-label={`${who} may be on the list twice`}
      className="flex flex-col gap-2 rounded-2xl border border-line bg-sun-wash px-4 py-3">
      <p className="m-0 text-[15px] leading-[22px] text-sun-ink">
        <span className="font-semibold">On the list twice?</span> Same name, grade and division as{' '}
        {others.length === 1 ? others[0] : `${others.length} other papers`}. Keep one paper.
      </p>
      <span className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-secondary btn-small" disabled={busy}
          onClick={() => send({ left_out: true })}>
          Leave this paper out
        </button>
        <button type="button" className="btn btn-quiet btn-small" disabled={busy}
          onClick={() => send({ not_duplicate: true })}>
          They are different students
        </button>
      </span>
      {problem && <p role="alert" className="m-0 text-[14px] leading-5 text-danger">{problem}</p>}
    </div>
  );
}
