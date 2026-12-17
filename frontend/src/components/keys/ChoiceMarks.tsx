// The questions with marks for each choice instead of one right answer: "how sure are you?", where A is
// worth 4, B 3, C 2 and D 1 (the call on 17 December). Each starts at those marks and can be changed.
// A blank or two bubbles on such a question earn 0.
import { useId, useState } from 'react';
import { IconWarning } from '../Icons';
import { KeyDraft, choiceQuestions, qLabel, startingMarks } from './answerKey';

export default function ChoiceMarks({ draft, disabled, error, onChange }: {
  draft: Pick<KeyDraft, 'count' | 'options' | 'choice'>;
  disabled?: boolean;
  /** What is wrong with the marks, from Save; '' or undefined when nothing. */
  error?: string;
  onChange: (choice: KeyDraft['choice']) => void;
}) {
  const uid = useId();
  const [typed, setTyped] = useState('');
  const [problem, setProblem] = useState('');
  const questions = choiceQuestions(draft);
  const letters = draft.options.split('');

  function add() {
    const n = Number(typed.trim());
    if (!Number.isInteger(n) || n < 1 || n > draft.count) {
      setProblem(`Type a question number from 1 to ${draft.count}.`);
      return;
    }
    if (draft.choice[qLabel(n)]) {
      setProblem(`Question ${n} already has marks for each choice.`);
      return;
    }
    onChange({ ...draft.choice, [qLabel(n)]: startingMarks(draft.options) });
    setTyped('');
    setProblem('');
  }

  function setMarks(q: string, letter: string, text: string) {
    onChange({ ...draft.choice, [q]: { ...draft.choice[q], [letter]: text } });
  }

  function remove(q: string) {
    const next = { ...draft.choice };
    delete next[q];
    onChange(next);
  }

  return (
    <section aria-labelledby={`${uid}-title`} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 id={`${uid}-title`} className="m-0 font-sans text-[17px] font-semibold leading-7 text-ink">
          Questions with marks for each choice
        </h3>
        <p className="hint">
          For a question with no single right answer, such as “How sure are you?”. Each choice gets its own marks:
          they start at {letters.slice(0, 4).map(l => `${l} ${startingMarks(draft.options)[l]}`).join(', ')}
          {letters.length > 4 ? ', then 0' : ''}, and you can change them. A blank or two bubbles get 0.
          Sessions not yet approved are marked again when you save.
        </p>
      </div>

      {questions.map(n => {
        const q = qLabel(n);
        return (
          <div key={q} role="group" aria-label={`Marks for each choice of question ${n}`}
            className="flex flex-wrap items-end gap-x-3 gap-y-2 rounded-xl border border-line bg-ivory px-3 py-2.5">
            <span className="min-w-[96px] self-center font-semibold text-ink">Question {n}</span>
            {letters.map(letter => (
              <label key={letter} className="flex flex-col items-center gap-0.5 text-[14px] font-semibold text-muted">
                {letter}
                <input type="text" inputMode="decimal" maxLength={6} autoComplete="off" disabled={disabled}
                  value={draft.choice[q][letter] ?? ''} placeholder="0"
                  aria-label={`Marks for ${letter} in question ${n}`}
                  onChange={e => setMarks(q, letter, e.target.value)}
                  className="input h-10 w-16 px-2 text-center text-[15px]" />
              </label>
            ))}
            <button type="button" disabled={disabled} onClick={() => remove(q)}
              className="btn btn-quiet btn-small ml-auto self-center">
              Remove
            </button>
          </div>
        );
      })}

      <div className="flex flex-wrap items-end gap-3">
        <label className="field w-40">
          <span>Question number</span>
          <input type="text" inputMode="numeric" maxLength={3} autoComplete="off" value={typed} disabled={disabled}
            placeholder={`1 to ${draft.count}`} aria-describedby={problem ? `${uid}-problem` : undefined}
            onChange={e => { setTyped(e.target.value); setProblem(''); }}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault();
                add();
              }
            }}
            className="input" />
        </label>
        <button type="button" onClick={add} disabled={disabled} className="btn btn-secondary btn-small">
          Add marks for each choice
        </button>
      </div>
      {(problem || error) && (
        <p id={`${uid}-problem`} className="m-0 flex items-start gap-1.5 text-danger">
          <IconWarning size={20} className="mt-0.5 shrink-0" />
          {problem || error}
        </p>
      )}
    </section>
  );
}
