import { Me } from './api';
import {
  connect, currentSession, disconnect, downloadScans, DriveAccess, DriveError, driveOf, DRIVE_SCOPE, ensureSession, findScans,
  MOST_FILES, parseDriveLinks, scanKey, tuning,
} from './drive';

// ---- the page's own details --------------------------------------------------------------------

const me = (features: Me['features']): Me => ({
  signed_in: true,
  user: { id: 'u1', email: 'fellow@makerghat.org', name: 'Fellow', role: 'teacher', status: 'approved', created_at: '', approved_by: null },
  sheet: { question_count: 50, field_labels: [] },
  features,
});

test('Drive is offered only when IGNITE is on and Google is set up', () => {
  expect(driveOf(me(undefined))).toBeNull();
  expect(driveOf(me({ ignite: true }))).toBeNull();
  expect(driveOf(me({ ignite: false, drive: { client_id: 'abc' } }))).toBeNull();
  expect(driveOf(null)).toBeNull();
  expect(driveOf(me({ ignite: true, drive: { client_id: 'abc' } }))).toEqual({
    clientId: 'abc', email: 'fellow@makerghat.org',
    scriptUrl: 'https://accounts.google.com/gsi/client', apiUrl: 'https://www.googleapis.com/drive/v3', standIn: false,
  });
});

test('a stand-in for Google is used only when it is on this machine and so is the page, whatever the server says', () => {
  const stand = { client_id: 'x', script_url: 'http://localhost:8790/gsi/client', api_url: 'http://127.0.0.1:8790/drive/v3' };
  expect(driveOf(me({ ignite: true, drive: stand }))).toMatchObject({ scriptUrl: stand.script_url, apiUrl: stand.api_url, standIn: true });
  const elsewhere = { client_id: 'x', script_url: 'https://evil.example.com/gsi/client', api_url: 'http://localhost.evil.com/drive/v3' };
  expect(driveOf(me({ ignite: true, drive: elsewhere }))).toMatchObject({
    scriptUrl: 'https://accounts.google.com/gsi/client', apiUrl: 'https://www.googleapis.com/drive/v3', standIn: false,
  });
  // A page at a real address never uses the stand-in; its made-up id means nothing to the real Google.
  expect(driveOf(me({ ignite: true, drive: { ...stand, client_id: 'stand-in' } }), 'omr.example.org')).toBeNull();
  expect(driveOf(me({ ignite: true, drive: { ...stand, client_id: 'real.apps.googleusercontent.com' } }), 'omr.example.org')).toMatchObject({
    clientId: 'real.apps.googleusercontent.com', scriptUrl: 'https://accounts.google.com/gsi/client', standIn: false,
  });
  expect(driveOf(me({ ignite: true, drive: stand }), '[::1]')).toMatchObject({ standIn: true });
});

// ---- links -------------------------------------------------------------------------------------

const F1 = '1AbCdEfGhIjKlMnOpQrStUvWxYz012345';
const F2 = '1ZyXwVuTsRqPoNmLkJiHgFeDcBa987654';

test('folder and file links, in the shapes Google gives them, are understood', () => {
  const links = [
    `https://drive.google.com/drive/folders/${F1}?usp=sharing`,
    `https://drive.google.com/drive/u/1/folders/${F2}`,
    `https://drive.google.com/file/d/${F1}/view?usp=drive_link`,   // same id as the first: counted once
    `https://drive.google.com/open?id=${F2}`,                      // same id as the second
    'https://drive.google.com/uc?export=download&id=1QwErTyUiOpAsDfGhJkLzXcVbNm0123',
    `https://drive.google.com/file/u/0/d/1Old1Old1Old1Old1Old1Old1/view?resourcekey=0-AbC_dE`,
  ].join('\n');
  const { targets, problems } = parseDriveLinks(links);
  expect(problems).toEqual([]);
  expect(targets.map(t => t.id)).toEqual([F1, F2, '1QwErTyUiOpAsDfGhJkLzXcVbNm0123', '1Old1Old1Old1Old1Old1Old1']);
  expect(targets[3].resourceKey).toBe('0-AbC_dE');
  expect(targets[0].resourceKey).toBe('');
});

