// One box to pick a name from a list or type a new one: no separate "New" button. Typing narrows the list;
// a name spelt nearly like one of the list is offered as "Did you mean"; a name not in the list shows a
// highlighted last row, "Add … as a new …". A name of the list typed another way (capitals, spaces, dots)
// is the list's. Arrow keys move through the list, Enter takes a row, Escape puts the chosen name back.
import classNames from 'classnames';
import { KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { IconCheck, IconChevronDown, IconPlus } from './Icons';
import { looseKey, nearNames, NewNameNote } from './SuggestBox';

export type PickOption = {
  value: string;
  /** The name as it is compared with what is typed. */
  name: string;
  /** What the list shows; the name when not given. */
  label?: string;
  /** Shown, but not taken (a submitted school). */
  disabled?: boolean;
};

const tidy = (name: string) => name.replace(/\s+/g, ' ').trim();

export default function PickBox({ id: givenId, value, newName = '', options, noun, keyOf = looseKey, placeholder, disabled,
  newOnLeave = false, newNote, onPick, onNew }: {
  /** The id of the box, for the page's own <label>. */
  id?: string;
  /** The value of the option chosen; '' for none. */
  value: string;
  /** A new name chosen, not yet in the list. */
  newName?: string;
  options: PickOption[];
  /** What a new name is: "Add … as a new school". */
  noun: string;
  keyOf?: (name: string) => string;
  placeholder?: string;
  disabled?: boolean;
  /** Leaving the box with a new name typed takes it as new (a school is only made when checking starts). */
  newOnLeave?: boolean;
  /** A highlighted line under the box, when set. */
  newNote?: string;
  onPick: (value: string) => void;
  onNew: (name: string) => void;
}) {
  const ownId = useId();
  const id = givenId || ownId;
  const listId = `${id}-list`;
  const list = useRef<HTMLUListElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const chosen = options.find(o => o.value === value) || null;
  const chosenName = chosen ? chosen.name : newName;
  const [text, setText] = useState(chosenName);
  const [open, setOpen] = useState(false);
  const [typing, setTyping] = useState(false);
  const [active, setActive] = useState(-1);

  // The chosen name shows in the box whenever the choice changes from outside (or the list loads), but not
  // over a name being typed. Done while drawing, so it never lands after a key pressed just then.
  const [shownFor, setShownFor] = useState(chosenName);
  if (shownFor !== chosenName) {
    setShownFor(chosenName);
    if (!typing) setText(chosenName);
  }

  const typed = tidy(text);
  const typedKey = keyOf(typed);
  // A submitted one of the same name takes no more sheets: the name can be added as new beside it.
  const twin = typedKey ? options.find(o => !o.disabled && keyOf(o.name) === typedKey) : undefined;

  const rows = useMemo(() => {
    if (!typing || !typed) return { list: options, near: false };
    const t = typed.toLowerCase();
    const words = (o: PickOption) => `${o.name} ${o.label || ''}`.toLowerCase();
    const starts = options.filter(o => o.name.toLowerCase().startsWith(t));
    const holds = options.filter(o => !o.name.toLowerCase().startsWith(t) && words(o).includes(t));
    const found = starts.concat(holds);
    if (found.length > 0) return { list: found, near: false };
    const close = nearNames(options.map(o => o.name), typed, keyOf);
    return { list: options.filter(o => close.includes(o.name)), near: true };
  }, [typing, typed, options, keyOf]);
  // The last row adds what is typed, when it is not a name of the list.
  const canAdd = typing && typed !== '' && !twin;
  const rowCount = rows.list.length + (canAdd ? 1 : 0);
  const showing = open && !disabled && rowCount > 0;

  const close = () => {
    setOpen(false);
    setTyping(false);
    setActive(-1);
  };
  const openList = () => {
    setOpen(true);
    setActive(options.findIndex(o => o.value === value));
  };
  const take = (o: PickOption) => {
    if (o.disabled) return;
    setText(o.name);
    onPick(o.value);
    close();
  };
  const add = () => {
    if (!typed) return;
    setText(typed);
    onNew(typed);
    close();
  };
  /** What Enter or leaving the box does with the text typed. */
  const settle = (leaving: boolean) => {
    if (!typing) {
      close();
      return;
    }
    if (twin) take(twin);
    else if (typed && (!leaving || newOnLeave)) add();
    else {
      setText(chosenName);
      close();
    }
  };

  useEffect(() => {
    if (!showing) return;
    const el = active >= 0 ? document.getElementById(`${id}-o${active}`) : list.current;
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [showing, active, id]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!showing) {
        openList();
        return;
      }
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive(a => Math.min(Math.max(a + step, 0), rowCount - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (showing && active >= 0 && active < rows.list.length) take(rows.list[active]);
      else if (showing && active === rows.list.length && canAdd) add();
      else settle(false);
    } else if (e.key === 'Escape') {
      if (open || typing) {
        e.preventDefault();
        e.stopPropagation();
        setText(chosenName);
        close();
      }
    }
  };

  return (
    <div className="min-w-0">
      <div className="relative">
        <input ref={input} id={id} className="input pr-14" type="text" value={text} maxLength={200} autoComplete="off"
          placeholder={placeholder} disabled={disabled}
          role="combobox" aria-expanded={showing} aria-controls={listId} aria-autocomplete="list"
          aria-activedescendant={showing && active >= 0 ? `${id}-o${active}` : undefined}
          onChange={e => {
            setText(e.target.value);
            setTyping(true);
            setOpen(true);
            setActive(-1);
          }}
          onClick={() => {
            if (!open) openList();
          }}
          onBlur={() => settle(true)}
          onKeyDown={onKeyDown} />
        <button type="button" tabIndex={-1} disabled={disabled} aria-label={`${showing ? 'Hide' : 'Show'} the list of ${noun}s`}
          onMouseDown={e => e.preventDefault()}
          onClick={() => {
            if (showing) close();
            else {
              openList();
              input.current?.focus();
            }
          }}
          className="absolute right-2 top-1/2 inline-flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full text-brand hover:bg-coral-wash disabled:text-muted disabled:hover:bg-transparent">
          <IconChevronDown size={22} className={classNames('transition-transform', showing && 'rotate-180')} />
        </button>
        {showing && (
          <ul ref={list} id={listId} role="listbox" aria-label={`The ${noun}s`}
            className="absolute left-0 right-0 top-[calc(100%+6px)] z-30 m-0 max-h-[300px] list-none overflow-y-auto overscroll-contain rounded-[14px] border-2 border-line bg-white p-1.5 font-normal shadow-[0_12px_28px_-8px_rgba(63,43,18,0.28)]">
            {rows.near && rows.list.length > 0 && (
              <li role="presentation" className="px-3 pb-1 pt-2 text-[14px] font-semibold leading-5 text-muted">Did you mean</li>
            )}
            {rows.list.map((o, i) => {
              const isChosen = o.value === value;
              return (
                <li key={o.value} id={`${id}-o${i}`} role="option" aria-selected={isChosen} aria-disabled={o.disabled || undefined}
                  onMouseDown={e => e.preventDefault()} onClick={() => take(o)} onMouseEnter={() => setActive(i)}
                  className={classNames(
                    'flex min-h-[44px] items-center justify-between gap-3 rounded-[10px] px-3 py-1.5 text-[17px] leading-6',
                    o.disabled ? 'cursor-not-allowed text-muted' : 'cursor-pointer',
                    !o.disabled && (i === active ? 'bg-coral-wash text-heading' : 'text-ink'),
                    isChosen && 'font-semibold text-heading',
                  )}>
                  <span className="min-w-0 break-words">{o.label || o.name}</span>
                  {isChosen && <IconCheck size={18} className="shrink-0 text-brand" />}
                </li>
              );
            })}
            {canAdd && (
              <li id={`${id}-o${rows.list.length}`} role="option" aria-selected={false}
                onMouseDown={e => e.preventDefault()} onClick={add} onMouseEnter={() => setActive(rows.list.length)}
                className={classNames(
                  'mt-1 flex min-h-[44px] cursor-pointer items-center gap-2 rounded-[10px] border-2 border-dashed border-coral px-3 py-1.5 text-[17px] font-semibold leading-6 text-brand',
                  active === rows.list.length ? 'bg-coral-wash' : 'bg-white',
                )}>
                <IconPlus size={18} className="shrink-0" />
                <span className="min-w-0 break-words">Add “{typed}” as a new {noun}</span>
              </li>
            )}
          </ul>
        )}
      </div>
      {newNote && <NewNameNote>{newNote}</NewNameNote>}
    </div>
  );
}
