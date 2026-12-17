// IGNITE: the school details of a batch (district, block, schools, grade, day of the test), typed by
// the teacher. Each box suggests the names typed on earlier batches, so one school is spelt one way.
import { FocusEvent, useState } from 'react';
import { Places } from '../../lib/api';
import { addSchool, BatchDetails, blockCompleted, placeKey, schoolKey, suggestionsFor, todayInIndia } from '../../lib/ignite';
import DayPicker from '../DayPicker';
import { IconClose, IconPlus } from '../Icons';
import SuggestBox, { looseKey } from '../SuggestBox';
import { Notice } from '../ui';

/** The schools at this session: most tests are at a central place, with students from many schools
 *  (the team's answer 3). Each school is added once; a school spelt another way is the same school.
 *  A name typed and not yet added is added when the box is left, so it is never lost on Save. */
function SchoolsField({ value, options, disabled, className, onChange }: {
  value: string[];
  options: string[];
  disabled?: boolean;
  className?: string;
  onChange: (schools: string[]) => void;
}) {
  const [draft, setDraft] = useState('');
  const add = (name: string) => {
    const next = addSchool(value, name);
    if (next !== value) onChange(next);
    setDraft('');
  };
  const left = (e: FocusEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null) && draft.trim()) add(draft);
  };
  const notAdded = options.filter(o => !value.some(s => schoolKey(s) === schoolKey(o)));
  return (
    <div className={`flex min-w-0 flex-col gap-2.5 ${className || ''}`} onBlur={left}>
      <div className="flex items-end gap-2.5">
        <div className="min-w-0 flex-1">
          <SuggestBox label="Schools at this session" note="(add each school once)" value={draft} options={notAdded}
            placeholder="e.g. ZPPS Sunderpur" disabled={disabled} onChange={setDraft} onPick={add} onEnter={() => add(draft)} />
        </div>
        <button type="button" className="btn btn-secondary h-[52px] shrink-0" disabled={disabled || !draft.trim()}
          onClick={() => add(draft)}>
          <IconPlus size={18} /> Add
        </button>
      </div>
      {value.length > 0 ? (
        // data-private: the buttons that take a school off have no words but its name, which a click must not write down.
        <ul className="m-0 flex list-none flex-wrap gap-2 p-0" aria-label="Schools added" data-private>
          {value.map(name => (
            <li key={schoolKey(name)}
              className="inline-flex max-w-full items-center gap-1 rounded-full border border-line bg-white py-1 pl-3.5 pr-1 text-[15px] text-heading">
              <span className="min-w-0 break-words">{name}</span>
              <button type="button" disabled={disabled} aria-label={`Take off ${name}`}
                onClick={() => onChange(value.filter(s => s !== name))}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-coral-wash hover:text-brand disabled:hover:bg-transparent">
                <IconClose size={14} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint">No school added yet. Each school counts once for its block.</p>
      )}
    </div>
  );
}

export default function DetailFields({ value, onChange, places, stateId, disabled, oneColumn, showSchools = true,
  showCluster = false, part = 'all', needed = false, keyGrade, oneSchool = false }: {
  value: BatchDetails;
  onChange: (patch: Partial<BatchDetails>) => void;
  /** Names typed on earlier batches; null while they load or when they could not be loaded. */
  places: Places | null;
  stateId: string;
  disabled?: boolean;
  /** In a narrow card (beside the sheet on the results screen) the boxes go one under the other. */
  oneColumn?: boolean;
  /** False where the school is chosen above the form (the Check page, for a batch of one school): the list
   *  of schools is then left out, so the school is not asked for twice. */
  showSchools?: boolean;
  /** The cluster is not asked for since the call on 1 December (the admin's filters show a fellow's schools). */
  showCluster?: boolean;
  /** 'place': only the district and the block, as two boxes of the form around them (the Check page puts them
   *  between the state and the school); 'rest': the boxes after them. 'all': everything, in a grid of its own. */
  part?: 'all' | 'place' | 'rest';
  /** Marks the district and the block as needed (checking does not start without them). */
  needed?: boolean;
  /** The answer key's grade, where the key is chosen above (the Check page): the session takes it when the
   *  grade is left empty, and the box says so. undefined: not said. */
  keyGrade?: string;
  /** A session of one school (picked when the scans were added): one School box to correct its name, not
   *  the list to add schools to. Sessions made before the call on 1 December with many schools keep the list. */
  oneSchool?: boolean;
}) {
  const suggest = suggestionsFor(places, stateId, value);
  // The team said no more papers come for a block marked Completed: the teacher is told at once,
  // and the admin sees the batch flagged on the review screen.
  const completed = blockCompleted(places, value.district, value.block);
  // Across both columns of the wide form; in the narrow card there is one column only (a span of 2
  // there would make a second, squeezed column).
  const wide = oneColumn ? undefined : 'md:col-span-2';
  const note = needed ? '(needed)' : undefined;
  // A name not in the list is said to be new, once the list has loaded (on the Check page only). Blocks are
  // compared the way the dashboard spells them: Devla is Deola.
  const names = places?.block_names;
  const blockKey = (name: string) => looseKey(placeKey(name, names));
  const place = (
    <>
      <SuggestBox label="District" note={note} value={value.district} options={suggest.districts} placeholder="e.g. Nashik"
        newNote={needed && places ? 'New district: it is saved the way it is typed.' : undefined}
        disabled={disabled} onChange={district => onChange({ district })} />
      <SuggestBox label="Block" note={note} value={value.block} options={suggest.blocks} placeholder="e.g. Malegaon"
        newNote={needed && places ? 'New block: it is saved the way it is typed.' : undefined} keyOf={blockKey}
        disabled={disabled} onChange={block => onChange({ block })} />
    </>
  );
  if (part === 'place') return place;
  const rest = (
    <>
      <div className={`grid grid-cols-2 gap-4 ${wide || ''}`}>
        <SuggestBox label="Grade" value={value.grade} options={suggest.grades} maxLength={50}
          placeholder={keyGrade ? `${keyGrade}, from the answer key` : 'e.g. 7'}
          disabled={disabled} onChange={grade => onChange({ grade })} />
        {/* The division (section) of the class: optional (the call on 17 December). */}
        <SuggestBox label="Division" note="(optional)" value={value.division} options={suggest.divisions} maxLength={50}
          placeholder="e.g. A" disabled={disabled} onChange={division => onChange({ division })} />
        {/* A test cannot have been taken after today. The calendar opens leftwards: the box reaches the card's right edge. */}
        <div className="col-span-2">
          <DayPicker label="Date of the test" value={value.assessed_on} max={todayInIndia()} disabled={disabled} alignRight
            onChange={assessed_on => onChange({ assessed_on })} />
        </div>
      </div>
      {keyGrade !== undefined && (
        <p className={`hint ${wide || ''}`}>
          {keyGrade ? `Left empty, the session takes grade ${keyGrade} from the answer key. ` : ''}
          If the sheets are of several grades, pick the one most students are in, and change the others on each sheet
          while checking.
        </p>
      )}
      {/* The master sheet's "Cluster (if get)": most sessions have none, so it is optional. */}
      {showCluster && (
        <label className={`field min-w-0 ${wide || ''}`}>
          <span>Cluster <span className="field-note">(if there is one)</span></span>
          <input className="input" type="text" maxLength={200} autoComplete="off" value={value.cluster}
            disabled={disabled} onChange={e => onChange({ cluster: e.target.value })} />
        </label>
      )}
      {showSchools && oneSchool && (
        <div className={`min-w-0 ${wide || ''}`}>
          <SuggestBox label="School" value={value.schools[0] || ''} options={suggest.schools} maxLength={200}
            placeholder="e.g. ZPPS Sunderpur" disabled={disabled}
            onChange={school => onChange({ schools: school ? [school] : [] })} />
        </div>
      )}
      {showSchools && !oneSchool && (
        <SchoolsField value={value.schools} options={suggest.schools} disabled={disabled} className={wide}
          onChange={schools => onChange({ schools })} />
      )}
      {completed && (
        <Notice tone="warn" className={wide}
          title={`${value.block.trim()} is marked Completed`}>
          No more papers were expected for this block. Check the block name. If these papers are late ones, carry on.
        </Notice>
      )}
    </>
  );
  if (part === 'rest') return rest;
  return (
    <div className={oneColumn ? 'grid grid-cols-1 gap-3.5' : 'grid grid-cols-1 gap-4 md:grid-cols-2'}>
      {place}
      {rest}
    </div>
  );
}