test('links may be separated by spaces or commas, and the words around them are ignored', () => {
  const { targets, problems } = parseDriveLinks(`Here is the folder: https://drive.google.com/drive/folders/${F1}, and this one
    drive.google.com/drive/folders/${F2} thanks`);
  expect(problems).toEqual([]);
  expect(targets.map(t => t.id)).toEqual([F1, F2]);
  expect(parseDriveLinks('just some words')).toEqual({ targets: [], problems: [] });
  expect(parseDriveLinks('')).toEqual({ targets: [], problems: [] });
});

test('a link that cannot be used says why', () => {
  const { targets, problems } = parseDriveLinks([
    'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit',
    'https://example.com/folder/1AbCdEfGhIjKlMnOpQrStUvWxYz012345',
    'https://drive.google.com/drive/my-drive',
    `https://drive.google.com/drive/folders/${F1}`,
  ].join(' '));
  expect(targets.map(t => t.id)).toEqual([F1]);
  expect(problems).toHaveLength(3);
  // Which link it is is said by its place among the pasted links, as a link may be long.
  expect(problems[0]).toMatch(/^Link 1 is a Google Sheet\. Only PDF, JPG and PNG files can be used\./);
  expect(problems[1]).toMatch(/^Link 2 is not a Google Drive link\./);
  expect(problems[2]).toMatch(/^Link 3 does not point to one folder or file/);
  expect(targets[0].label).toBe('Link 4');
  // One link on its own needs no number.
  expect(parseDriveLinks('https://example.com/x').problems).toEqual(['This link is not a Google Drive link.']);
  expect(parseDriveLinks(`https://drive.google.com/drive/folders/${F1}`).targets[0].label).toBe('');
});

// ---- a stand-in for Google ---------------------------------------------------------------------

interface Item {
  id: string; name: string; mimeType: string; parent?: string; content?: string; size?: string; modifiedTime?: string;
  resourceKey?: string; shortcutDetails?: { targetId: string; targetMimeType: string };
}
const FOLDER = 'application/vnd.google-apps.folder';
const PDF = 'application/pdf';
const JPG = 'image/jpeg';
const PNG = 'image/png';
const LATE = '2026-11-02T10:11:12.345Z';
const LATE_MS = Date.parse(LATE);
const EMAIL = 'fellow@makerghat.org';

let items: Item[];
let calls: { url: URL; headers: Record<string, string> }[];
let failures: Array<{ status: number; body?: unknown } | 'network'>;   // answers to give before the real ones
let pageSize: number;

const file = (id: string, name: string, mimeType: string, parent: string, content = 'x'.repeat(10)): Item =>
  ({ id, name, mimeType, parent, content, size: String(content.length), modifiedTime: LATE });
const folder = (id: string, name: string, parent?: string): Item => ({ id, name, mimeType: FOLDER, parent });
const meta = (item: Item) => ({
  id: item.id, name: item.name, mimeType: item.mimeType, size: item.size, modifiedTime: item.modifiedTime ?? LATE,
  resourceKey: item.resourceKey, shortcutDetails: item.shortcutDetails,
});
const answer = (status: number, body: unknown, blob?: Blob) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body, blob: async () => blob || new Blob([]) });

function driveHandler(url: URL): ReturnType<typeof answer> {
  const path = url.pathname.replace('/drive/v3', '');
  if (path === '/about') return answer(200, { user: { emailAddress: signedInAs } });
  if (path === '/files') {
    const parent = /'([^']+)' in parents/.exec(url.searchParams.get('q') || '')?.[1];
    const all = items.filter(i => i.parent === parent);
    const from = Number(url.searchParams.get('pageToken') || 0);
    const page = all.slice(from, from + pageSize);
    return answer(200, { files: page.map(meta), nextPageToken: from + pageSize < all.length ? String(from + pageSize) : undefined });
  }
  const item = items.find(i => `/files/${i.id}` === path);
  if (!item) return answer(404, { error: { code: 404, errors: [{ reason: 'notFound' }], status: 'NOT_FOUND' } });
  if (url.searchParams.get('alt') === 'media') return answer(200, null, new Blob([item.content || '']));
  return answer(200, meta(item));
}

