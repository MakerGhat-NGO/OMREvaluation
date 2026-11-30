import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as drive from '../../lib/drive';
import { DriveAccess, DriveError, DriveScan, Found, Got, MOST_FILES } from '../../lib/drive';
import DrivePanel from './DrivePanel';

jest.mock('../../lib/drive', () => ({
  ...jest.requireActual('../../lib/drive'),
  loadGoogle: jest.fn(),
  ensureSession: jest.fn(),
  findScans: jest.fn(),
  downloadScans: jest.fn(),
  currentSession: jest.fn(),
  disconnect: jest.fn(),
}));
const mocked = (fn: unknown) => fn as jest.Mock;

const EMAIL = 'fellow@makerghat.org';
const access: DriveAccess = {
  clientId: 'client-1', email: EMAIL, scriptUrl: 'https://accounts.google.com/gsi/client', apiUrl: 'https://www.googleapis.com/drive/v3',
  standIn: false,
};
const SESSION = { token: 'tok', expiresAt: Date.now() + 3600_000, email: EMAIL, apiUrl: access.apiUrl };
const LINK = 'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz012345';

const scan = (name: string, mimeType = 'application/pdf'): DriveScan =>
  ({ id: `id-${name}`, name, mimeType, size: 3, modified: 1000, resourceKey: '' });
const found = (patch: Partial<Found> = {}): Found => ({ scans: [scan('a.pdf'), scan('b.jpg', 'image/jpeg')], already: 0, others: [], problems: [], cut: false, ...patch });
const got = (names: string[], patch: Partial<Got> = {}): Got =>
  ({ files: names.map(n => new File(['abc'], n)), failed: [], stopped: false, error: null, ...patch });

beforeEach(() => {
  mocked(drive.loadGoogle).mockResolvedValue(undefined);
  mocked(drive.currentSession).mockReturnValue(null);
  mocked(drive.ensureSession).mockResolvedValue(SESSION);
  mocked(drive.findScans).mockResolvedValue(found());
  mocked(drive.downloadScans).mockResolvedValue(got(['a.pdf', 'b.jpg']));
});

function renderPanel(props: Partial<{ haveKeys: Set<string>; locked: boolean; access: DriveAccess }> = {}) {
  const onFiles = jest.fn();
  const onClose = jest.fn();
  const view = render(<DrivePanel access={props.access || access} haveKeys={props.haveKeys || new Set()} locked={!!props.locked} onFiles={onFiles} onClose={onClose} />);
  return { onFiles, onClose, ...view };
}

const paste = (text: string) => fireEvent.change(screen.getByLabelText('Google Drive links'), { target: { value: text } });
const press = () => fireEvent.click(screen.getByRole('button', { name: 'Get the scans' }));

test('says what to paste and whose Google account to use, and fetches Google\'s script while the person pastes', () => {
  renderPanel();
  expect(screen.getByRole('group', { name: 'Get from Google Drive' })).toBeInTheDocument();
  expect(screen.getByText(EMAIL)).toBeInTheDocument();
  expect(drive.loadGoogle).toHaveBeenCalledWith(access.scriptUrl);
  expect(screen.getByLabelText('Google Drive links')).toHaveFocus();
  // Nothing to get until there is something pasted.
  expect(screen.getByRole('button', { name: 'Get the scans' })).toBeDisabled();
  paste(LINK);
  expect(screen.getByRole('button', { name: 'Get the scans' })).toBeEnabled();
});

