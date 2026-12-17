// IGNITE on the Check page: a batch is one school's, so the box is the school. Against a fake API; every name is made up.
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { api, Batch, Me, Sheet, State, Test } from '../../lib/api';
import { NO_DETAILS } from '../../lib/ignite';
import { countPages, pagesOf } from '../../lib/pages';
import EvaluatePage from '../../pages/EvaluatePage';
import { ToastProvider } from '../Toast';
import { getSession, NEW_BATCH, updateSession } from './session';

jest.mock('../../lib/pages', () => ({
  isSupported: (f: File) => /\.(pdf|jpe?g|png)$/i.test(f.name),
  countPages: jest.fn(),
  pagesOf: jest.fn(),
}));
jest.mock('../../lib/api', () => ({
  ...jest.requireActual('../../lib/api'),
  api: { get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), del: jest.fn(), upload: jest.fn() },
}));

const me: Me = {
  signed_in: true,
  user: { id: 'u1', email: 'teacher@example.org', name: 'Teacher', role: 'teacher', status: 'approved', created_at: '', approved_by: null },
  sheet: { question_count: 50, field_labels: [] },
  features: { ignite: true },
};
const endline: Test = {
  id: 't1', name: 'Endline Oct 2026 · Class 7', question_count: 50, options: 'ABCD', marks_correct: 1, marks_incorrect: 0,
  marks_unmarked: 0, answer_key: { q1: 'A' }, created_by: 'teacher@example.org', created_at: '', archived: false,
};
const maharashtra: State = { id: 's1', name: 'Maharashtra', created_by: 'teacher@example.org', created_at: '' };
const okSheet = (source: string): Sheet => ({
  id: `${source}-1`, batch_id: 'b9', source_name: source, page_no: 1, status: 'ok', error_reason: '', fields: {}, answers: {},
  score: 10, needs_review: false, review_reason: '', has_checked_image: true, created_at: '', created_by: '',
});
const madeBatch = (id: string, name: string, over: Partial<Batch> = {}): Batch => ({
  id, test_id: 't1', test_name: endline.name, state_id: 's1', state_name: 'Maharashtra', name, created_by: 'teacher@example.org',
  created_at: '', finished_at: null, status: 'finished', sheet_count: 0, read_count: 0, review_count: 0, error_count: 0,
  average_score: null, max_score: 1, ...over,
});
const schoolBatch = (id: string, school: string, over: Partial<Batch> = {}) =>
  madeBatch(id, school, { school, schools: [school], district: 'Nashik', block: 'Malegaon', ...over });

let batchesOnServer: Batch[];

beforeAll(() => {
  window.matchMedia = (() => ({ matches: false })) as unknown as typeof window.matchMedia;
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  Element.prototype.scrollIntoView = () => undefined;
});

beforeEach(() => {
  batchesOnServer = [
    schoolBatch('b1', 'ZPPS Sunderpur', { sheet_count: 3 }),
    schoolBatch('b2', 'Hill School', { block: 'Dindori' }),
    schoolBatch('b3', 'Hill School', { block: 'Yeola', submitted_at: '2026-11-02T10:00:00Z' }),
  ];
  updateSession({
    testId: 't1', stateId: 's1', batchId: '', newBatchName: '', files: [], run: null, startError: '', details: NO_DETAILS,
    sendDetails: false,
  });
  (api.get as jest.Mock).mockImplementation(async (url: string) => {
    if (url === '/api/tests') return [endline];
    if (url === '/api/states') return [maharashtra];
    if (url === '/api/places') return { places: [], grades: [] };
    if (url === '/api/batches?test_id=t1&state_id=s1') return batchesOnServer;
    return [];
  });
  (countPages as jest.Mock).mockResolvedValue(1);
});