let signedInAs: string;

beforeEach(() => {
  items = [];
  calls = [];
  failures = [];
  pageSize = 1000;
  signedInAs = EMAIL;
  tuning.retryMs = 0;
  (global as any).fetch = jest.fn(async (input: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => {
    if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const url = new URL(input);
    calls.push({ url, headers: init.headers });
    const planned = failures.shift();
    if (planned === 'network') throw new TypeError('Failed to fetch');
    if (planned) return answer(planned.status, planned.body ?? {});
    return driveHandler(url);
  });
});

afterEach(() => {
  disconnect();
  delete (window as any).google;
  jest.restoreAllMocks();
});

const session = { token: 'tok', expiresAt: Date.now() + 3600_000, email: EMAIL, apiUrl: 'https://www.googleapis.com/drive/v3' };

// ---- Google sign-in ----------------------------------------------------------------------------

const access: DriveAccess = {
  clientId: 'client-1.apps.googleusercontent.com', email: EMAIL,
  scriptUrl: 'https://accounts.google.com/gsi/client', apiUrl: 'https://www.googleapis.com/drive/v3', standIn: false,
};

type Reply = { access_token?: string; expires_in?: number; scope?: string; error?: string };
/** A Google that answers the sign-in window with this (or with what the window's trouble is). */
function googleAnswers(reply: Reply | { trouble: string }) {
  const request = jest.fn();
  const revoke = jest.fn((_token: string, done?: () => void) => done?.());
  const init = jest.fn((config: any) => ({
    requestAccessToken: () => {
      request();
      if ('trouble' in reply) config.error_callback({ type: reply.trouble });
      else config.callback(reply);
    },
  }));
  (window as any).google = { accounts: { oauth2: { initTokenClient: init, revoke } } };
  return { request, revoke, init };
}
const GOOD: Reply = { access_token: 'tok-1', expires_in: 3599, scope: DRIVE_SCOPE };

test('signs in with the app email as the hint, and keeps the sign-in for the next time', async () => {
  const google = googleAnswers(GOOD);
  const got = await ensureSession(access);
  expect(google.init).toHaveBeenCalledWith(expect.objectContaining({
    client_id: access.clientId, scope: DRIVE_SCOPE, login_hint: EMAIL, hd: 'makerghat.org',
  }));
  expect(got).toMatchObject({ token: 'tok-1', email: EMAIL });
  expect(calls[0].url.pathname).toBe('/drive/v3/about');
  expect(calls[0].headers.Authorization).toBe('Bearer tok-1');
  expect(currentSession(EMAIL)).toBe(got);
  expect(currentSession('someone.else@makerghat.org')).toBeNull();
  // The second press does not open Google's window again.
  expect(await ensureSession(access)).toBe(got);
  expect(google.request).toHaveBeenCalledTimes(1);
  // A sign-in that has run out is asked for again.
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 3600_000);
  expect(currentSession(EMAIL)).toBeNull();
});

test('the sign-in window is asked for at once, inside the click', async () => {
  const google = googleAnswers(GOOD);
  const pending = connect(access);
  expect(google.request).toHaveBeenCalledTimes(1);   // before anything is waited for
  await pending;
});

test('a Gmail address gets no domain hint', async () => {
  const google = googleAnswers(GOOD);
  signedInAs = 'someone@gmail.com';
  await connect({ ...access, email: 'someone@gmail.com' });
  expect(google.init.mock.calls[0][0].hd).toBeUndefined();
});

test('Google is read as the app email: another Google account is turned away and its permission taken back', async () => {
  const google = googleAnswers(GOOD);
  signedInAs = 'Other.Person@gmail.com';
  await expect(connect(access)).rejects.toMatchObject({
    kind: 'account',
    message: expect.stringContaining('You signed in to Google as Other.Person@gmail.com. Use fellow@makerghat.org'),
  });
  expect(google.revoke).toHaveBeenCalledWith('tok-1', expect.any(Function));
  expect(currentSession(EMAIL)).toBeNull();
  // The same email in other letters is the same account.
  signedInAs = 'FELLOW@makerghat.org';
  await expect(connect(access)).resolves.toMatchObject({ token: 'tok-1' });
});

