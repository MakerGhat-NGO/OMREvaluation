// IGNITE: on a batch's results, what is left to do before the batch goes to the admin, as steps in
// the order a teacher does them: settle the flagged sheets, type the activity scores, say where the
// test was taken, submit. A batch is submitted only when every sheet is settled: read fine, marked
// as checked, typed in by hand or left out. When the answer key takes an activity score, every paper
// needs one (the team's answers 1 and 10). Every session needs the students who came and the girls among
// them, a roll number on each paper when the key uses them, and no student on the list twice (the call on
// 1 December). Once it is submitted the card shows where the test was taken, who submitted it and whether
// the admin approved it; the admin approves it or sends it back with a note, which the teacher then sees.
import classNames from 'classnames';
import { ReactNode, useEffect, useState } from 'react';
import { api, ApiError, Batch, Me, Places, Sheet, Test } from '../../lib/api';
import { capitalise, fmtScore, friendlyDate, whoDid } from '../../lib/format';
import {
  BatchDetails, batchSteps, belowPassText, dayText, detailsOf, fillText, flaggedText, keptSheets, lackText, noActivityText,
  schoolsText, twinsText,
} from '../../lib/ignite';
import { IconCheck, IconPencil } from '../Icons';
import { Notice } from '../ui';
import DetailFields from './DetailFields';

function problemText(e: unknown): string {
  if (!(e instanceof ApiError)) return 'Check your internet connection and try again.';
  if (e.status === 401) return 'You have been signed out. Reload the page to sign in again.';
  if (e.status >= 500) return 'The server had a problem. Try again in a minute.';
  const said = capitalise(e.message || 'that did not work');
  return /[.!?]$/.test(said) ? said : `${said}.`;
}

/** done: a tick. todo: still to do. last: the step that ends the list (Submit). */
type StepState = 'done' | 'todo' | 'last';
const MARK: Record<StepState, string> = {
  done: 'bg-leaf-wash text-leaf-ink', todo: 'bg-sun-wash text-sun-ink', last: 'bg-ivory text-muted',
};

/** One step: its number (a tick once it is done), what to do, how far it is, and what belongs to it. */
function Step({ n, state, title, pill, action, children }: {
  n: number;
  state: StepState;
  title: string;
  /** How far the step is: "3 left", "2 of 5". */
  pill?: string;
  /** A button on the right of the title. */
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="flex gap-3 border-t border-line py-3 first:border-t-0 first:pt-0 last:pb-0">
      <span aria-hidden="true"
        className={classNames('flex h-8 w-8 shrink-0 items-center justify-center rounded-full font-display text-[15px] font-bold', MARK[state])}>
        {state === 'done' ? <IconCheck size={18} /> : n}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex min-h-[32px] flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <h3 className="m-0 text-base font-semibold leading-6 text-heading">
            <span className="sr-only">{state === 'done' ? 'Done: ' : `Step ${n}: `}</span>
            {title}
          </h3>
          {pill && (
            <span className={classNames('pill whitespace-nowrap py-0.5 text-[14px]', state === 'done' ? 'tone-fine' : 'tone-check')}>
              {pill}
            </span>
          )}
          {action}
        </div>
        {children}
      </div>
    </li>
  );
}