const renderScreen = () =>
  render(
    <MemoryRouter initialEntries={['/evaluate']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <ToastProvider>
        <EvaluatePage me={me} />
      </ToastProvider>
    </MemoryRouter>,
  );

const pick = (container: HTMLElement, files: File[]) => {
  // The picker is a hidden <input type="file"> that a button opens, so there is no role or label to find it by.
  // eslint-disable-next-line testing-library/no-node-access
  const input = container.querySelector('input[type="file"][accept^=".pdf"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files } });
};

const schoolsList = () => screen.queryByRole('combobox', { name: /Schools at this session/ });

/** Opens the school box's list and takes the choice that has this name. */
const choose = async (label: string) => {
  fireEvent.click(await screen.findByLabelText('School'));
  fireEvent.click(screen.getByRole('option', { name: label }));
};

/** Types a school that is not in the list into the school box and takes the highlighted "Add" row. */
const addSchool = (name: string) => {
  fireEvent.change(screen.getByLabelText('School'), { target: { value: name } });
  fireEvent.click(screen.getByRole('option', { name: /as a new school$/ }));
};

test('the box is the school: the list names each school and its block, and a submitted one cannot be taken', async () => {
  renderScreen();
  const box = await screen.findByLabelText('School');
  expect(screen.queryByLabelText('Batch')).toBeNull();
  // No "New" buttons: a new school or state is typed into its own box.
  expect(screen.queryByRole('button', { name: /^New/ })).toBeNull();
  expect(screen.getByText('Choose the school these sheets are from, or type its name to add it. More sheets can be added at any time.')).toBeInTheDocument();
  expect(box).toHaveAttribute('placeholder', 'Choose or type a school');
  fireEvent.click(box);
  expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual([
    'ZPPS Sunderpur · Malegaon (3 sheets)', 'Hill School · Dindori', 'Hill School · Yeola (submitted)',
  ]);
  expect(screen.getByRole('option', { name: 'Hill School · Yeola (submitted)' })).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(screen.getByRole('option', { name: 'ZPPS Sunderpur · Malegaon (3 sheets)' }));
  expect(screen.getByText('3 sheets from this school so far. These sheets are added to them.')).toBeInTheDocument();
});

test('one card, in order: the answer key, state, district, block, school, grade and day; no cluster, no list of schools', async () => {
  renderScreen();
  const school = await screen.findByLabelText('School');
  // The card has no role or label of its own: it is found from a box in it.
  // eslint-disable-next-line testing-library/no-node-access
  const card = school.closest('.card') as HTMLElement;
  expect(screen.queryByText('Which test?')).toBeNull();
  const boxes = ['Select the answer key for this school', 'State', 'District (needed)', 'Block (needed)', 'School', 'Grade']
    .map(name => within(card).getByLabelText(name));
  // Each box comes after the one before it on the page.
  boxes.slice(1).forEach((box, i) => {
    expect(boxes[i].compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  expect(within(card).getByText('Date of the test')).toBeInTheDocument();
  expect(screen.queryByLabelText(/^Cluster/)).toBeNull();
  expect(schoolsList()).toBeNull();
  // There is no second card with a heading of its own.
  expect(screen.queryByRole('heading', { name: 'Where the test was taken' })).toBeNull();
});

test('the district and block typed narrow the list of schools; one with no place yet stays, Devla is Deola', async () => {
  batchesOnServer = [
    schoolBatch('b1', 'ZPPS Sunderpur', { sheet_count: 3 }),                    // Nashik, Malegaon
    schoolBatch('b2', 'Hill School', { block: 'Dindori' }),
    schoolBatch('b3', 'Mango School', { block: 'Devla' }),
    madeBatch('b4', 'Lotus Primary School', { schools: ['Lotus Primary School'], school: '' }),   // no place yet
  ];
  (api.get as jest.Mock).mockImplementation(async (url: string) => {
    if (url === '/api/tests') return [endline];
    if (url === '/api/states') return [maharashtra];
    if (url === '/api/places') return { places: [], grades: [], block_names: { devla: 'Deola' } };
    if (url === '/api/batches?test_id=t1&state_id=s1') return batchesOnServer;
    return [];
  });
  renderScreen();
  const options = async () => {
    fireEvent.click(await screen.findByLabelText('School'));
    const names = screen.getAllByRole('option').map(o => o.textContent);
    fireEvent.keyDown(screen.getByLabelText('School'), { key: 'Escape' });
    return names;
  };
  expect(await options()).toHaveLength(4);
  fireEvent.change(screen.getByLabelText(/^District/), { target: { value: ' nashik ' } });
  fireEvent.change(screen.getByLabelText(/^Block/), { target: { value: 'Deola' } });
  expect(await options()).toEqual(['Mango School · Devla', 'Lotus Primary School']);
  expect(screen.getByText(/Only schools of Deola, nashik are listed\./)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText(/^Block/), { target: { value: 'Yeola' } });
  expect(await options()).toEqual(['Lotus Primary School']);

  // The older school with no place keeps the district and block typed above it.
  await choose('Lotus Primary School');
  expect(screen.getByLabelText(/^District/)).toHaveValue(' nashik ');
  expect(screen.getByLabelText(/^Block/)).toHaveValue('Yeola');
  // The school chosen stays listed when the block is then corrected.
  fireEvent.change(screen.getByLabelText(/^Block/), { target: { value: 'Satana' } });
  expect(screen.getByLabelText('School')).toHaveValue('Lotus Primary School');
});

test('an older batch with no school typed is listed by its name', async () => {
  batchesOnServer = [madeBatch('b1', 'Lotus Primary School', { schools: [], school: '' })];
  renderScreen();
  fireEvent.click(await screen.findByLabelText('School'));
  expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual(['Lotus Primary School']);
});

test('a school added here makes a batch named after it, and the school is not asked for again', async () => {
  (pagesOf as jest.Mock).mockImplementation(async function* fakePages(files: File[]) {
    yield { blob: new Blob(['jpg']), sourceName: files[0].name, pageNo: 1 };
  });
  (api.post as jest.Mock).mockImplementation(async (url: string) => (url === '/api/batches' ? { id: 'b9' } : {}));
  (api.upload as jest.Mock).mockImplementation(async (url: string, form: FormData) => [okSheet(String(form.get('source_name')))]);
  const { container } = renderScreen();
  await screen.findByLabelText('School');
  await screen.findByText(/^Choose the school/);   // the schools have loaded
  addSchool("  ZPPS   Kesarwadi ");
  expect(screen.getByLabelText('School')).toHaveValue('ZPPS Kesarwadi');
  expect(screen.getByText('New school: “ZPPS Kesarwadi” is added when checking starts.')).toBeInTheDocument();
  // The school is the one just added: the form has no second list of schools to fill in.
  expect(schoolsList()).toBeNull();
  expect(getSession().details.schools).toEqual(['ZPPS Kesarwadi']);

  fireEvent.change(screen.getByLabelText(/^District/), { target: { value: 'Nashik' } });
  fireEvent.change(screen.getByLabelText(/^Block/), { target: { value: 'Malegaon' } });
  pick(container, [new File(['jpg'], 'IMG_1.jpg')]);
  fireEvent.click(await screen.findByRole('button', { name: 'Check 1 sheet' }));
  expect(await screen.findByRole('heading', { name: 'Finished: 1 sheet checked' })).toBeInTheDocument();
  expect(api.post).toHaveBeenCalledWith('/api/batches', {
    test_id: 't1', state_id: 's1', name: 'ZPPS Kesarwadi', district: 'Nashik', block: 'Malegaon', cluster: '', grade: '',
    assessed_on: '', schools: ['ZPPS Kesarwadi'], division: '',
  });
});

test('the place follows the school chosen, another school shows its own, and the list of schools is never asked for', async () => {
  batchesOnServer = [
    schoolBatch('b1', 'ZPPS Sunderpur', { sheet_count: 3, grade: '7' }),
    madeBatch('b2', 'Batch 1', { schools: [], school: '', district: 'Nashik', block: 'Yeola' }),
    schoolBatch('b3', 'Hill School', { schools: ['Hill School', 'Hidden High'], school: 'Hill School, Hidden High', block: 'Dindori' }),
  ];
  renderScreen();
  expect(await screen.findByLabelText('School')).toBeInTheDocument();

  await choose('ZPPS Sunderpur · Malegaon (3 sheets)');
  expect(screen.getByLabelText(/^Block/)).toHaveValue('Malegaon');
  expect(screen.getByLabelText('Grade')).toHaveValue('7');

  // The list follows the block: a school of another block shows once that block is typed. Taking it gives
  // its own details, whole (its grade is blank).
  expect(screen.queryByRole('option', { name: 'Batch 1 · Yeola' })).toBeNull();
  fireEvent.change(screen.getByLabelText(/^Block/), { target: { value: 'Yeola' } });
  await choose('Batch 1 · Yeola');
  expect(screen.getByLabelText(/^Block/)).toHaveValue('Yeola');
  expect(screen.getByLabelText('Grade')).toHaveValue('');
  expect(schoolsList()).toBeNull();

  fireEvent.change(screen.getByLabelText(/^Block/), { target: { value: 'Dindori' } });
  await choose('Hill School and Hidden High · Dindori');
  expect(schoolsList()).toBeNull();
  expect(getSession().details.schools).toEqual(['Hill School', 'Hidden High']);

  // Leaving a batch of the list for a new school drops that batch's place: it is not meant for the new one.
  addSchool('Mango School');
  expect(screen.getByLabelText(/^Block/)).toHaveValue('');
  expect(screen.getByLabelText(/^District/)).toHaveValue('');
  expect(getSession().details.schools).toEqual(['Mango School']);
});

test('place typed before the school is kept when the school is added', async () => {
  renderScreen();
  await screen.findByLabelText('School');
  fireEvent.change(screen.getByLabelText(/^District/), { target: { value: 'Nashik' } });
  addSchool('Mango School');
  expect(screen.getByLabelText(/^District/)).toHaveValue('Nashik');
  expect(getSession().details.schools).toEqual(['Mango School']);
});

test('the file names say one school: it is offered as the school; two schools are not offered', async () => {
  const first = renderScreen();
  await screen.findByLabelText('School');
  pick(first.container, [new File(['pdf'], 'Asha_G7_ZPPS Sunderpur_Malegaon.pdf'), new File(['pdf'], 'Ravi_G7_ZPPS Sunderpur_Malegaon.pdf')]);
  expect(await screen.findByText('The file names say: school ZPPS Sunderpur, block Malegaon, grade 7.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Use these' }));
  // The school is already in the list for that block: it is taken from the list, not made again.
  expect(screen.getByLabelText('School')).toHaveValue('ZPPS Sunderpur');
  expect(getSession().batchId).toBe('b1');
  expect(screen.getByLabelText(/^Block/)).toHaveValue('Malegaon');
  expect(screen.getByLabelText('Grade')).toHaveValue('7');
  expect(getSession().details.schools).toEqual(['ZPPS Sunderpur']);
  // The school is chosen now: the names no longer offer it.
  expect(screen.queryByText(/The file names say/)).toBeNull();
  first.unmount();

  updateSession({ files: [], batchId: '', details: NO_DETAILS });
  const second = renderScreen();
  await screen.findByLabelText('School');
  pick(second.container, [new File(['pdf'], 'Asha_G7_ZPPS Sunderpur_Malegaon.pdf'), new File(['pdf'], 'Ravi_G7_Hill School_Malegaon.pdf')]);
  expect(await screen.findByText('The file names say: block Malegaon, grade 7.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Use these' }));
  expect(screen.getByLabelText('School')).toHaveValue('');
});

test('a school typed another way is the one listed; a near spelling is offered; leaving with a new name adds it', async () => {
  renderScreen();
  const box = await screen.findByLabelText('School');
  await screen.findByText(/^Choose the school/);   // the schools have loaded
  // One letter off: "Did you mean" offers the school, and the new name can still be added.
  fireEvent.change(box, { target: { value: 'Hil School' } });
  expect(screen.getByText('Did you mean')).toBeInTheDocument();
  expect(screen.getByRole('option', { name: 'Hill School · Dindori' })).toBeInTheDocument();
  expect(screen.getByRole('option', { name: 'Add “Hil School” as a new school' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('option', { name: 'Hill School · Dindori' }));
  expect(getSession().batchId).toBe('b2');

  // Capitals, spaces and dots do not count: Enter takes the school of the list, spelt its way.
  fireEvent.change(box, { target: { value: 'hill.  SCHOOL' } });
  fireEvent.keyDown(box, { key: 'Enter' });
  expect(box).toHaveValue('Hill School');
  expect(getSession().batchId).toBe('b2');

  // A new name, then leaving the box: it is the new school, said in a highlight under the box.
  fireEvent.change(box, { target: { value: 'Mango School' } });
  fireEvent.blur(box);
  expect(getSession().batchId).toBe(NEW_BATCH);
  expect(getSession().newBatchName).toBe('Mango School');
  expect(screen.getByText('New school: “Mango School” is added when checking starts.')).toBeInTheDocument();

  // Escape puts the chosen name back.
  fireEvent.change(box, { target: { value: 'Something else' } });
  fireEvent.keyDown(box, { key: 'Escape' });
  expect(box).toHaveValue('Mango School');
});

test('a state is picked or typed in one box; a new one is saved only when "Add" is taken', async () => {
  (api.post as jest.Mock).mockImplementation(async (url: string, body: { name: string }) =>
    (url === '/api/states' ? { id: 's2', name: body.name, created_by: '', created_at: '' } : {}));
  renderScreen();
  await screen.findByLabelText('School');
  const state = screen.getByLabelText('State');
  expect(state).toHaveValue('Maharashtra');
  // Leaving the box with a name not in the list does not save it: the chosen state comes back.
  fireEvent.change(state, { target: { value: 'Goa' } });
  fireEvent.blur(state);
  expect(state).toHaveValue('Maharashtra');
  expect(api.post).not.toHaveBeenCalled();

  fireEvent.change(state, { target: { value: ' maharashtra' } });
  expect(screen.queryByRole('option', { name: /as a new state$/ })).toBeNull();
  fireEvent.change(state, { target: { value: '  Goa ' } });
  fireEvent.click(screen.getByRole('option', { name: 'Add “Goa” as a new state' }));
  expect(api.post).toHaveBeenCalledWith('/api/states', { name: 'Goa' });
  expect(await screen.findByDisplayValue('Goa')).toBe(state);
  expect(getSession().stateId).toBe('s2');
});

test('a district or block not in the list is said to be new; one spelt another way becomes the listed one', async () => {
  (api.get as jest.Mock).mockImplementation(async (url: string) => {
    if (url === '/api/tests') return [endline];
    if (url === '/api/states') return [maharashtra];
    if (url === '/api/places') {
      return {
        places: [{ state_id: 's1', district: 'Nashik', block: 'Deola', school: '', status: '' }], grades: [],
        block_names: { devla: 'Deola' },
      };
    }
    if (url === '/api/batches?test_id=t1&state_id=s1') return batchesOnServer;
    return [];
  });
  renderScreen();
  await screen.findByLabelText('School');
  const district = screen.getByLabelText(/^District/);
  const block = screen.getByLabelText(/^Block/);
  fireEvent.change(district, { target: { value: 'nashik ' } });
  fireEvent.blur(district);
  expect(district).toHaveValue('Nashik');
  expect(screen.queryByText(/^New district/)).toBeNull();

  fireEvent.change(block, { target: { value: 'Devla' } });
  fireEvent.blur(block);
  expect(block).toHaveValue('Deola');
  fireEvent.change(block, { target: { value: 'Satana' } });
  fireEvent.blur(block);
  expect(screen.getByText('New block: it is saved the way it is typed.')).toBeInTheDocument();
  fireEvent.change(district, { target: { value: 'Pune' } });
  fireEvent.blur(district);
  expect(screen.getByText('New district: it is saved the way it is typed.')).toBeInTheDocument();
});

test('with IGNITE off the box is still the batch, listed by its name', async () => {
  // A school the server still sends for the batch is not used as its name while IGNITE is off.
  batchesOnServer = [madeBatch('b1', 'Typed name', { school: 'Some School', schools: ['Some School'], block: 'Malegaon', sheet_count: 3 })];
  render(
    <MemoryRouter initialEntries={['/evaluate']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <ToastProvider>
        <EvaluatePage me={{ ...me, features: { ignite: false } }} />
      </ToastProvider>
    </MemoryRouter>,
  );
  const box = await screen.findByLabelText('Batch');
  expect(within(box).getByRole('option', { name: 'Typed name (3 sheets)' })).toBeInTheDocument();   // the name, not the school
  expect(screen.getByRole('button', { name: 'New batch' })).toBeInTheDocument();
  expect(screen.queryByLabelText('School')).toBeNull();
});