test.each([
  [{ trouble: 'popup_failed_to_open' }, 'popup', 'blocked the Google window'],
  [{ trouble: 'popup_closed' }, 'closed', 'window was closed'],
  [{ trouble: 'unknown' }, 'failed', 'did not work'],
  [{ error: 'access_denied' }, 'denied', 'did not give access'],
  [{ access_token: 't', scope: 'openid email' }, 'scope', 'Google Drive was not allowed'],
] as Array<[Reply | { trouble: string }, string, string]>)('a sign-in that goes wrong says so: %j', async (reply, kind, words) => {
  googleAnswers(reply);
  await expect(connect(access)).rejects.toMatchObject({ kind, message: expect.stringContaining(words) });
});

test('Google\'s script is fetched when it is not there yet, and the window is asked for when it arrives', async () => {
  const scriptUrl = 'https://accounts.example.test/gsi/client?first';
  const pending = connect({ ...access, scriptUrl });
  const tag = document.head.querySelector(`script[src="${scriptUrl}"]`) as HTMLScriptElement;
  expect(tag).not.toBeNull();
  const google = googleAnswers(GOOD);
  tag.onload?.(new Event('load'));
  await expect(pending).resolves.toMatchObject({ token: 'tok-1' });
  expect(google.request).toHaveBeenCalledTimes(1);
});

test('a script that cannot be loaded can be tried again', async () => {
  const scriptUrl = 'https://accounts.example.test/gsi/client?second';
  const first = connect({ ...access, scriptUrl });
  (document.head.querySelector(`script[src="${scriptUrl}"]`) as HTMLScriptElement).onerror?.(new Event('error'));
  await expect(first).rejects.toMatchObject({ kind: 'script' });
  const again = connect({ ...access, scriptUrl });
  const tag = document.head.querySelector(`script[src="${scriptUrl}"]`) as HTMLScriptElement;
  expect(tag).not.toBeNull();
  googleAnswers(GOOD);
  tag.onload?.(new Event('load'));
  await expect(again).resolves.toBeDefined();
});

test('signing out takes the permission back', async () => {
  const google = googleAnswers(GOOD);
  await connect(access);
  disconnect();
  expect(google.revoke).toHaveBeenCalledWith('tok-1', expect.any(Function));
  expect(currentSession(EMAIL)).toBeNull();
});

// ---- looking through links ---------------------------------------------------------------------

const target = (id: string, extra = {}) => ({ id, resourceKey: '', label: `link to ${id}`, ...extra });

test('a folder is looked through, its own files first, then the folders in it', async () => {
  items = [
    folder(F1, 'Class 7'),
    file('p1', 'Sheets.pdf', PDF, F1),
    file('j1', 'scan 2.jpg', JPG, F1),
    file('n1', 'notes.txt', 'text/plain', F1),
    { ...file('g1', 'Attendance', 'application/vnd.google-apps.spreadsheet', F1), size: undefined },
    folder('sub', '7B', F1),
    file('j2', 'scan 1.png', PNG, 'sub'),
  ];
  const found = await findScans(session, [target(F1)]);
  expect(found.scans.map(s => s.name)).toEqual(['Sheets.pdf', 'scan 2.jpg', 'scan 1.png']);
  expect(found.others).toEqual(['notes.txt', 'Attendance (Google Sheet)']);
  expect(found.problems).toEqual([]);
  expect(found.cut).toBe(false);
  expect(found.scans[0]).toMatchObject({ id: 'p1', mimeType: PDF, size: 10, modified: LATE_MS });
  // Nothing was downloaded: only questions were asked, and the folders' ids are in the questions.
  expect(calls.every(c => c.url.searchParams.get('alt') === null)).toBe(true);
  expect(calls.map(c => c.url.searchParams.get('q')).filter(Boolean)).toEqual([`'${F1}' in parents and trashed = false`, "'sub' in parents and trashed = false"]);
});