test('gets the scans of a pasted folder into the list, and says what was left out', async () => {
  mocked(drive.findScans).mockResolvedValue(found({ others: ['notes.txt'], already: 1 }));
  const { onFiles } = renderPanel({ haveKeys: new Set(['old|1|2']) });
  paste(LINK);
  press();
  expect(await screen.findByText(/^Got 2 files from Google Drive\./)).toBeInTheDocument();
  expect(drive.ensureSession).toHaveBeenCalledWith(access);
  const [, targets, options] = mocked(drive.findScans).mock.calls[0];
  expect(targets).toEqual([expect.objectContaining({ id: '1AbCdEfGhIjKlMnOpQrStUvWxYz012345' })]);
  expect(options.skip).toEqual(new Set(['old|1|2']));      // what is in the list is not taken again
  expect(onFiles).toHaveBeenCalledTimes(1);
  expect(onFiles.mock.calls[0][0].map((f: File) => f.name)).toEqual(['a.pdf', 'b.jpg']);
  const note = screen.getByRole('status');
  expect(within(note).getByText('1 file was in the list already.')).toBeInTheDocument();
  expect(within(note).getByText('Left out 1 file that is not PDF, JPG or PNG: notes.txt.')).toBeInTheDocument();
  expect(screen.getByLabelText('Google Drive links')).toHaveValue('');
  expect(screen.getByText(`Signed in to Google as ${EMAIL}.`)).toBeInTheDocument();
});

