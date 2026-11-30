// IGNITE: "Get from Google Drive", inside the Scans card. The person pastes the link of a Drive folder (or
// of a file), presses one button, signs in to Google with the same email as this app if Google asks, and
// the PDFs and photos come into the list below like files chosen from the computer. All of it happens in
// this browser (see lib/drive.ts); nothing here is sent to our server except the scans themselves later,
// by the usual check.
import { useEffect, useId, useRef, useState } from 'react';
import {
  currentSession, disconnect, downloadScans, DriveAccess, DriveError, ensureSession, Found, findScans, Got, loadGoogle,
  MOST_FILES, parseDriveLinks,
} from '../../lib/drive';
import { plural } from '../../lib/format';
import { IconClose } from '../Icons';
import { Notice } from '../ui';

const MAX_NAMES = 5;

interface Progress { step: 'signin' | 'look' | 'get'; done: number; total: number; name: string }
interface Result { tone: 'success' | 'warn' | 'error' | 'info'; lines: string[] }

const names = (list: string[]) =>
  list.slice(0, MAX_NAMES).join(', ') + (list.length > MAX_NAMES ? ` and ${list.length - MAX_NAMES} more` : '');

/** The 2 of "Link 2: …"; a sentence that is not about one link goes last. */
const linkNumber = (line: string) => Number(/^Link (\d+)/.exec(line)?.[1] ?? Number.MAX_SAFE_INTEGER);

function progressText(p: Progress): string {
  if (p.step === 'signin') return 'Signing in to Google… A small window may open.';
  if (p.step === 'look') return 'Looking in Google Drive…';
  return `Getting the scans… ${p.done} of ${p.total}`;
}

/** The note under the button once a pull is over. */
function resultOf(found: Found, extra: string[], got?: Got): Result {
  const lines: string[] = [];
  if (got) {
    const n = got.files.length;
    lines.push(got.stopped ? `Stopped. Got ${plural(n, 'file')} from Google Drive.` : `Got ${plural(n, 'file')} from Google Drive.`);
  }
  if (found.already > 0) {
    lines.push(`${plural(found.already, 'file')} ${found.already === 1 ? 'was' : 'were'} in the list already.`);
  }
  if (found.others.length > 0) {
    lines.push(`Left out ${plural(found.others.length, 'file')} that ${found.others.length === 1 ? 'is' : 'are'} not PDF, JPG or PNG: ${names(found.others)}.`);
  }
  if (found.cut) {
    lines.push(`That is the most for one go (${MOST_FILES} files). Press the button again to get the rest.`);
  }
  if (got) got.failed.forEach(line => lines.push(line));
  if (got?.error) lines.push(got.error.message);
  extra.forEach(line => lines.push(line));
  const trouble = found.cut || extra.length > 0 || (got ? got.failed.length > 0 || !!got.error || got.stopped : false);
  return { tone: trouble ? 'warn' : 'success', lines };
}