test('a single file link is one scan; a Google Doc link is nothing to take', async () => {
  items = [file('p1', 'one.pdf', PDF, 'elsewhere'), file('d1', 'Plan', 'application/vnd.google-apps.document', 'elsewhere')];
  const one = await findScans(session, [target('p1')]);
  expect(one.scans.map(s => s.name)).toEqual(['one.pdf']);
  const doc = await findScans(session, [target('d1')]);
  expect(doc.scans).toEqual([]);
  expect(doc.others).toEqual(['Plan (Google Doc)']);
});

test('a shortcut stands for what it points to', async () => {
  items = [
    folder(F1, 'Class 7'),
    file('real', 'Real scan.jpg', JPG, 'elsewhere'),
    { id: 's1', name: 'Real scan.jpg', mimeType: 'application/vnd.google-apps.shortcut', parent: F1, modifiedTime: LATE,
      shortcutDetails: { targetId: 'real', targetMimeType: JPG } },
    folder('other', 'Other folder', 'elsewhere'),
    file('j9', 'inside.jpg', JPG, 'other'),
    { id: 's2', name: 'Other folder', mimeType: 'application/vnd.google-apps.shortcut', parent: F1, modifiedTime: LATE,
      shortcutDetails: { targetId: 'other', targetMimeType: FOLDER } },
  ];
  const found = await findScans(session, [target(F1)]);
  expect(found.scans.map(s => [s.id, s.name])).toEqual([['real', 'Real scan.jpg'], ['j9', 'inside.jpg']]);
});

test('a folder that holds itself is opened once', async () => {
  items = [
    folder(F1, 'Loop'),
    { id: 's1', name: 'Loop', mimeType: 'application/vnd.google-apps.shortcut', parent: F1, modifiedTime: LATE,
      shortcutDetails: { targetId: F1, targetMimeType: FOLDER } },
    file('j1', 'a.jpg', JPG, F1),
  ];
  const found = await findScans(session, [target(F1)]);
  expect(found.scans.map(s => s.name)).toEqual(['a.jpg']);
  expect(calls.filter(c => c.url.searchParams.get('q'))).toHaveLength(1);
});

test('folders more than three levels down are not opened, and the person is told', async () => {
  items = [
    folder('d0', 'L0'), folder('d1', 'L1', 'd0'), folder('d2', 'L2', 'd1'), folder('d3', 'L3', 'd2'), folder('d4', 'L4', 'd3'),
    file('j3', 'deep.jpg', JPG, 'd3'), file('j4', 'too deep.jpg', JPG, 'd4'),
  ];
  const found = await findScans(session, [target('d0')]);
  expect(found.scans.map(s => s.name)).toEqual(['deep.jpg']);
  expect(found.problems).toEqual([expect.stringContaining('more than 3 levels down')]);
});

test('a folder with more files than Drive sends at once is read page by page', async () => {
  pageSize = 2;
  items = [folder(F1, 'Big'), ...[1, 2, 3, 4, 5].map(n => file(`j${n}`, `scan ${n}.jpg`, JPG, F1))];
  const found = await findScans(session, [target(F1)]);
  expect(found.scans.map(s => s.name)).toEqual(['scan 1.jpg', 'scan 2.jpg', 'scan 3.jpg', 'scan 4.jpg', 'scan 5.jpg']);
  expect(calls.filter(c => c.url.searchParams.get('q'))).toHaveLength(3);
});

test('scans already in the list are not taken again', async () => {
  items = [folder(F1, 'Class 7'), file('j1', 'scan 1.jpg', JPG, F1), file('j2', 'scan 2.jpg', JPG, F1)];
  const first = await findScans(session, [target(F1)]);
  const have = new Set([scanKey(first.scans[0])]);
  const again = await findScans(session, [target(F1)], { skip: have });
  expect(again.scans.map(s => s.name)).toEqual(['scan 2.jpg']);
  expect(again.already).toBe(1);
});

