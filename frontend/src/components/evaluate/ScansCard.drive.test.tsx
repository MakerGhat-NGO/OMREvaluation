// The Scans card with Get from Google Drive: the button is there only when Drive is set up, and what the
// panel gets lands in the same list as files chosen from the computer.
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import * as drive from '../../lib/drive';
import { DriveAccess, Found, Got } from '../../lib/drive';
import { countPages } from '../../lib/pages';
import { ToastProvider } from '../Toast';
import ScansCard from './ScansCard';
import { getSession, updateSession, useSession } from './session';

jest.mock('../../lib/pages', () => ({
  isSupported: (f: File) => /\.(pdf|jpe?g|png)$/i.test(f.name),
  countPages: jest.fn(),
  pagesOf: jest.fn(),
}));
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
const LINK = 'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz012345';
const BUTTON = 'Get from Google Drive';

/** The screen's own list, as the Check page keeps it. */
function Card({ drive: setup }: { drive?: DriveAccess | null }) {
  const { files, run } = useSession();
  return <ScansCard files={files} locked={!!run} finished={false} drive={setup} />;
}
const renderCard = (setup?: DriveAccess | null) => render(<ToastProvider><Card drive={setup} /></ToastProvider>);

const found = (names: string[]): Found => ({
  scans: names.map(name => ({ id: name, name, mimeType: 'application/pdf', size: 3, modified: 1000, resourceKey: '' })),
  already: 0, others: [], problems: [], cut: false,
});
const got = (names: string[]): Got =>
  ({ files: names.map(n => new File(['abc'], n, { lastModified: 1000 })), failed: [], stopped: false, error: null });

beforeEach(() => {
  updateSession({ files: [], run: null, startError: '' });
  (countPages as jest.Mock).mockResolvedValue(3);
  mocked(drive.loadGoogle).mockResolvedValue(undefined);
  mocked(drive.currentSession).mockReturnValue(null);
  mocked(drive.ensureSession).mockResolvedValue({ token: 't', expiresAt: Date.now() + 3600_000, email: EMAIL, apiUrl: access.apiUrl });
});

test('there is no Drive button until Drive is set up', () => {
  renderCard();
  expect(screen.getByRole('button', { name: 'Choose PDF or photos' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: BUTTON })).not.toBeInTheDocument();
  expect(drive.loadGoogle).not.toHaveBeenCalled();   // pages that never use Drive never contact Google
});

test('the Drive button opens and closes the panel, and Google is not contacted before it is opened', () => {
  renderCard(access);
  expect(drive.loadGoogle).not.toHaveBeenCalled();
  const button = screen.getByRole('button', { name: BUTTON });
  expect(button).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('group', { name: BUTTON })).not.toBeInTheDocument();

  fireEvent.click(button);
  expect(button).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByRole('group', { name: BUTTON })).toBeInTheDocument();
  expect(drive.loadGoogle).toHaveBeenCalledWith(access.scriptUrl);

  fireEvent.click(screen.getByRole('button', { name: 'Close Google Drive' }));
  expect(screen.queryByRole('group', { name: BUTTON })).not.toBeInTheDocument();
});

test('what comes from Drive is in the list like any file, and a second pull leaves out what is there', async () => {
  mocked(drive.findScans).mockResolvedValue(found(['class7.pdf', 'scan 1.jpg']));
  mocked(drive.downloadScans).mockResolvedValue(got(['class7.pdf', 'scan 1.jpg']));
  renderCard(access);
  fireEvent.click(screen.getByRole('button', { name: BUTTON }));
  fireEvent.change(screen.getByLabelText('Google Drive links'), { target: { value: LINK } });
  fireEvent.click(screen.getByRole('button', { name: 'Get the scans' }));

  expect(await screen.findByText('Added 2 files')).toBeInTheDocument();
  const list = screen.getByRole('list', { name: 'Chosen files' });
  expect(within(list).getByText('class7.pdf')).toBeInTheDocument();
  expect(within(list).getByText('scan 1.jpg')).toBeInTheDocument();
  expect(await within(list).findByText('3 pages')).toBeInTheDocument();     // the page count is made as for any PDF
  expect(within(list).getByText('1 photo')).toBeInTheDocument();
  expect(screen.getByText('2 files · 4 sheets')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Remove class7.pdf' })).toBeInTheDocument();

  // Pressing it again for the same link asks Drive to leave out what the list has.
  mocked(drive.findScans).mockResolvedValue({ ...found([]), already: 2 });
  fireEvent.change(screen.getByLabelText('Google Drive links'), { target: { value: LINK } });
  fireEvent.click(screen.getByRole('button', { name: 'Get the scans' }));
  expect(await screen.findByText('Everything in this link is in the list already.')).toBeInTheDocument();
  const skip: Set<string> = mocked(drive.findScans).mock.calls[1][2].skip;
  expect(Array.from(skip).sort()).toEqual(getSession().files.map(f => f.key).sort());
  expect(skip.has('class7.pdf|3|1000')).toBe(true);
  expect(getSession().files).toHaveLength(2);
});

test('once checking has started the panel is gone and the button waits', () => {
  renderCard(access);
  fireEvent.click(screen.getByRole('button', { name: BUTTON }));
  expect(screen.getByRole('group', { name: BUTTON })).toBeInTheDocument();
  act(() => {
    updateSession({ run: { phase: 'checking', batchId: 'b1', total: 1, done: 0, fine: 0, check: 0, bad: 0, now: '', problems: [] } });
  });
  expect(screen.queryByRole('group', { name: BUTTON })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: BUTTON })).toBeDisabled();
});
