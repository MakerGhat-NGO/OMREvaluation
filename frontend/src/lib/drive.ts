// IGNITE: getting scans from Google Drive links, all in the browser. The person signs in to Google here
// (Google Identity Services opens a small window) and this page reads Drive with that person's own access.
// The scans go from Drive to this page and then through the same checking as any other file. Our server
// never sees the Google token and keeps no Google secret. DrivePanel.tsx is the screen for all this.
import { Me } from './api';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const GOOGLE_SCRIPT = 'https://accounts.google.com/gsi/client';
const DRIVE_API = 'https://www.googleapis.com/drive/v3';

const FOLDER = 'application/vnd.google-apps.folder';
const SHORTCUT = 'application/vnd.google-apps.shortcut';
const SCAN_TYPES = ['application/pdf', 'image/jpeg', 'image/png'];

// What one pull may take. Files wait in the browser's memory until the check starts, so a whole school
// year's folder is not taken in one go; pressing the button again takes the next ones.
export const MOST_FILES = 150;
export const MOST_BYTES = 600 * 1024 * 1024;
const MOST_FOLDERS = 40;
const MOST_DEPTH = 3;
const WORKERS = 3;
const RETRIES = 3;
/** The wait before the first retry of a busy Google (doubled each time). Tests set it to 0. */
export const tuning = { retryMs: 800 };

// ---- what the server tells the page ------------------------------------------------------------

export interface DriveAccess {
  clientId: string;
  /** The email this app is signed in with. Drive is read as this account and no other. */
  email: string;
  scriptUrl: string;
  apiUrl: string;
  /** Google is a stand-in on this machine (backend/dev/fake_google.py), for trying the button. */
  standIn: boolean;
}

const onThisMachine = (url?: string) => (url && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(url) ? url : '');
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\]|::1)$/;

/** What the page needs for Get from Google Drive, or null when it is not set up (or IGNITE is off). A
 *  stand-in for Google is accepted only when the page is on this machine too, whatever the server says. */
export function driveOf(me: Me | null | undefined, pageHost: string = window.location.hostname): DriveAccess | null {
  const setup = me?.features?.ignite ? me.features.drive : undefined;
  if (!setup || !setup.client_id || !me?.user?.email) return null;
  const here = LOCAL_HOST.test(pageHost);
  const scriptUrl = here ? onThisMachine(setup.script_url) : '';
  const apiUrl = here ? onThisMachine(setup.api_url) : '';
  const standIn = !!(scriptUrl || apiUrl);
  if (setup.client_id === 'stand-in' && !standIn) return null;   // a stand-in's id means nothing to the real Google
  return {
    clientId: setup.client_id,
    email: me.user.email,
    scriptUrl: scriptUrl || GOOGLE_SCRIPT,
    apiUrl: apiUrl || DRIVE_API,
    standIn,
  };
}

// ---- problems, said in plain words -------------------------------------------------------------

export type DriveProblem =
  | 'script' | 'popup' | 'closed' | 'denied' | 'scope' | 'account'
  | 'expired' | 'noaccess' | 'link' | 'api' | 'busy' | 'network' | 'stopped' | 'failed';

export class DriveError extends Error {
  kind: DriveProblem;
  constructor(kind: DriveProblem, message: string) {
    super(message);
    this.kind = kind;
  }
}

// ---- links -------------------------------------------------------------------------------------

export interface DriveTarget {
  id: string;
  /** From the link's resourcekey=…, which older "anyone with the link" files need. */
  resourceKey: string;
  /** "Link 2": which of the pasted links a problem belongs to. Empty when only one link was pasted. */
  label: string;
}

const ID = '[A-Za-z0-9_-]{10,}';
const IN_PATH = [
  new RegExp(`/folders/(${ID})`),
  new RegExp(`/file/(?:u/\\d+/)?d/(${ID})`),
];
const DOC_KINDS: Record<string, string> = {
  document: 'Google Doc', spreadsheets: 'Google Sheet', presentation: 'Google Slides file', forms: 'Google Form',
};