export default function BatchIgniteCard({ batch, test, sheets, me, onBatch }: {
  batch: Batch;
  test: Test;
  sheets: Sheet[];
  me: Me;
  /** The batch as the server saved it. */
  onBatch: (batch: Batch) => void;
}) {
  const admin = me.user.role === 'admin';
  const submitted = !!batch.submitted_at;
  const locked = submitted && !admin;
  const [form, setForm] = useState<BatchDetails | null>(null);
  const [reached, setReached] = useState('');
  const [girls, setGirls] = useState('');
  // The admin's note when sending the batch back; null while the note box is closed.
  const [note, setNote] = useState<string | null>(null);
  const [places, setPlaces] = useState<Places | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const editing = form !== null;

  // The names typed on earlier batches, to suggest while this one's details are typed.
  useEffect(() => {
    if (!editing || places) return undefined;
    let cancelled = false;
    api.get<Places>('/api/places')
      .then(found => {
        if (!cancelled) setPlaces(found);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [editing, places]);

  const run = async (what: string, request: () => Promise<Batch>): Promise<boolean> => {
    setBusy(what);
    setError('');
    try {
      onBatch(await request());
      return true;
    } catch (e) {
      setError(problemText(e));
      return false;
    } finally {
      setBusy('');
    }
  };

  const openForm = () => {
    setError('');
    // A session is one school. A test session made before that with several schools starts with the box
    // empty, so its one school is picked (the note under it names the schools it had).
    const details = detailsOf(batch);
    setForm(details.schools.length > 1 ? { ...details, schools: [] } : details);
    setReached(batch.students_reached == null ? '' : String(batch.students_reached));
    setGirls(batch.girls_reached == null ? '' : String(batch.girls_reached));
  };
  // The girls among the papers when every paper has a gender: then they are counted, not typed.
  const girlsCounted = batchSteps(batch, sheets).girlsCounted;
  const saveForm = async () => {
    if (!form) return;
    const body: Record<string, unknown> = { ...form };
    const typed = reached.trim();
    if (typed !== '' && !/^\d+$/.test(typed)) {
      setError('The number of students must be a whole number.');
      return;
    }
    body.students_reached = typed === '' ? null : Number(typed);
    // The girls who completed the assessment: typed only while a paper has no gender; else counted.
    if (girlsCounted == null) {
      const typedGirls = girls.trim();
      if (typedGirls !== '' && !/^\d+$/.test(typedGirls)) {
        setError('The number of girls must be a whole number.');
        return;
      }
      body.girls_reached = typedGirls === '' ? null : Number(typedGirls);
    }
    if (await run('save', () => api.patch<Batch>(`/api/batches/${batch.id}`, body))) setForm(null);
  };

  const kept = keptSheets(sheets);
  const place = [batch.district, batch.block, schoolsText(detailsOf(batch).schools), batch.grade && `Grade ${batch.grade}`,
    batch.division && `Division ${batch.division}`,     dayText(batch.assessed_on)]
    .filter(Boolean).join(' · ');
  // The total students at the session and the girls who completed the assessment: asked of every session
  // (the call on 1 December). The girls are counted from the papers when every paper has a gender.
  const reachedLine = `Total students at the session: ${batch.students_reached == null ? 'not typed yet' : batch.students_reached}`;
  const girlsLine = girlsCounted != null
    ? `Girls who completed the assessment: ${girlsCounted} (counted from the gender on each sheet)`
    : `Girls who completed the assessment: ${batch.girls_reached == null ? 'not typed yet' : batch.girls_reached}`;
  // The hands-on scores: asked for only when the answer key takes one.
  const handsOnMax = kept.length > 0 ? test.hands_on_max ?? null : null;
  const handsOnPass = handsOnMax != null ? test.hands_on_pass ?? null : null;
  const handsOnTyped = batch.hands_on_count ?? kept.filter(s => s.hands_on_score != null).length;

  const editButton = (label: string, quiet: boolean) => (
    <button type="button" className={classNames('btn btn-small -my-1.5 shrink-0', quiet ? 'btn-quiet' : 'btn-secondary')}
      onClick={openForm}>
      <IconPencil size={20} />
      {label}
    </button>
  );
  const savedSchools = batch.schools ?? (batch.school ? [batch.school] : []);
  const placeForm = form && (
    <>
      <DetailFields value={form} onChange={patch => setForm(f => (f ? { ...f, ...patch } : f))} places={places}
        stateId={batch.state_id || ''} disabled={busy !== ''} oneColumn oneSchool />
      {savedSchools.length > 1 && (
        <Notice tone="warn" title={`This session has ${savedSchools.length} schools`}>
          It was made before one session became one school: {schoolsText(savedSchools)}. Type or pick the one school
          of this session above. Every student then takes that school.
        </Notice>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="field min-w-0">
          <span>
            Total students at the session{' '}
            <span className="field-note">
              (everyone who came, also those who did not pass the hands-on: at least the {kept.length} papers)
            </span>
          </span>
          <input className="input" type="text" inputMode="numeric" maxLength={6} autoComplete="off" value={reached}
            placeholder="e.g. 60" disabled={busy !== ''} onChange={e => setReached(e.target.value)} />
        </label>
        {girlsCounted != null ? (
          <div className="field min-w-0">
            <span>Girls who completed the assessment</span>
            <p className="m-0 text-[17px] font-semibold text-heading">{girlsCounted}</p>
            <p className="hint">Counted from the gender on each sheet.</p>
          </div>
        ) : (
          <label className="field min-w-0">
            <span>
              Girls who completed the assessment{' '}
              <span className="field-note">(not more than the {kept.length} papers)</span>
            </span>
            <input className="input" type="text" inputMode="numeric" maxLength={6} autoComplete="off" value={girls}
              placeholder="e.g. 12" disabled={busy !== ''} onChange={e => setGirls(e.target.value)} />
            <span className="hint">Or mark the gender on each sheet, and it is counted for you.</span>
          </label>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-primary btn-small" disabled={busy !== ''} onClick={saveForm}>
          {busy === 'save' ? 'Saving…' : 'Save'}
        </button>
        <button type="button" className="btn btn-quiet btn-small" disabled={busy !== ''}
          onClick={() => {
            setError('');
            setForm(null);
          }}>
          Cancel
        </button>
      </div>
    </>
  );

  if (submitted) {
    return (
      <section aria-labelledby="ignite-title" className="card flex flex-col gap-3.5">
        <div className="flex items-start justify-between gap-3">
          <h2 id="ignite-title" className="section-title">Where the test was taken</h2>
          {!editing && !locked && editButton('Edit', true)}
        </div>
        {placeForm || (
          <div className="flex flex-col gap-1 text-base leading-6">
            <p className="m-0 break-words font-semibold text-heading">{place || 'Not typed.'}</p>
            {reachedLine && <p className="hint">{reachedLine}</p>}
            {girlsLine && <p className="hint">{girlsLine}</p>}
            {handsOnMax != null && (
              <p className="hint">
                Activity scores typed for {handsOnTyped} of {kept.length} sheets (out of {fmtScore(handsOnMax)} each).
              </p>
            )}
          </div>
        )}
        {!editing && (
          <Notice tone={batch.approved_at ? 'success' : 'info'}
            title={batch.approved_at
              ? `Approved by ${whoDid(batch.approved_by || '', me.user)}, ${friendlyDate(batch.approved_at)}`
              : `Submitted by ${whoDid(batch.submitted_by || '', me.user)}, ${friendlyDate(batch.submitted_at)}. Waiting for the admin's approval.`}>
            <p className="m-0">
              {admin
                ? (batch.approved_at ? 'Approved is final. You can still correct a sheet here, or take the approval back.'
                  : 'Check it, then approve it, or send it back to the teacher with a note.')
                : (batch.approved_at ? 'The admin approved it. This is final.'
                  : 'The admin checks it and approves it, or sends it back to you with a note.')}
            </p>
            {admin && note === null && (
              <span className="mt-3 flex flex-wrap gap-2">
                {batch.approved_at ? (
                  <button type="button" className="btn btn-secondary btn-small" disabled={busy !== ''}
                    onClick={() => run('approve', () => api.post<Batch>(`/api/batches/${batch.id}/approve`, { undo: true }))}>
                    {busy === 'approve' ? 'Saving…' : 'Take the approval back'}
                  </button>
                ) : (
                  <button type="button" className="btn btn-primary btn-small" disabled={busy !== ''}
                    onClick={() => run('approve', () => api.post<Batch>(`/api/batches/${batch.id}/approve`))}>
                    <IconCheck size={18} />
                    {busy === 'approve' ? 'Approving…' : 'Approve'}
                  </button>
                )}
                <button type="button" className="btn btn-secondary btn-small" disabled={busy !== ''} onClick={() => setNote('')}>
                  Send it back
                </button>
              </span>
            )}
            {admin && note !== null && (
              <div className="mt-3 flex flex-col gap-2">
                <label className="field min-w-0">
                  <span>What should the teacher fix? <span className="field-note">(they see this note)</span></span>
                  <textarea className="input min-h-[88px] py-2.5" maxLength={1000} value={note} disabled={busy !== ''}
                    onChange={e => setNote(e.target.value)} />
                </label>
                <span className="flex flex-wrap gap-2">
                  <button type="button" className="btn btn-primary btn-small" disabled={busy !== ''}
                    onClick={async () => {
                      if (await run('reopen', () => api.post<Batch>(`/api/batches/${batch.id}/reopen`, { note }))) setNote(null);
                    }}>
                    {busy === 'reopen' ? 'Sending…' : 'Send it back'}
                  </button>
                  <button type="button" className="btn btn-quiet btn-small" disabled={busy !== ''} onClick={() => setNote(null)}>
                    Cancel
                  </button>
                </span>
              </div>
            )}
          </Notice>
        )}
        {error && <Notice tone="error" onClose={() => setError('')}>{error}</Notice>}
      </section>
    );
  }

  const steps = batchSteps(batch, sheets, handsOnMax, handsOnPass, !test.roll_optional);
  const flagged = steps.check + steps.unread;
  // The steps are numbered as they show: the details step is there only while a paper lacks a school,
  // a grade or a roll number, the twins step only while a student may be on the list twice, and the
  // activity step only when the key takes a score.
  const lack = lackText(steps);
  const detailsStep = lack ? 2 : 0;
  const twinsStep = steps.twins ? (detailsStep || 1) + 1 : 0;
  const handsOnStep = handsOnMax != null ? (twinsStep || detailsStep || 1) + 1 : 0;
  const placeStep = (handsOnStep || twinsStep || detailsStep || 1) + 1;
  const submitStep = placeStep + 1;
  // What the place step still asks for: the district and block, the students in the challenge and
  // the girls among them.
  const placeAsks = [...steps.missing.map(m => `the ${m}`),
    ...(steps.reached === 'missing' ? ['the total students at the session'] : []),
    ...(steps.girls === 'missing' ? ['the girls who completed the assessment'] : [])];
  const placeAsksText = placeAsks.length <= 1 ? placeAsks.join('')
    : `${placeAsks.slice(0, -1).join(', ')} and ${placeAsks[placeAsks.length - 1]}`;
  const placeTodo = placeAsks.length > 0 || steps.reached !== '' || steps.girls !== '';
  // Submit waits for the sheets, each student's school, grade and roll number, no student twice, every
  // activity score (only students who passed the challenge write the test, so each paper has one), the
  // place and the students who came, the same rules as the server's.
  const waitsFor = [flagged > 0 && 1, detailsStep > 0 && detailsStep, twinsStep > 0 && twinsStep,
    steps.noActivity > 0 && handsOnStep, placeTodo && placeStep].filter(Boolean) as number[];
  const blocked = steps.kept === 0 || waitsFor.length > 0;
  let submitHint = 'Everything is ready. After you submit, the admin checks it and approves it or sends it back.';
  if (steps.kept === 0) submitHint = 'There are no sheets in this batch yet.';
  else if (waitsFor.length) {
    const list = waitsFor.length > 1 ? `${waitsFor.slice(0, -1).join(', ')} and ${waitsFor[waitsFor.length - 1]}` : `${waitsFor[0]}`;
    submitHint = `Finish ${waitsFor.length > 1 ? 'steps' : 'step'} ${list} first.`;
  }

  return (
    <section aria-labelledby="ignite-title" className="card flex flex-col gap-3.5">
      <h2 id="ignite-title" className="section-title">What is left to do</h2>
      {batch.returned_at && (
        <Notice tone="warn" title={`Sent back by ${whoDid(batch.returned_by || '', me.user)}, ${friendlyDate(batch.returned_at)}`}>
          <p className="m-0 whitespace-pre-line break-words">{batch.returned_note || 'No note was added.'}</p>
          <p className="m-0 mt-1">Fix it, then submit again.</p>
        </Notice>
      )}
      <ol className="m-0 flex list-none flex-col p-0">
        <Step n={1} state={flagged ? 'todo' : 'done'} title="Check the flagged sheets" pill={flagged ? `${flagged} left` : undefined}>
          <p className="hint">
            {flagged
              ? `${capitalise(flaggedText(steps))}. Open ${flagged === 1 ? 'it' : 'each one'} in the list below.`
              : steps.kept === 0 ? 'There are no sheets in this batch yet.' : 'Every sheet is settled.'}
          </p>
        </Step>

        {detailsStep > 0 && (
          <Step n={detailsStep} state="todo" title="Fill in each student's details" pill={`${steps.lacking} left`}>
            <p className="hint">
              {capitalise(lack)}. In the list below, {fillText(steps)} under each student. Submit waits for every one.
            </p>
            {steps.noGrade > 0 && !batch.grade && (
              <p className="hint">
                The whole session has one grade? Type it once in step {placeStep}, under “Where the test was taken”.
              </p>
            )}
          </Step>
        )}

        {twinsStep > 0 && (
          <Step n={twinsStep} state="todo" title="Keep each student once" pill={`${steps.twins} papers`}>
            <p className="hint">
              {twinsText(steps.twins)}. In the list below, leave out the extra paper, or say they are different
              students. Submit waits for every one.
            </p>
          </Step>
        )}

        {handsOnMax != null && (
          <Step n={handsOnStep} state={steps.noActivity ? 'todo' : 'done'} title="Type the activity scores"
            pill={`${steps.kept - steps.noActivity} of ${steps.kept}`}>
            {steps.noActivity > 0 && (
              <p className="hint">
                {noActivityText(steps.noActivity)} yet. Type the mark each student got for the hands-on activity, out
                of {fmtScore(handsOnMax)}, in the box beside the student. Submit waits for every one.
              </p>
            )}
            {steps.belowPass > 0 && handsOnPass != null && (
              <Notice tone="warn" className="mt-1">
                {belowPassText(steps.belowPass)} ({fmtScore(handsOnPass)} of {fmtScore(handsOnMax)}). Only students who
                score {fmtScore(handsOnPass)} or more write the test. Check {steps.belowPass === 1 ? 'that mark' : 'those marks'}.
                If a student did not pass, leave the paper out.
              </Notice>
            )}
          </Step>
        )}

        <Step n={placeStep} state={placeTodo ? 'todo' : 'done'}
          title={placeAsks.length ? `Add ${placeAsksText}` : 'Where the test was taken'}
          action={!editing && editButton(placeAsks.length ? 'Add' : 'Edit', !placeTodo)}>
          {placeForm || (
            <>
              <p className="hint">
                {place && <span className="font-semibold text-heading">{place}</span>}
                {place && placeAsks.length > 0 && '. '}
                {placeAsks.length > 0 && 'Needed before you submit.'}
              </p>
              {reachedLine && <p className="hint">{reachedLine}</p>}
              {girlsLine && <p className="hint">{girlsLine}</p>}
              {steps.reached === 'fewer' && (
                <p className="hint text-sun-ink">
                  That is fewer than the {steps.kept} papers. Everyone who wrote the test came, so correct the number.
                </p>
              )}
              {steps.girls === 'more' && (
                <p className="hint text-sun-ink">
                  The girls ({batch.girls_reached}) are more than the {steps.kept} papers. Correct the number.
                </p>
              )}
            </>
          )}
        </Step>

        <Step n={submitStep} state="last" title="Submit to the admin">
          <button type="button" className="btn btn-primary w-full" disabled={blocked || busy !== ''}
            onClick={() => run('submit', () => api.post<Batch>(`/api/batches/${batch.id}/submit`))}>
            <IconCheck />
            {busy === 'submit' ? 'Submitting…' : batch.returned_at ? 'Submit again' : 'Submit this batch'}
          </button>
          <p className="hint">{submitHint}</p>
        </Step>
      </ol>

      {error && <Notice tone="error" onClose={() => setError('')}>{error}</Notice>}
    </section>
  );
}