test('one pull takes at most the most for one go, and says there is more', async () => {
  items = [folder(F1, 'Year'), ...Array.from({ length: MOST_FILES + 2 }, (_, n) => file(`j${n}`, `scan ${n}.jpg`, JPG, F1))];
  const found = await findScans(session, [target(F1)]);
  expect(found.scans).toHaveLength(MOST_FILES);
  expect(found.cut).toBe(true);
});

test('a link that cannot be opened is one problem; the other links are still read', async () => {
  items = [folder(F1, 'Class 7'), file('j1', 'a.jpg', JPG, F1)];
  const found = await findScans(session, [target('missing'), target(F1)]);
  expect(found.scans.map(s => s.name)).toEqual(['a.jpg']);
  expect(found.problems).toEqual([`link to missing: ${EMAIL} cannot open this in Google Drive. Ask the owner to share it with ${EMAIL}, or check the link.`]);
});

test('the key that an older shared link needs goes with the question', async () => {
  items = [file('p1', 'one.pdf', PDF, 'elsewhere')];
  await findScans(session, [target('p1', { resourceKey: '0-Key' })]);
  expect(calls[0].headers['X-Goog-Drive-Resource-Keys']).toBe('p1/0-Key');
  expect(calls[0].url.searchParams.get('supportsAllDrives')).toBe('true');
});

// ---- when Drive answers with trouble -----------------------------------------------------------

test('a busy Google is asked again, and a link that is wrong is not', async () => {
  items = [file('p1', 'one.pdf', PDF, 'elsewhere')];
  failures = [{ status: 429 }, { status: 503 }, 'network'];
  const found = await findScans(session, [target('p1')]);
  expect(found.scans).toHaveLength(1);
  expect(calls).toHaveLength(4);

  calls = [];
  failures = [{ status: 404, body: { error: { errors: [{ reason: 'notFound' }] } } }];
  const missing = await findScans(session, [target('p1')]);
  expect(missing.problems).toHaveLength(1);
  expect(calls).toHaveLength(1);   // asking again would not change a 404
});

test('a Google that stays busy ends the look with its own words', async () => {
  failures = [{ status: 429 }, { status: 429 }, { status: 429 }, { status: 429 }];
  await expect(findScans(session, [target('p1')])).rejects.toMatchObject({ kind: 'busy' });
  expect(calls).toHaveLength(4);
});

test('a lost connection ends the look with a plain sentence', async () => {
  failures = ['network', 'network', 'network', 'network'];
  await expect(findScans(session, [target('p1')])).rejects.toMatchObject({
    kind: 'network', message: 'Could not reach Google Drive. Check the internet and try again.',
  });
});

test.each([
  [401, {}, 'expired', 'has run out'],
  [403, { error: { errors: [{ reason: 'accessNotConfigured' }], status: 'PERMISSION_DENIED' } }, 'api', 'not switched on'],
  [403, { error: { errors: [{ reason: 'userRateLimitExceeded' }] } }, 'busy', 'too many requests'],
] as Array<[number, unknown, string, string]>)('Drive says %i: %j', async (status, body, kind, words) => {
  failures = [{ status, body }, { status, body }, { status, body }, { status, body }];
  await expect(findScans(session, [target('p1')])).rejects.toMatchObject({ kind, message: expect.stringContaining(words) });
});

test('a link Drive does not understand is a problem for that link only', async () => {
  items = [file('p1', 'one.pdf', PDF, 'elsewhere')];
  failures = [{ status: 400 }];
  const found = await findScans(session, [target('bad'), target('p1')]);
  expect(found.problems).toEqual(['link to bad: Google Drive did not understand this link.']);
  expect(found.scans.map(s => s.name)).toEqual(['one.pdf']);
});

test('pressing Stop ends a look', async () => {
  const stop = new AbortController();
  stop.abort();
  await expect(findScans(session, [target('p1')], { signal: stop.signal })).rejects.toMatchObject({ kind: 'stopped' });
});

// ---- getting the scans -------------------------------------------------------------------------