export default function DrivePanel({ access, haveKeys, locked, onFiles, onClose }: {
  access: DriveAccess;
  /** The keys of the files already in the list: those scans are not taken again. */
  haveKeys: Set<string>;
  /** Checking has started: the list is not changed any more. */
  locked: boolean;
  onFiles: (files: File[]) => void;
  onClose: () => void;
}) {
  const uid = useId();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<Progress | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [email, setEmail] = useState(() => currentSession(access.email)?.email || '');
  const control = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const field = useRef<HTMLTextAreaElement>(null);

  // Google's script is fetched now, while the person pastes the link, so that the button can open the
  // sign-in window at the moment it is pressed.
  useEffect(() => {
    loadGoogle(access.scriptUrl).catch(e => {
      if (mounted.current) setResult({ tone: 'error', lines: [e instanceof DriveError ? e.message : 'The Google sign-in could not be loaded.'] });
    });
    field.current?.focus();
    mounted.current = true;
    return () => {
      mounted.current = false;
      control.current?.abort();
    };
  }, [access.scriptUrl]);

  // Once checking starts the list is closed to new files: stop getting more.
  useEffect(() => {
    if (locked) control.current?.abort();
  }, [locked]);

  const go = async () => {
    const { targets, problems } = parseDriveLinks(text);
    if (targets.length === 0) {
      setResult({ tone: 'warn', lines: problems.length > 0 ? problems : ['Paste the link of a folder, or of a file, from Google Drive first.'] });
      return;
    }
    const mine = new AbortController();
    control.current = mine;
    setResult(null);
    setBusy({ step: 'signin', done: 0, total: 0, name: '' });
    try {
      const session = await ensureSession(access);
      if (mounted.current) setEmail(session.email);
      setBusy({ step: 'look', done: 0, total: 0, name: '' });
      const found = await findScans(session, targets, { skip: haveKeys, signal: mine.signal });
      // In the order the links were pasted, so "Link 2" comes before "Link 3".
      const extra = problems.concat(found.problems).sort((a, b) => linkNumber(a) - linkNumber(b));
      if (found.scans.length === 0) {
        let lines = extra;
        if (found.already > 0) lines = [`Everything in ${targets.length === 1 ? 'this link' : 'these links'} is in the list already.`].concat(extra);
        else if (found.others.length > 0) lines = [`There are no PDF, JPG or PNG files in ${targets.length === 1 ? 'this link' : 'these links'}. It has: ${names(found.others)}.`].concat(extra);
        else if (extra.length === 0) lines = ['There is nothing in this link.'];
        if (mounted.current) setResult({ tone: found.already > 0 && extra.length === 0 ? 'info' : 'warn', lines });
        return;
      }
      setBusy({ step: 'get', done: 0, total: found.scans.length, name: '' });
      const got = await downloadScans(session, found.scans, {
        signal: mine.signal,
        onProgress: (done, total, name) => { if (mounted.current) setBusy({ step: 'get', done, total, name }); },
      });
      if (!mounted.current) return;
      if (got.files.length > 0) onFiles(got.files);
      // The links stay unless everything came: the note may say "press the button again", and that needs them.
      // The scans already in the list are left out the next time, so pressing again takes only what is missing.
      const complete = !got.stopped && !got.error && got.failed.length === 0 && !found.cut && extra.length === 0;
      if (complete) setText('');
      setResult(resultOf(found, extra, got));
    } catch (e) {
      if (!mounted.current) return;
      if (e instanceof DriveError && e.kind === 'stopped') setResult({ tone: 'warn', lines: ['Stopped. Nothing was added.'] });
      else setResult({ tone: 'error', lines: [e instanceof DriveError ? e.message : 'Something went wrong while getting the scans. Try again.'] });
    } finally {
      if (control.current === mine) control.current = null;
      if (mounted.current) setBusy(null);
    }
  };

  const signOut = () => {
    disconnect();
    setEmail('');
    setResult({ tone: 'info', lines: ['Signed out of Google Drive on this page.'] });
  };

  const disabled = busy !== null || locked;
  const percent = busy && busy.step === 'get' && busy.total > 0 ? Math.floor((100 * busy.done) / busy.total) : 0;

  return (
    <div role="group" aria-labelledby={`${uid}-title`} className="flex flex-col gap-3 rounded-2xl border-2 border-line p-4">
      <div className="flex items-start justify-between gap-3">
        <h3 id={`${uid}-title`} className="m-0 font-sans text-[17px] font-semibold leading-7 text-ink">Get from Google Drive</h3>
        <button type="button" className="btn btn-icon -mr-1 -mt-1 bg-white text-brand hover:bg-coral-wash" aria-label="Close Google Drive"
          disabled={busy !== null} onClick={onClose}>
          <IconClose size={18} />
        </button>
      </div>

      {access.standIn && (
        <p className="hint">
          <strong className="font-semibold text-ink">A stand-in for Google, for trying this on a computer.</strong>{' '}
          Only the made-up folders from {new URL(access.scriptUrl).origin} open here. Real Drive links do not.
        </p>
      )}

      <p className="hint">
        Paste the link of the folder, or of a file, from Google Drive: one link on each line. Use the folder’s “Share” or
        “Copy link”. You must be able to open it with <strong className="font-semibold text-ink">{access.email}</strong>,
        the email you sign in here with. Google may ask you to sign in with it.
      </p>

      <label className="field">
        <span>Google Drive links</span>
        <textarea ref={field} className="input h-auto min-h-[112px] py-3 leading-6" rows={3} value={text} disabled={disabled}
          placeholder="https://drive.google.com/drive/folders/…" spellCheck={false} autoComplete="off" autoCapitalize="off"
          onChange={e => setText(e.target.value)} />
      </label>

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn btn-primary" disabled={disabled || text.trim() === ''} onClick={go}>
          Get the scans
        </button>
        {busy && (
          <button type="button" className="btn btn-secondary" onClick={() => control.current?.abort()}>Stop</button>
        )}
      </div>

      {busy && (
        <div className="flex flex-col gap-2">
          <p className="hint" role="status">{progressText(busy)}</p>
          {busy.step === 'get' && (
            <>
              <div role="progressbar" aria-label="Scans got from Google Drive" aria-valuemin={0} aria-valuemax={Math.max(busy.total, 1)}
                aria-valuenow={Math.min(busy.done, Math.max(busy.total, 1))} className="h-3 overflow-hidden rounded-full bg-line">
                <div className="h-full rounded-full bg-coral transition-[width] duration-300" style={{ width: `${percent}%` }} />
              </div>
              {busy.name && <p className="hint [overflow-wrap:anywhere]">Now: {busy.name}</p>}
            </>
          )}
        </div>
      )}

      {result && result.lines.length > 0 && (
        <Notice tone={result.tone} className="[overflow-wrap:anywhere]">
          {result.lines.length === 1 ? result.lines[0] : (
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {result.lines.map((line, i) => <li key={i}>{line}</li>)}
            </ul>
          )}
        </Notice>
      )}

      {email && !busy && (
        <p className="hint">
          Signed in to Google as {email}.{' '}
          <button type="button" className="link inline bg-transparent p-0" onClick={signOut}>Sign out of Google here</button>
        </p>
      )}
    </div>
  );
}
