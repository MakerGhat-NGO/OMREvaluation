// The browser's half of the activity log (docs/ACTIVITY_LOG.md): it notices the screens a person opens,
// the buttons they press and Sign out, keeps them in a short queue and sends the queue to
// POST /api/activity. The server takes the time from "ago_ms" (how long ago it happened), so a wrong
// clock on the laptop does not matter.
// Losing a row of the log is better than a slow click or a broken page, so nothing here waits for the
// network, shows an error or throws.

/** What the log keeps of a click inside a data-private area, instead of the words on the control. */
export const PRIVATE_LABEL = '(hidden)';

/** What is kept of one click: the words on the control, its data-track name and its tag. */
export type ClickInfo = { label: string; key: string; tag: string };

type EventType = 'page_view' | 'click' | 'logout';

interface Queued {
  type: EventType;
  path: string;
  label: string;
  key: string;
  tag: string;
  /** When it happened (Date.now()). */
  at: number;
  /** Grows with every event, so a retried event goes back in its own place whatever the clock says. */
  seq: number;
  /** How often it was sent. An event is sent at most twice. */
  tries: number;
}

const ENDPOINT = '/api/activity';
const SESSION_KEY = 'omr-activity-sid';
const SIGN_OUT_KEY = 'sign_out';
/** The queue is sent at once when this many events wait ... */
const FLUSH_AT = 20;
/** ... and otherwise this long after the first one that waits. */
const FLUSH_AFTER_MS = 5000;
const MAX_QUEUED = 200;
/** The server refuses more events than this in one request. */
const MAX_PER_REQUEST = 50;
const MAX_TRIES = 2;
const CLICKS_PER_WINDOW = 30;
const CLICK_WINDOW_MS = 10000;
/** The same screen twice within this time is one view: React runs effects twice in development. */
const SAME_VIEW_MS = 1000;
const LABEL_MAX = 80;

const HEADERS = { 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/json' };
const CONTROL_ROLES = ['button', 'link', 'tab', 'menuitem', 'option', 'checkbox', 'radio', 'switch'];
/** The app's own drop-downs: the box (role combobox) and the list it opens (role listbox). */
const BOX_ROLES = ['combobox', 'listbox'];
const BUTTON_INPUTS = ['button', 'submit', 'reset'];
const TICK_INPUTS = ['checkbox', 'radio'];
const ID_LETTERS = 'abcdefghijklmnopqrstuvwxyz0123456789';

// ---- What a click records ---------------------------------------------------------------------------

const tidy = (text: string | null | undefined): string => (text || '').replace(/\s+/g, ' ').trim();
const inputType = (el: Element): string => (el.getAttribute('type') || 'text').trim().toLowerCase();
const roleOf = (el: Element): string => (el.getAttribute('role') || '').trim().toLowerCase().split(/\s+/)[0];

/** A box where someone types or picks from a list: what is in it is theirs, so a click in it, or on anything
 *  inside it, is never recorded. That is a text box, a text area, an editable area, a drop-down of the browser's,
 *  and the app's own drop-downs (the box and its list): their choices are names (a school, a fellow), and the
 *  last row of some of them says the name that was just typed ("Add ... as a new school"). */
function isTypingBox(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'textarea' || tag === 'select') return true;
  if (tag === 'input') {
    const type = inputType(el);
    return !BUTTON_INPUTS.includes(type) && !TICK_INPUTS.includes(type);
  }
  if (BOX_ROLES.includes(roleOf(el))) return true;
  const editable = el.getAttribute('contenteditable');
  return editable !== null && ['', 'true', 'plaintext-only'].includes(editable.trim().toLowerCase());
}

function isControl(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'button' || tag === 'summary') return true;
  // A link with no address is a control only when its role says so (below).
  if (tag === 'a' && el.hasAttribute('href')) return true;
  if (tag === 'input') {
    const type = inputType(el);
    return BUTTON_INPUTS.includes(type) || TICK_INPUTS.includes(type);
  }
  return CONTROL_ROLES.includes(roleOf(el));
}

/** The words a person sees inside a node. Left out: what is hidden from screen readers (sr-only,
 *  aria-hidden), what is not shown at all, and anything inside its own data-private element. */
function wordsIn(node: Node, parts: string[]): void {
  const kids = node.childNodes;
  for (let i = 0; i < kids.length; i++) {
    const kid = kids[i];
    if (kid.nodeType === 3) {
      parts.push(kid.nodeValue || '');
    } else if (kid.nodeType === 1) {
      const el = kid as Element;
      if (el.classList.contains('sr-only') || el.getAttribute('aria-hidden') === 'true'
        || el.hasAttribute('hidden') || el.hasAttribute('data-private')) continue;
      // A space around each element keeps the words of two boxes that sit side by side apart.
      parts.push(' ');
      wordsIn(el, parts);
      parts.push(' ');
    }
  }
}

/** The visible words of a control. A button made of an input says its value; a box to tick says its
 *  label; anything else says what is inside it. */