test('scans come as files like any chosen from the computer, and match the keys the list gives them', async () => {
  items = [folder(F1, 'Class 7'), file('p1', 'Sheets.pdf', PDF, F1, 'pdf-bytes'), file('j1', 'a/b.jpg', JPG, F1, 'jpg')];
  const found = await findScans(session, [target(F1)]);
  const progress: Array<[number, number]> = [];
  const got = await downloadScans(session, found.scans, { onProgress: (done, total) => progress.push([done, total]) });
  expect(got).toMatchObject({ failed: [], stopped: false, error: null });
  expect(got.files.map(f => [f.name, f.type, f.size, f.lastModified])).toEqual([
    ['Sheets.pdf', PDF, 9, LATE_MS], ['a-b.jpg', JPG, 3, LATE_MS],
  ]);
  // Each file's key in the Scans list is name, size and date: the same as the key found before getting it.
  expect(got.files.map(f => `${f.name}|${f.size}|${f.lastModified}`)).toEqual(found.scans.map(scanKey));
  const downloads = calls.filter(c => c.url.searchParams.get('alt') === 'media');
  expect(downloads.map(c => c.url.pathname)).toEqual(expect.arrayContaining(['/drive/v3/files/p1', '/drive/v3/files/j1']));
  expect(progress[progress.length - 1]).toEqual([2, 2]);
});

test('a file that cannot be got is one problem; the others are still got', async () => {
  items = [folder(F1, 'Class 7'), file('p1', 'a.pdf', PDF, F1), file('p2', 'b.pdf', PDF, F1), file('p3', 'c.pdf', PDF, F1)];
  const found = await findScans(session, [target(F1)]);
  items = items.filter(i => i.id !== 'p2');   // it was removed from Drive in the meantime
  const got = await downloadScans(session, found.scans);
  expect(got.files.map(f => f.name)).toEqual(['a.pdf', 'c.pdf']);
  expect(got.failed).toEqual([expect.stringMatching(/^b\.pdf: .* cannot open this in Google Drive/)]);
  expect(got.error).toBeNull();
});

test('a download that comes short is not kept', async () => {
  items = [file('p1', 'a.pdf', PDF, 'x', '0123456789')];
  const found = await findScans(session, [target('p1')]);
  items[0].content = '0123';   // Drive said 10 bytes, 4 came
  const got = await downloadScans(session, found.scans);
  expect(got.files).toEqual([]);
  expect(got.failed).toEqual(['a.pdf: the download was cut short. Try again.']);
});

test('a sign-in that runs out in the middle keeps what was got before', async () => {
  items = [folder(F1, 'Class 7'), ...[1, 2, 3, 4, 5, 6].map(n => file(`p${n}`, `s${n}.pdf`, PDF, F1))];
  const found = await findScans(session, [target(F1)]);
  failures = [];
  const original = (global.fetch as jest.Mock).getMockImplementation() as (...args: any[]) => Promise<unknown>;
  (global.fetch as jest.Mock).mockImplementation(async (input: string, init: any) =>
    (String(input).includes('/files/p4?') ? answer(401, {}) : original(input, init)));
  const got = await downloadScans(session, found.scans);
  expect(got.error).toMatchObject({ kind: 'expired' });
  expect(got.files.length).toBeGreaterThanOrEqual(3);
  expect(got.files.length).toBeLessThan(6);
});

test('pressing Stop keeps what was got', async () => {
  items = [folder(F1, 'Class 7'), ...[1, 2, 3, 4, 5, 6].map(n => file(`p${n}`, `s${n}.pdf`, PDF, F1))];
  const found = await findScans(session, [target(F1)]);
  const stop = new AbortController();
  const got = await downloadScans(session, found.scans, {
    signal: stop.signal,
    onProgress: done => { if (done >= 2) stop.abort(); },
  });
  expect(got.stopped).toBe(true);
  expect(got.files.length).toBeGreaterThanOrEqual(2);
  expect(got.files.length).toBeLessThan(6);
});

test('DriveError carries a kind and a sentence', () => {
  const e = new DriveError('noaccess', 'No.');
  expect(e).toBeInstanceOf(Error);
  expect([e.kind, e.message]).toEqual(['noaccess', 'No.']);
});
