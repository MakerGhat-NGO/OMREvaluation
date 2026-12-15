// IGNITE: part of an answer key's own editor, for teachers and admins, right under the marks. It says what the
// dashboard needs from this key: the hands-on highest mark and pass mark (always shown, empty means
// no hands-on mark), whether the sheets have a roll number, and which skill each question tests, with
// a check that every question has one. The key's Save stores all of it together; nothing here saves
// by itself.
import classNames from 'classnames';
import { RefObject, useEffect, useId, useState } from 'react';
import { plural } from '../../lib/format';
import { shortList } from '../keys/answerKey';
import { IconPlus, IconTrash } from '../Icons';
import { Notice } from '../ui';
import { KeyDashboard, skillCheck, SkillRow } from './keyDashboard';

const checkboxLabel = 'flex min-h-[44px] items-center gap-3 text-base font-semibold text-ink';
const subTitle = 'm-0 font-sans text-[17px] font-semibold leading-7 text-ink';

export default function KeyDashboardFields({ value, count, disabled, skillsProblem, handsOnProblem, onChange, sectionRef }: {
  value: KeyDashboard;
  /** How many questions the key has now (the Questions box above). */
  count: number;
  disabled?: boolean;
  /** What Save found wrong with the skills, or with the hands-on marks, as it is now. */
  skillsProblem?: string;
  handsOnProblem?: string;
  onChange: (patch: Partial<KeyDashboard>) => void;
  sectionRef?: RefObject<HTMLElement>;
}) {
  const uid = useId();
  const id = (part: string) => `${uid}-${part}`;
  // The skills are shown when asked for, and at once when Save found something wrong with them.
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (skillsProblem) setAsked(true);
  }, [skillsProblem]);

  const check = skillCheck(value.rows, count);
  const setRow = (i: number, patch: Partial<SkillRow>) =>
    onChange({ rows: value.rows.map((r, at) => (at === i ? { ...r, ...patch } : r)) });
  const named = value.rows.filter(r => r.name.trim() && r.questions.trim());

  return (
    <section ref={sectionRef} aria-labelledby={id('title')} className="flex scroll-mt-4 flex-col gap-5 border-t border-line pt-5">
      <div className="flex flex-col gap-1">
        <h3 id={id('title')} className="m-0 font-sans text-[17px] font-semibold leading-7 text-ink">
          Grade, hands-on marks, roll number and skills
        </h3>
        <p className="hint">
          These feed the IGNITE dashboard. It is saved with the key.
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <label className="field min-w-0 sm:max-w-[310px]">
          <span>Grade <span className="field-note">(the class these sheets are from)</span></span>
          <input className="input" type="text" maxLength={50} autoComplete="off" value={value.grade} disabled={disabled}
            placeholder="e.g. 7" onChange={e => onChange({ grade: e.target.value })} />
        </label>
        <p className="hint">
          Each session with this key starts with this grade. If the sheets are of several grades, type the grade most
          students are in. The teacher changes the others on each sheet while checking.
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <div className="grid grid-cols-1 gap-3 sm:max-w-[640px] sm:grid-cols-2">
          <label className="field min-w-0">
            <span>Hands-on highest mark <span className="field-note">(the most one student can get)</span></span>
            <input className="input" type="text" inputMode="decimal" maxLength={6} autoComplete="off" value={value.handsOnMax}
              disabled={disabled} placeholder="e.g. 5" aria-invalid={handsOnProblem ? true : undefined}
              onChange={e => onChange({ handsOnMax: e.target.value })} />
          </label>
          <label className="field min-w-0">
            <span>Hands-on pass mark <span className="field-note">(the least to write the test)</span></span>
            <input className="input" type="text" inputMode="decimal" maxLength={6} autoComplete="off" value={value.handsOnPass}
              disabled={disabled} placeholder="e.g. 3" aria-invalid={handsOnProblem ? true : undefined}
              onChange={e => onChange({ handsOnPass: e.target.value })} />
          </label>
        </div>
        {handsOnProblem && <Notice tone="error">{handsOnProblem}</Notice>}
        <p className="hint">
          Leave both empty if the students get no hands-on mark. With a highest mark, the teacher types each student's
          activity score in Results, out of this mark.
        </p>
      </div>

      <div className="flex flex-col gap-1">
        <label className={checkboxLabel}>
          <input type="checkbox" className="h-6 w-6 shrink-0 accent-brand" checked={value.rollOptional} disabled={disabled}
            onChange={e => onChange({ rollOptional: e.target.checked })} />
          These sheets have no roll number
        </label>
        <p className="hint">
          Ticked: a blank roll number does not flag a sheet. Not ticked: the teacher types the roll number on every sheet
          that has none before Submit.
        </p>
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h4 className={subTitle}>Skills</h4>
          {check && (
            <span className={classNames('pill shrink-0', check.covered === count ? 'tone-fine' : 'tone-check')} aria-live="polite">
              {check.covered} of {plural(count, 'question')} {check.covered === 1 ? 'has' : 'have'} a skill
            </span>
          )}
          <button type="button" className="btn btn-secondary btn-small sm:ml-auto" disabled={disabled} aria-expanded={asked}
            onClick={() => setAsked(open => !open)}>
            {asked ? 'Hide the skills' : named.length > 0 ? 'Change the skills' : 'Set the skills'}
          </button>
        </div>

        {check && check.covered < count && (
          <p className="hint">
            {check.covered === 0
              ? 'No question has a skill yet, so the dashboard cannot show skill scores for this test.'
              : `Without a skill: ${shortList(check.without, 12)}. The dashboard cannot count these in a skill score.`}
          </p>
        )}
        {!asked && named.length > 0 && (
          <p className="hint [overflow-wrap:anywhere]">{named.map(r => `${r.name.trim()} (${r.questions.trim()})`).join(' · ')}</p>
        )}

        {asked && (
          <>
            <p className="hint">
              A skill is a group of questions that test the same thing, like “Logical thinking”. Each question belongs to
              one skill. Write the question numbers with commas, like 3, 8-10, 12.
            </p>
            {/* data-private: the button that takes a skill off has no words but the skill's name, which someone typed. */}
            <ul className="m-0 flex list-none flex-col gap-3 p-0" data-private>
              {value.rows.map((row, i) => (
                <li key={i} className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto] sm:items-end">
                  <label className="field min-w-0">
                    <span className={i > 0 ? 'sm:sr-only' : undefined}>Skill</span>
                    <input className="input" type="text" maxLength={80} autoComplete="off" value={row.name} disabled={disabled}
                      placeholder="e.g. Logical thinking" onChange={e => setRow(i, { name: e.target.value })} />
                  </label>
                  <label className="field min-w-0">
                    <span className={i > 0 ? 'sm:sr-only' : undefined}>Questions</span>
                    <input className="input" type="text" inputMode="text" autoComplete="off" value={row.questions}
                      disabled={disabled} placeholder="e.g. 3, 8-10, 12" onChange={e => setRow(i, { questions: e.target.value })} />
                  </label>
                  <button type="button" aria-label={`Remove ${row.name || 'this skill'}`} disabled={disabled}
                    className="btn btn-quiet h-[52px] w-[52px] shrink-0 justify-self-start px-0 text-danger"
                    onClick={() => onChange({
                      rows: value.rows.length > 1 ? value.rows.filter((_, at) => at !== i) : [{ name: '', questions: '' }],
                    })}>
                    <IconTrash />
                  </button>
                </li>
              ))}
            </ul>
            <button type="button" className="btn btn-secondary btn-small self-start" disabled={disabled}
              onClick={() => onChange({ rows: value.rows.concat({ name: '', questions: '' }) })}>
              <IconPlus size={20} />
              Add a skill
            </button>
          </>
        )}
        {skillsProblem && <Notice tone="error">{skillsProblem}</Notice>}
      </div>
    </section>
  );
}