function visibleText(control: Element): string {
  const parts: string[] = [];
  if (control.tagName.toLowerCase() === 'input') {
    if (BUTTON_INPUTS.includes(inputType(control))) return tidy(control.getAttribute('value'));
    const labels = (control as HTMLInputElement).labels;
    for (let i = 0; labels && i < labels.length; i++) wordsIn(labels[i], parts);
  } else {
    wordsIn(control, parts);
  }
  return tidy(parts.join(''));
}

/** At most LABEL_MAX characters, with "…" when something was cut. */
function cut(text: string): string {
  if (text.length <= LABEL_MAX) return text;
  let head = text.slice(0, LABEL_MAX - 1);
  // Never leave half of a character that takes two code units: the server could not store it.
  const last = head.charCodeAt(head.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) head = head.slice(0, -1);
  return `${head}…`;
}

/** The element a click landed on (a text node counts as the element around it). */
function elementOf(target: EventTarget | null): Element | null {
  const node = target as Node | null;
  if (!node || typeof node.nodeType !== 'number') return null;
  return node.nodeType === 1 ? (node as Element) : node.parentElement;
}

/** What to record for a click on `target`, or null when it is not a control (a text box, a plain
 *  area of the page) and nothing is recorded.
 *  The nearest control up from the target counts: a button, a link with an address, a summary, a
 *  button or box to tick made of an input, or any element with the role button, link, tab, menuitem,
 *  option, checkbox, radio or switch. Inside a data-private element only the fact of the click is
 *  kept. */
export function clickInfo(target: EventTarget | null): ClickInfo | null {
  try {
    if (typeof window === 'undefined') return null;
    const start = elementOf(target);
    if (!start) return null;
    let control: Element | null = null;
    for (let el: Element | null = start; el; el = el.parentElement) {
      // The whole way up: a link inside an editable area is part of what someone is typing.
      if (isTypingBox(el)) return null;
      if (!control && isControl(el)) control = el;
    }
    if (!control) return null;
    const tag = control.tagName.toLowerCase();
    if (control.closest('[data-private]')) return { label: PRIVATE_LABEL, key: '', tag };
    const holder = control.closest('[data-track]');
    const key = tidy(holder && holder.getAttribute('data-track'));
    // No words at all (an icon): its aria-label, else its title, else the name the page gave it.
    const label = visibleText(control) || tidy(control.getAttribute('aria-label')) || tidy(control.getAttribute('title')) || key;
    return { label: cut(label), key, tag };
  } catch {
    return null;
  }
}

// ---- The queue --------------------------------------------------------------------------------------

let queue: Queued[] = [];
let counter = 0;
let flushTimer: number | undefined;
let lastView: { path: string; at: number } | null = null;
let clickTimes: number[] = [];
let sid = '';
let stopListening: (() => void) | null = null;
/** Raised by resetActivityForTests, so an answer that comes in late for an older run is ignored. */
let run = 0;

/** One browser tab's visit: 12 letters and digits, kept for the life of the tab. A window that does not
 *  allow storage (a private one) gets an id that lasts for this page load. */
function sessionId(): string {
  if (sid) return sid;
  try {
    const kept = window.sessionStorage.getItem(SESSION_KEY);
    if (kept && kept.length <= 64) {
      sid = kept;
      return sid;
    }
  } catch {
    // Storage is blocked: the id made below lasts for this page load.
  }
  let fresh = '';
  for (let i = 0; i < 12; i++) fresh += ID_LETTERS.charAt(Math.floor(Math.random() * ID_LETTERS.length));
  sid = fresh;
  try {
    window.sessionStorage.setItem(SESSION_KEY, sid);
  } catch {
    // Not kept: the next page load makes another.
  }
  return sid;
}