test('shows how far it is, and Stop keeps what was got', async () => {
  mocked(drive.downloadScans).mockImplementation((_session, _scans, options) => new Promise<Got>(resolve => {
    options.onProgress(1, 3, 'b.jpg');
    options.signal.addEventListener('abort', () => resolve(got(['a.pdf'], { stopped: true })));
  }));
  const { onFiles } = renderPanel();
  paste(LINK);
  press();
  expect(await screen.findByText('Getting the scans… 1 of 3')).toBeInTheDocument();
  expect(screen.getByRole('progressbar', { name: 'Scans got from Google Drive' })).toHaveAttribute('aria-valuenow', '1');
  expect(screen.getByText('Now: b.jpg')).toBeInTheDocument();
  // While it works the box and the buttons wait, and the window cannot be closed under it.
  expect(screen.getByLabelText('Google Drive links')).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Get the scans' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Close Google Drive' })).toBeDisabled();

  fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  expect(await screen.findByText('Stopped. Got 1 file from Google Drive.')).toBeInTheDocument();
  expect(onFiles).toHaveBeenCalledWith([expect.objectContaining({ name: 'a.pdf' })]);
  // What was not got is got by pressing again, so the link stays.
  expect(screen.getByLabelText('Google Drive links')).toHaveValue(LINK);
  expect(screen.getByRole('button', { name: 'Get the scans' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
});

test('says it while Google\'s window is open', async () => {
  let signedIn!: (value: typeof SESSION) => void;
  mocked(drive.ensureSession).mockReturnValue(new Promise(resolve => { signedIn = resolve; }));
  renderPanel();
  paste(LINK);
  press();
  expect(await screen.findByText('Signing in to Google… A small window may open.')).toBeInTheDocument();
  signedIn(SESSION);
  expect(await screen.findByText(/^Got 2 files/)).toBeInTheDocument();
});

test('a wrong Google account, a closed window and the like are said in words, and nothing is added', async () => {
  mocked(drive.ensureSession).mockRejectedValue(new DriveError('account', 'You signed in to Google as other@gmail.com. Use fellow@makerghat.org.'));
  const { onFiles } = renderPanel();
  paste(LINK);
  press();
  expect(await screen.findByRole('alert')).toHaveTextContent('You signed in to Google as other@gmail.com. Use fellow@makerghat.org.');
  expect(onFiles).not.toHaveBeenCalled();
  expect(drive.findScans).not.toHaveBeenCalled();
  // The links stay, so one more press is all it takes.
  expect(screen.getByLabelText('Google Drive links')).toHaveValue(LINK);
  expect(screen.getByRole('button', { name: 'Get the scans' })).toBeEnabled();
});

test('something unexpected still ends in a sentence, not a blank screen', async () => {
  mocked(drive.findScans).mockRejectedValue(new Error('boom'));
  renderPanel();
  paste(LINK);
  press();
  expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong while getting the scans. Try again.');
});

test('text with no usable link is said at once, and Google is not asked', () => {
  renderPanel();
  paste('hello there');
  press();
  expect(screen.getByRole('status')).toHaveTextContent('Paste the link of a folder, or of a file, from Google Drive first.');
  paste('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit');
  press();
  expect(screen.getByRole('status')).toHaveTextContent('is a Google Sheet. Only PDF, JPG and PNG files can be used.');
  expect(drive.ensureSession).not.toHaveBeenCalled();
});

test('a link that gives nothing new says why', async () => {
  mocked(drive.findScans).mockResolvedValueOnce(found({ scans: [], already: 2 }));
  renderPanel();
  paste(LINK);
  press();
  expect(await screen.findByText('Everything in this link is in the list already.')).toBeInTheDocument();
  expect(drive.downloadScans).not.toHaveBeenCalled();

  mocked(drive.findScans).mockResolvedValueOnce(found({ scans: [], others: ['notes.txt', 'Attendance (Google Sheet)'] }));
  press();
  expect(await screen.findByText('There are no PDF, JPG or PNG files in this link. It has: notes.txt, Attendance (Google Sheet).')).toBeInTheDocument();

  mocked(drive.findScans).mockResolvedValueOnce(found({ scans: [] }));
  press();
  expect(await screen.findByText('There is nothing in this link.')).toBeInTheDocument();
});

test('a pull that hit its limit says to press again; files that could not be got are named', async () => {
  mocked(drive.findScans).mockResolvedValue(found({ cut: true, problems: ['link to x: no access.'] }));
  mocked(drive.downloadScans).mockResolvedValue(got(['a.pdf'], { failed: ['b.jpg: the download was cut short. Try again.'] }));
  renderPanel();
  paste(LINK);
  press();
  expect(await screen.findByText(`That is the most for one go (${MOST_FILES} files). Press the button again to get the rest.`)).toBeInTheDocument();
  expect(screen.getByText('b.jpg: the download was cut short. Try again.')).toBeInTheDocument();
  expect(screen.getByText('link to x: no access.')).toBeInTheDocument();
  // "Press the button again" can be done: the link is still there and the button is ready.
  expect(screen.getByLabelText('Google Drive links')).toHaveValue(LINK);
  expect(screen.getByRole('button', { name: 'Get the scans' })).toBeEnabled();
});

test('a pull that hit the limit alone, or lost one file, keeps the link too', async () => {
  mocked(drive.findScans).mockResolvedValue(found({ cut: true }));
  renderPanel();
  paste(LINK);
  press();
  expect(await screen.findByText(/^That is the most for one go/)).toBeInTheDocument();
  expect(screen.getByLabelText('Google Drive links')).toHaveValue(LINK);
  expect(screen.getByRole('button', { name: 'Get the scans' })).toBeEnabled();

  mocked(drive.findScans).mockResolvedValue(found());
  mocked(drive.downloadScans).mockResolvedValue(got(['a.pdf'], { failed: ['b.jpg: could not be got.'] }));
  press();
  expect(await screen.findByText('b.jpg: could not be got.')).toBeInTheDocument();
  expect(screen.getByLabelText('Google Drive links')).toHaveValue(LINK);
});

test('a link among several that cannot be read keeps all the links, so it can be fixed', async () => {
  renderPanel();
  paste(`${LINK}\nhttps://example.com/x`);
  press();
  expect(await screen.findByText(/^Got 2 files from Google Drive\./)).toBeInTheDocument();
  expect(screen.getByText('Link 2 is not a Google Drive link.')).toBeInTheDocument();
  expect(screen.getByLabelText('Google Drive links')).toHaveValue(`${LINK}\nhttps://example.com/x`);
});

test('problems with several links are listed in the order the links were pasted', async () => {
  mocked(drive.findScans).mockResolvedValue(found({ problems: ['Link 2: no access.', 'Only the first 40 folders were opened.'] }));
  renderPanel();
  paste(`${LINK}\nhttps://drive.google.com/drive/folders/1ZyXwVuTsRqPoNmLkJiHgFeDcBa987654\nhttps://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit`);
  press();
  const items = await screen.findAllByRole('listitem');
  expect(items.map(li => li.textContent).filter(text => /^Link|^Only/.test(text || ''))).toEqual([
    'Link 2: no access.',
    'Link 3 is a Google Doc. Only PDF, JPG and PNG files can be used.',
    'Only the first 40 folders were opened.',
  ]);
});

test('a stand-in for Google says so, so real links are not tried on it', () => {
  renderPanel();
  expect(screen.queryByText(/stand-in/i)).not.toBeInTheDocument();
  renderPanel({ access: { ...access, standIn: true, scriptUrl: 'http://localhost:8790/gsi/client', apiUrl: 'http://localhost:8790/drive/v3' } });
  expect(screen.getByText('A stand-in for Google, for trying this on a computer.')).toBeInTheDocument();
  expect(screen.getByText(/Only the made-up folders from http:\/\/localhost:8790 open here\. Real Drive links do not\./)).toBeInTheDocument();
});

test('a sign-in that ran out midway keeps what was got and says so', async () => {
  mocked(drive.downloadScans).mockResolvedValue(got(['a.pdf'], { error: new DriveError('expired', 'The Google sign-in has run out. Press the button again to sign in.') }));
  const { onFiles } = renderPanel();
  paste(LINK);
  press();
  expect(await screen.findByText('The Google sign-in has run out. Press the button again to sign in.')).toBeInTheDocument();
  expect(onFiles).toHaveBeenCalledTimes(1);
});

test('Google\'s script that cannot be loaded is said when the panel opens', async () => {
  mocked(drive.loadGoogle).mockRejectedValue(new DriveError('script', 'The Google sign-in could not be loaded. Check the internet.'));
  renderPanel();
  expect(await screen.findByRole('alert')).toHaveTextContent('The Google sign-in could not be loaded. Check the internet.');
});

test('someone already signed in is shown as that, and can sign out', () => {
  mocked(drive.currentSession).mockReturnValue(SESSION);
  renderPanel();
  expect(screen.getByText(`Signed in to Google as ${EMAIL}.`)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Sign out of Google here' }));
  expect(drive.disconnect).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(`Signed in to Google as ${EMAIL}.`)).not.toBeInTheDocument();
  expect(screen.getByText('Signed out of Google Drive on this page.')).toBeInTheDocument();
});

test('closing the panel, and leaving while it works, ends the pull', async () => {
  const first = renderPanel();
  fireEvent.click(screen.getByRole('button', { name: 'Close Google Drive' }));
  expect(first.onClose).toHaveBeenCalledTimes(1);
  first.unmount();

  let stopped = false;
  mocked(drive.downloadScans).mockImplementation((_session, _scans, options) => new Promise<Got>(resolve => {
    options.signal.addEventListener('abort', () => { stopped = true; resolve(got([], { stopped: true })); });
  }));
  const second = renderPanel();
  paste(LINK);
  press();
  await waitFor(() => expect(drive.downloadScans).toHaveBeenCalled());
  second.unmount();
  expect(stopped).toBe(true);
  expect(second.onFiles).not.toHaveBeenCalled();   // nobody is there to hand the files to
});

test('when checking starts the pull stops', async () => {
  let stopped = false;
  mocked(drive.downloadScans).mockImplementation((_session, _scans, options) => new Promise<Got>(resolve => {
    options.signal.addEventListener('abort', () => { stopped = true; resolve(got([], { stopped: true })); });
  }));
  const onFiles = jest.fn();
  const { rerender } = render(<DrivePanel access={access} haveKeys={new Set()} locked={false} onFiles={onFiles} onClose={jest.fn()} />);
  paste(LINK);
  press();
  await waitFor(() => expect(drive.downloadScans).toHaveBeenCalled());
  rerender(<DrivePanel access={access} haveKeys={new Set()} locked onFiles={onFiles} onClose={jest.fn()} />);
  await waitFor(() => expect(stopped).toBe(true));
});