/** The Drive links in what was pasted (one per line, or separated by spaces or commas), and a sentence for
 *  each link that cannot be used. Words that are not links are left out: people paste a line of text too. */
export function parseDriveLinks(text: string): { targets: DriveTarget[]; problems: string[] } {
  const targets: DriveTarget[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  const links = text.split(/[\s,;]+/).filter(word => /^https?:\/\//i.test(word) || /^(www\.)?(drive|docs)\.google\.com\//i.test(word));
  links.forEach((word, at) => {
    const label = links.length > 1 ? `Link ${at + 1}` : '';
    const named = label || 'This link';
    let url: URL;
    try {
      url = new URL(/^https?:\/\//i.test(word) ? word : `https://${word}`);
    } catch {
      problems.push(`${named} cannot be opened.`);
      return;
    }
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    const doc = host === 'docs.google.com' ? /^\/(document|spreadsheets|presentation|forms)\//.exec(url.pathname) : null;
    if (doc) {
      problems.push(`${named} is a ${DOC_KINDS[doc[1]]}. Only PDF, JPG and PNG files can be used.`);
      return;
    }
    if (host !== 'drive.google.com' && host !== 'docs.google.com' && host !== 'drive.usercontent.google.com') {
      problems.push(`${named} is not a Google Drive link.`);
      return;
    }
    let id = '';
    for (const pattern of IN_PATH) id = id || (pattern.exec(url.pathname)?.[1] ?? '');
    const asked = url.searchParams.get('id') || '';
    if (!id && new RegExp(`^${ID}$`).test(asked)) id = asked;
    if (!id) {
      problems.push(`${named} does not point to one folder or file. Open the folder in Google Drive and copy the link from the address bar.`);
      return;
    }
    if (seen.has(id)) return;
    seen.add(id);
    targets.push({ id, resourceKey: url.searchParams.get('resourcekey') || '', label });
  });
  return { targets, problems };
}

// ---- Google sign-in ----------------------------------------------------------------------------

interface TokenResponse { access_token?: string; expires_in?: number | string; scope?: string; error?: string }
interface TokenClient { requestAccessToken: () => void }
interface GoogleOAuth {
  initTokenClient: (config: {
    client_id: string; scope: string; login_hint?: string; hd?: string;
    callback: (response: TokenResponse) => void;
    error_callback?: (error: { type?: string; message?: string }) => void;
  }) => TokenClient;
  revoke: (token: string, done?: () => void) => void;
}

const oauth = (): GoogleOAuth | undefined =>
  (window as unknown as { google?: { accounts?: { oauth2?: GoogleOAuth } } }).google?.accounts?.oauth2;

let loading: { url: string; done: Promise<void> } | null = null;

/** Loads Google's sign-in script, once. Done when the person opens the Drive panel, not before: pages
 *  that never use Drive do not contact Google. */
export function loadGoogle(url: string): Promise<void> {
  if (oauth()) return Promise.resolve();
  if (loading && loading.url === url) return loading.done;
  const done = new Promise<void>((resolve, reject) => {
    const tag = document.createElement('script');
    tag.src = url;
    tag.async = true;
    tag.onload = () => resolve();
    tag.onerror = () => {
      tag.remove();
      loading = null;
      reject(new DriveError('script', 'The Google sign-in could not be loaded. Check the internet, and any blocker that stops Google scripts, then try again.'));
    };
    document.head.appendChild(tag);
  });
  loading = { url, done };
  return done;
}

export interface DriveSession {
  token: string;
  /** When Google stops accepting the token (it lasts about an hour). */
  expiresAt: number;
  /** The Google account that is signed in, the same one as the app's email. */
  email: string;
  apiUrl: string;
}

let current: DriveSession | null = null;

const sameEmail = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The sign-in made earlier in this page, if it still works for this email. Kept in memory only: after a
 *  reload the person signs in again, which Google makes quick. */
export function currentSession(email: string): DriveSession | null {
  return current && Date.now() < current.expiresAt - 30000 && sameEmail(current.email, email) ? current : null;
}

function ask(access: DriveAccess): Promise<TokenResponse> {
  const google = oauth();
  if (!google) return Promise.reject(new DriveError('script', 'The Google sign-in is not ready yet. Wait a moment and try again.'));
  return new Promise((resolve, reject) => {
    const domain = access.email.split('@')[1] || '';
    const client = google.initTokenClient({
      client_id: access.clientId,
      scope: DRIVE_SCOPE,
      login_hint: access.email,
      hd: /^(gmail|googlemail)\.com$/i.test(domain) ? undefined : domain || undefined,
      callback: response => {
        if (response.error || !response.access_token) {
          reject(new DriveError('denied', 'Google did not give access, so the scans cannot be read. Press the button again and allow it.'));
        } else if (response.scope && response.scope.split(/\s+/).indexOf(DRIVE_SCOPE) === -1) {
          reject(new DriveError('scope', 'Google Drive was not allowed. Press the button again and tick “See and download all your Google Drive files”.'));
        } else {
          resolve(response);
        }
      },
      error_callback: error => {
        if (error.type === 'popup_failed_to_open') {
          reject(new DriveError('popup', 'Your browser blocked the Google window. Allow pop-ups for this site, then press the button again.'));
        } else if (error.type === 'popup_closed') {
          reject(new DriveError('closed', 'The Google window was closed before signing in. Press the button again.'));
        } else {
          reject(new DriveError('failed', 'The Google sign-in did not work. Press the button again.'));
        }
      },
    });
    client.requestAccessToken();
  });
}

/** Signs in to Google and checks that it is the app's own email. The request for the sign-in is made at
 *  once when Google's script is loaded: browsers only open the window for a click, and a wait in
 *  between can lose that. */
export function connect(access: DriveAccess): Promise<DriveSession> {
  const signedIn = (response: TokenResponse) => {
    const session: DriveSession = {
      token: response.access_token || '',
      expiresAt: Date.now() + (Number(response.expires_in) || 3300) * 1000,
      email: access.email,
      apiUrl: access.apiUrl,
    };
    return request(session, '/about', { fields: 'user(emailAddress)' }, undefined, [], res => res.json())
      .then((about: { user?: { emailAddress?: string } }) => {
        session.email = about.user?.emailAddress || '';
        if (!sameEmail(session.email, access.email)) {
          const was = session.email;
          revokeToken(session.token);
          throw new DriveError('account', `You signed in to Google as ${was || 'another account'}. Use ${access.email}, the email you sign in to this app with, so Drive is read with your own access.`);
        }
        current = session;
        return session;
      });
  };
  return (oauth() ? ask(access) : loadGoogle(access.scriptUrl).then(() => ask(access))).then(signedIn);
}

/** The sign-in already made, or a new one. Call it first thing in a click. */
export function ensureSession(access: DriveAccess): Promise<DriveSession> {
  const have = currentSession(access.email);
  return have ? Promise.resolve(have) : connect(access);
}

function revokeToken(token: string) {
  try {
    oauth()?.revoke(token, () => undefined);
  } catch {
    // Nothing to do: the token ends by itself within the hour.
  }
}

/** Stops this page reading Drive, and tells Google to drop the permission it gave. */
export function disconnect() {
  if (current) revokeToken(current.token);
  current = null;
}

// ---- talking to Drive --------------------------------------------------------------------------

const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>(resolve => {
    const timer = window.setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { window.clearTimeout(timer); resolve(); }, { once: true });
  });

const stopped = () => new DriveError('stopped', 'Stopped.');

function problemFor(status: number, reason: string, email: string): DriveError {
  if (status === 401) return new DriveError('expired', 'The Google sign-in has run out. Press the button again to sign in.');
  if (status === 429 || /ratelimit|quota/i.test(reason)) {
    return new DriveError('busy', 'Google Drive says there were too many requests. Wait a minute, then press the button again.');
  }
  if (/accessnotconfigured|service_disabled/i.test(reason)) {
    return new DriveError('api', 'Google Drive is not switched on for this app yet. Tell the person who set up the Google sign-in.');
  }
  if (status === 403 || status === 404) {
    return new DriveError('noaccess', `${email} cannot open this in Google Drive. Ask the owner to share it with ${email}, or check the link.`);
  }
  if (status === 400) return new DriveError('link', 'Google Drive did not understand this link.');
  return new DriveError('failed', `Google Drive answered with an error (${status}). Try again in a moment.`);
}

/** One call to Drive, with the person's token. A busy Google, or a lost connection, is tried again a few
 *  times. resourceKeys are the "id/key" pairs that older shared links need. */
async function request<T>(
  session: DriveSession, path: string, params: Record<string, string | undefined>,
  signal: AbortSignal | undefined, resourceKeys: string[], read: (res: Response) => Promise<T>,
): Promise<T> {
  const query = new URLSearchParams();
  Object.keys(params).forEach(name => {
    const value = params[name];
    if (value !== undefined) query.set(name, value);
  });
  const headers: Record<string, string> = { Authorization: `Bearer ${session.token}` };
  if (resourceKeys.length > 0) headers['X-Goog-Drive-Resource-Keys'] = resourceKeys.join(',');
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw stopped();
    let res: Response | null = null;
    let problem: DriveError | null = null;
    try {
      res = await fetch(`${session.apiUrl}${path}?${query}`, { headers, signal });
      if (res.ok) return await read(res);
    } catch {
      if (signal?.aborted) throw stopped();
      problem = new DriveError('network', 'Could not reach Google Drive. Check the internet and try again.');
    }
    // Here the connection failed, or Drive answered with an error. Only a lost connection, a busy Google
    // or a Google that is down is worth another try; the rest will not change by asking again.
    let again = problem !== null;
    if (res && !res.ok) {
      again = res.status >= 500;
      problem = again
        ? new DriveError('failed', 'Google Drive is not answering. Try again in a moment.')
        : problemFor(res.status, await reasonOf(res), session.email);
      again = again || problem.kind === 'busy';
    }
    if (!again || attempt >= RETRIES || !problem) throw problem || new DriveError('failed', 'Google Drive did not answer.');
    await pause(tuning.retryMs * 2 ** attempt, signal);
  }
}

/** Why Drive refused, as its own short words ("notFound", "rateLimitExceeded"), or "" when it said none. */
async function reasonOf(res: Response): Promise<string> {
  try {
    const body = await res.json();
    return `${body?.error?.errors?.[0]?.reason || ''} ${body?.error?.status || ''}`.trim();
  } catch {
    return '';
  }
}

// ---- finding the scans -------------------------------------------------------------------------

interface DriveItem {
  id: string; name: string; mimeType: string; size?: string; modifiedTime?: string; resourceKey?: string;
  shortcutDetails?: { targetId?: string; targetMimeType?: string; targetResourceKey?: string };
}

const ITEM_FIELDS = 'id,name,mimeType,size,modifiedTime,resourceKey,shortcutDetails(targetId,targetMimeType,targetResourceKey)';

export interface DriveScan {
  id: string;
  /** As the file will be named here (a slash in a Drive name becomes a dash). */
  name: string;
  mimeType: string;
  /** Bytes, when Drive says; the download is checked against it. */
  size: number | null;
  /** When it was last changed, in milliseconds. */
  modified: number;
  resourceKey: string;
}

/** Same as the key the Scans list gives a file (name, size, date), to leave out what is already there. */
export const scanKey = (s: DriveScan) => `${s.name}|${s.size}|${s.modified}`;

export interface Found {
  scans: DriveScan[];
  /** PDFs and photos that are in the list already. */
  already: number;
  /** Names of files that are not PDF, JPG or PNG. */
  others: string[];
  /** One sentence for each link that could not be read. */
  problems: string[];
  /** The limit for one go was reached: there are more scans than were taken. */
  cut: boolean;
}

const KIND_OF_MIME: Record<string, string> = {
  'application/vnd.google-apps.document': 'Google Doc',
  'application/vnd.google-apps.spreadsheet': 'Google Sheet',
  'application/vnd.google-apps.presentation': 'Google Slides file',
  'application/vnd.google-apps.form': 'Google Form',
};
const shownName = (item: DriveItem) => {
  const kind = KIND_OF_MIME[item.mimeType];
  return kind ? `${item.name} (${kind})` : item.name;
};

const keysOf = (item: { id: string; resourceKey?: string }) => (item.resourceKey ? [`${item.id}/${item.resourceKey}`] : []);
const TOO_MANY_FOLDERS = `Only the first ${MOST_FOLDERS} folders were opened. Put the scans in fewer folders, or paste the links of the other folders too.`;
const TOO_DEEP = `Folders more than ${MOST_DEPTH} levels down were not opened. Paste their links to get what is in them.`;

/** Looks through the links (a folder, with its folders inside it, or one file) and says which PDFs and photos
 *  are there. Nothing is downloaded yet. Scans already in the list (skip: their keys) are not taken again,
 *  so pressing the button again for a folder that grew takes only what is new. */
export async function findScans(
  session: DriveSession, targets: DriveTarget[], options: { skip?: Set<string>; signal?: AbortSignal } = {},
): Promise<Found> {
  const { skip, signal } = options;
  const found: Found = { scans: [], already: 0, others: [], problems: [], cut: false };
  const folders = new Set<string>();
  let bytes = 0;

  const addScan = (item: DriveItem, id: string, mimeType: string, resourceKey: string) => {
    const size = item.size !== undefined && item.size !== '' && Number.isFinite(Number(item.size)) ? Number(item.size) : null;
    const scan: DriveScan = {
      id, name: item.name.replace(/[\\/]/g, '-'), mimeType, size,
      modified: Date.parse(item.modifiedTime || '') || 0, resourceKey,
    };
    if (skip && skip.has(scanKey(scan))) {
      found.already += 1;
    } else if (found.scans.length >= MOST_FILES || bytes + (size || 0) > MOST_BYTES) {
      found.cut = true;
    } else {
      found.scans.push(scan);
      bytes += size || 0;
    }
  };

  // What one item is: a folder to open, a scan to take, or something else to leave out (a shortcut
  // stands for what it points to).
  const sort = (item: DriveItem, subfolders: DriveItem[]) => {
    let id = item.id;
    let mimeType = item.mimeType;
    let resourceKey = item.resourceKey || '';
    if (mimeType === SHORTCUT && item.shortcutDetails?.targetId) {
      id = item.shortcutDetails.targetId;
      mimeType = item.shortcutDetails.targetMimeType || '';
      resourceKey = item.shortcutDetails.targetResourceKey || '';
    }
    if (mimeType === FOLDER) subfolders.push({ ...item, id, mimeType, resourceKey });
    else if (SCAN_TYPES.indexOf(mimeType) !== -1) addScan(item, id, mimeType, resourceKey);
    else found.others.push(shownName(item));
  };

  const walk = async (folder: DriveItem, depth: number): Promise<void> => {
    if (folders.has(folder.id) || found.cut) return;
    if (folders.size >= MOST_FOLDERS) {
      if (!found.problems.some(p => p === TOO_MANY_FOLDERS)) found.problems.push(TOO_MANY_FOLDERS);
      return;
    }
    folders.add(folder.id);
    const subfolders: DriveItem[] = [];
    let pageToken: string | undefined;
    do {
      const page: { files?: DriveItem[]; nextPageToken?: string } = await request(session, '/files', {
        q: `'${folder.id}' in parents and trashed = false`,
        fields: `nextPageToken,files(${ITEM_FIELDS})`,
        pageSize: '1000', orderBy: 'name_natural', pageToken,
        supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
      }, signal, keysOf(folder), res => res.json());
      (page.files || []).forEach(item => sort(item, subfolders));
      pageToken = found.cut ? undefined : page.nextPageToken;
    } while (pageToken);
    if (depth >= MOST_DEPTH && subfolders.length > 0 && !found.problems.some(p => p === TOO_DEEP)) found.problems.push(TOO_DEEP);
    if (depth >= MOST_DEPTH) return;
    for (const sub of subfolders) await walk(sub, depth + 1);
  };

  for (const target of targets) {
    if (signal?.aborted) throw stopped();
    try {
      const item: DriveItem = await request(session, `/files/${target.id}`, {
        fields: ITEM_FIELDS, supportsAllDrives: 'true',
      }, signal, target.resourceKey ? [`${target.id}/${target.resourceKey}`] : [], res => res.json());
      const subfolders: DriveItem[] = [];
      sort({ ...item, resourceKey: item.resourceKey || target.resourceKey }, subfolders);
      for (const folder of subfolders) await walk(folder, 0);
    } catch (e) {
      // A link that cannot be opened is one problem among several: the other links are still read. A sign-in
      // that ran out, a busy Google or a lost connection is a problem for every link, so it ends the look.
      if (!(e instanceof DriveError) || (e.kind !== 'noaccess' && e.kind !== 'link')) throw e;
      found.problems.push(target.label ? `${target.label}: ${e.message}` : e.message);
    }
  }
  return found;
}

// ---- getting the scans -------------------------------------------------------------------------

export interface Got {
  files: File[];
  /** One sentence for each file that could not be got. */
  failed: string[];
  /** The person pressed Stop; files already got are still returned. */
  stopped: boolean;
  /** What ended the pull early (the sign-in ran out, Google was too busy), if anything did. */
  error: DriveError | null;
}

/** Downloads the scans, a few at a time, as files like any picked from the computer. A file that cannot be
 *  got is one problem; a sign-in that ran out, or a Google that is too busy, ends the pull, keeping what
 *  was got before. */
export async function downloadScans(
  session: DriveSession, scans: DriveScan[],
  options: { signal?: AbortSignal; onProgress?: (done: number, total: number, name: string) => void } = {},
): Promise<Got> {
  const { signal, onProgress } = options;
  const got: Got = { files: [], failed: [], stopped: false, error: null };
  const results: Array<File | null> = scans.map(() => null);
  let next = 0;
  let done = 0;
  let ended = false;

  const worker = async () => {
    while (!ended && !signal?.aborted) {
      const at = next++;
      if (at >= scans.length) return;
      const scan = scans[at];
      onProgress?.(done, scans.length, scan.name);
      try {
        const blob = await request(session, `/files/${scan.id}`, { alt: 'media', supportsAllDrives: 'true' }, signal,
          scan.resourceKey ? [`${scan.id}/${scan.resourceKey}`] : [], res => res.blob());
        if (scan.size !== null && blob.size !== scan.size) {
          got.failed.push(`${scan.name}: the download was cut short. Try again.`);
        } else {
          results[at] = new File([blob], scan.name, { type: scan.mimeType, lastModified: scan.modified || undefined });
        }
      } catch (e) {
        if (!(e instanceof DriveError)) {
          got.failed.push(`${scan.name}: could not be got.`);
        } else if (e.kind === 'stopped') {
          ended = true;
        } else if (e.kind === 'expired' || e.kind === 'busy' || e.kind === 'api') {
          got.error = got.error || e;
          ended = true;
        } else {
          got.failed.push(`${scan.name}: ${e.message}`);
        }
      }
      done += 1;
      onProgress?.(done, scans.length, scan.name);
    }
  };
  await Promise.all(Array.from({ length: Math.min(WORKERS, scans.length) }, worker));
  got.stopped = !!signal?.aborted;
  got.files = results.filter((f): f is File => f !== null);
  return got;
}