/** The address without a query string or a hash: what a person typed in a box can end up there. */
function cleanPath(raw: string): string {
  const path = String(raw || '').split(/[?#]/)[0];
  return path.charAt(0) === '/' ? path : `/${path}`;
}

function scheduleFlush(): void {
  if (flushTimer !== undefined || queue.length === 0) return;
  flushTimer = window.setTimeout(() => {
    flushTimer = undefined;
    void sendQueue();
  }, FLUSH_AFTER_MS);
}

function enqueue(item: Omit<Queued, 'seq' | 'tries'>, sendNow: boolean): void {
  counter += 1;
  queue.push({ ...item, seq: counter, tries: 0 });
  if (queue.length > MAX_QUEUED) queue = queue.slice(queue.length - MAX_QUEUED);
  if (sendNow || queue.length >= FLUSH_AT) void sendQueue();
  else scheduleFlush();
}

/** After a network error or a 5xx: the events that were sent only once go back in front, in their own
 *  order, and are sent again with the next flush. The others are dropped. */
function requeue(items: Queued[]): void {
  const again = items.filter(item => item.tries < MAX_TRIES);
  if (again.length === 0) return;
  queue = again.concat(queue).sort((a, b) => a.seq - b.seq);
  if (queue.length > MAX_QUEUED) queue = queue.slice(queue.length - MAX_QUEUED);
  scheduleFlush();
}

/** One request. It never rejects. A 4xx is dropped for good: a person who is signed out or refused
 *  must never cause a loop. */
function post(items: Queued[], id: string): Promise<void> {
  const mine = run;
  const again = () => {
    if (mine === run) requeue(items);
  };
  // Counted before anything can go wrong, so an event is never tried more than twice.
  items.forEach(item => {
    item.tries += 1;
  });
  let answer: Promise<Response>;
  try {
    if (typeof fetch !== 'function') throw new Error('fetch is not there');
    const now = Date.now();
    const body = JSON.stringify({
      session_id: id,
      events: items.map(item => ({
        type: item.type, path: item.path, label: item.label, key: item.key, tag: item.tag,
        ago_ms: Math.max(0, now - item.at),
      })),
    });
    // keepalive: a request sent while the page is closing, or leaving for the sign-out address, still goes.
    answer = fetch(ENDPOINT, {
      method: 'POST', headers: HEADERS, body, credentials: 'same-origin', redirect: 'manual', keepalive: true,
    });
  } catch (e) {
    answer = Promise.reject(e);
  }
  return Promise.resolve(answer)
    .then(res => {
      if (res && res.status >= 500) again();
    }, again)
    .catch(() => undefined);
}

function sendQueue(): Promise<void> {
  try {
    if (flushTimer !== undefined) {
      window.clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    if (queue.length === 0) return Promise.resolve();
    const items = queue;
    queue = [];
    const id = sessionId();
    // All the requests start in this turn (a closing page gets no later one); the server takes 50 at a time.
    const sends: Promise<void>[] = [];
    for (let i = 0; i < items.length; i += MAX_PER_REQUEST) sends.push(post(items.slice(i, i + MAX_PER_REQUEST), id));
    return Promise.all(sends).then(() => undefined);
  } catch {
    return Promise.resolve();
  }
}

/** At most CLICKS_PER_WINDOW clicks in any CLICK_WINDOW_MS: a stuck key or a script cannot flood the log. */
function allowClick(now: number): boolean {
  // A clock set back would keep the old times for ever.
  if (clickTimes.length > 0 && now < clickTimes[clickTimes.length - 1]) clickTimes = [];
  while (clickTimes.length > 0 && now - clickTimes[0] >= CLICK_WINDOW_MS) clickTimes.shift();
  if (clickTimes.length >= CLICKS_PER_WINDOW) return false;
  clickTimes.push(now);
  return true;
}

/** Never calls preventDefault or stopPropagation and never waits: a click must work as if this were not here. */
function onClick(event: MouseEvent): void {
  try {
    const info = clickInfo(event.target);
    if (!info) return;
    const at = Date.now();
    const path = cleanPath(window.location.pathname);
    if (info.key === SIGN_OUT_KEY) {
      // The page is about to be left: this one is sent now, and is never lost to the click limit.
      enqueue({ type: 'logout', path, ...info, at }, true);
      return;
    }
    if (allowClick(at)) enqueue({ type: 'click', path, ...info, at }, false);
  } catch {
    // The log never breaks the page.
  }
}

function onLeaving(): void {
  void sendQueue();
}

function onVisibility(): void {
  if (document.visibilityState === 'hidden' || document.hidden) void sendQueue();
}

// ---- What the page calls ----------------------------------------------------------------------------

/** A screen was opened. `pathname` is the address without its query string; `at` is when it was opened, when
 *  that was a moment ago (see ActivityTracker). */
export function trackPageView(pathname: string, at: number = Date.now()): void {
  try {
    if (typeof window === 'undefined') return;
    const path = cleanPath(pathname);
    const since = lastView ? at - lastView.at : -1;
    if (lastView && lastView.path === path && since >= 0 && since < SAME_VIEW_MS) return;
    lastView = { path, at };
    enqueue({ type: 'page_view', path, label: '', key: '', tag: '', at }, false);
  } catch {
    // The log never breaks the page.
  }
}

/** Starts noticing clicks, and sends what is queued when the tab is hidden or closed. Returns the
 *  function that stops it. */
export function startTracking(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => undefined;
  // Never two sets of listeners: every click would be recorded twice.
  if (stopListening) stopListening();
  document.addEventListener('click', onClick, { capture: true, passive: true });
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onLeaving);
  const stop = () => {
    // The listeners are the same functions for every start: a stop that is late must not take away a newer start's.
    if (stopListening !== stop) return;
    stopListening = null;
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', onLeaving);
  };
  stopListening = stop;
  return stop;
}

/** Sends what is queued now. The promise is settled when the answers are in; it never rejects. */
export function flushActivity(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  return sendQueue();
}

/** Back to a clean start: no listeners, no queue, nothing remembered. For tests only. */
export function resetActivityForTests(): void {
  if (stopListening) stopListening();
  if (flushTimer !== undefined && typeof window !== 'undefined') window.clearTimeout(flushTimer);
  flushTimer = undefined;
  queue = [];
  lastView = null;
  clickTimes = [];
  sid = '';
  run += 1;
}
