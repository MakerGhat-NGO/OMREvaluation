// The card that loads the team's old master sheet onto the Data page: choosing the file, what the load found,
// replacing it, taking it off, and a file that is refused. Every name here is made up.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { api, ApiError } from '../../lib/api';
import { OldSheet } from '../../lib/submitted';
import OldSheetCard, { findings } from './OldSheetCard';

jest.mock('../../lib/api', () => ({
  ...jest.requireActual('../../lib/api'),
  api: { get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), del: jest.fn(), upload: jest.fn() },
}));

const sheet = (over: Partial<OldSheet> = {}): OldSheet => ({
  file: 'master.xlsx', at: new Date().toISOString(), by: 'admin@example.org', students: 11,
  sources: { '18 Sept to 2 Nov': 6, 'Upto 17 Sept': 5 }, with_answers: 7, with_skills: 9, from_answers_tab: 0, swapped_sheet: true,
  dates: { given: 5, placed: 4, swapped: 1, year_fixed: 1, unplaced: 1, none: 6 },
  scores: { differ: 2, only_manual: 4, only_saved: 1, none: 1 }, no_grade: 6, no_gender: 2, no_school: 0,
  tabs: { list: 'Combined_data_upto_2Nov', answers: 'Combined' }, ...over,
});

const file = (name = 'master.xlsx') => new File(['x'], name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
const picker = () => screen.getByLabelText(/Excel file/) as HTMLInputElement;

beforeEach(() => {
  (api.upload as jest.Mock).mockReset();
  (api.del as jest.Mock).mockReset();
  window.confirm = jest.fn(() => true);
});

describe('before a sheet is loaded', () => {
  it('invites an admin to choose the file and loads it', async () => {
    const changed = jest.fn();
    (api.upload as jest.Mock).mockResolvedValue(sheet());
    render(<OldSheetCard old={null} onChanged={changed} />);
    expect(screen.getByText(/is not on this page yet/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Choose the Excel file/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove the old sheet/ })).toBeNull();
    fireEvent.change(picker(), { target: { files: [file()] } });
    await waitFor(() => expect(changed).toHaveBeenCalledWith(false));
    const [url, form] = (api.upload as jest.Mock).mock.calls[0];
    expect(url).toBe('/api/ignite/submitted/old');
    expect((form as FormData).get('file')).toBeInstanceOf(File);
    expect(((form as FormData).get('file') as File).name).toBe('master.xlsx');
    expect(await screen.findByText('11 students from master.xlsx are on the page now.')).toBeInTheDocument();
    // Nothing to confirm when there was nothing to replace.
    expect(window.confirm).not.toHaveBeenCalled();
  });

  it('says why a file was refused, and keeps the page as it was', async () => {
    const changed = jest.fn();
    (api.upload as jest.Mock).mockRejectedValue(new ApiError(400, 'no tab with the students was found'));
    render(<OldSheetCard old={null} onChanged={changed} />);
    fireEvent.change(picker(), { target: { files: [file('notes.xlsx')] } });
    expect(await screen.findByText('No tab with the students was found.')).toBeInTheDocument();
    expect(changed).not.toHaveBeenCalled();
    // And a lost connection has its own words.
    (api.upload as jest.Mock).mockRejectedValue(new Error('offline'));
    fireEvent.change(picker(), { target: { files: [file('again.xlsx')] } });
    expect(await screen.findByText('Check your internet connection and try again.')).toBeInTheDocument();
  });
});

describe('with a sheet loaded', () => {
  it('says what was loaded and what the load found', () => {
    render(<OldSheetCard old={sheet()} onChanged={jest.fn()} />);
    expect(screen.getByText(/11 students from master.xlsx, loaded today/)).toBeInTheDocument();
    expect(screen.getByText(/by admin@example.org/)).toBeInTheDocument();
    expect(screen.getByText('6 in "18 Sept to 2 Nov", 5 in "Upto 17 Sept".')).toBeInTheDocument();
    expect(screen.getByText('Answers found for 7 of the 11 students.')).toBeInTheDocument();
    expect(screen.getByText(/Day of the test: placed for 4 students, not in the sheet for 6, and 1 could not be placed/)).toBeInTheDocument();
    expect(screen.getByText(/The saved score differs from the manual score for 2 students/)).toBeInTheDocument();
    expect(screen.getByText('No grade: 6 students. No gender: 2 students.')).toBeInTheDocument();
  });

  it('asks before replacing the students, and replaces them', async () => {
    const changed = jest.fn();
    (api.upload as jest.Mock).mockResolvedValue(sheet({ file: 'second.xlsx', students: 2 }));
    render(<OldSheetCard old={sheet()} onChanged={changed} />);
    expect(screen.getByRole('button', { name: /Load another file/ })).toBeInTheDocument();
    (window.confirm as jest.Mock).mockReturnValueOnce(false);
    fireEvent.change(picker(), { target: { files: [file('second.xlsx')] } });
    expect(window.confirm).toHaveBeenCalledWith('Replace the students loaded from master.xlsx with the ones in second.xlsx?');
    expect(api.upload).not.toHaveBeenCalled();
    fireEvent.change(picker(), { target: { files: [file('second.xlsx')] } });
    await waitFor(() => expect(changed).toHaveBeenCalledWith(false));
    expect(await screen.findByText('2 students from second.xlsx are on the page now.')).toBeInTheDocument();
  });

  it('takes the old sheet off after asking, and not when the question is turned down', async () => {
    const changed = jest.fn();
    (api.del as jest.Mock).mockResolvedValue(undefined);
    render(<OldSheetCard old={sheet()} onChanged={changed} />);
    (window.confirm as jest.Mock).mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: /Remove the old sheet/ }));
    expect(api.del).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Remove the old sheet/ }));
    await waitFor(() => expect(changed).toHaveBeenCalledWith(true));
    expect(api.del).toHaveBeenCalledWith('/api/ignite/submitted/old');
    expect(window.confirm).toHaveBeenLastCalledWith(expect.stringContaining('Take the 11 students of the old sheet off this page'));
  });

  it('shows a failed removal and leaves the sheet on the page', async () => {
    (api.del as jest.Mock).mockRejectedValue(new ApiError(500, 'boom'));
    const changed = jest.fn();
    render(<OldSheetCard old={sheet()} onChanged={changed} />);
    fireEvent.click(screen.getByRole('button', { name: /Remove the old sheet/ }));
    expect(await screen.findByText('The server had a problem. Try again in a minute.')).toBeInTheDocument();
    expect(changed).not.toHaveBeenCalled();
  });
});

describe('what the load found', () => {
  it('says each thing a person may want to check, once', () => {
    expect(findings(sheet())).toEqual([
      'Answers found for 7 of the 11 students.',
      "Day of the test: placed for 4 students, not in the sheet for 6, and 1 could not be placed (left empty: the sheet's own text shows when you point at the empty box).",
      "The sheet's date cells had day and month the wrong way round (7 October saved as 10 July): turned back for 1 student. A wrong year (2027, 2028 ...) was put to 2026 for 1 student.",
      "The saved score differs from the manual score for 2 students. The page shows the manual one (the one the sheet's percent uses), marked with a star; the download has both.",
      'Only a manual score: 4 students.',
      'Only a saved score: 1 student.',
      'No score at all: 1 student.',
      'No grade: 6 students. No gender: 2 students.',
    ]);
  });

  it('leaves out what does not apply', () => {
    const plain = findings(sheet({
      with_answers: 1, students: 1, swapped_sheet: false, from_answers_tab: 1,
      dates: { given: 0, placed: 0, swapped: 0, year_fixed: 0, unplaced: 0, none: 1 },
      scores: { differ: 0, only_manual: 0, only_saved: 0, none: 0 }, no_grade: 0, no_gender: 0,
    }));
    expect(plain).toEqual([
      'Answers found for 1 of the 1 students.',
      'Day of the test: placed for 0 students, not in the sheet for 1.',
      'No grade: 0 students. No gender: 0 students.',
      'Only on the answers tab: 1 student.',
    ]);
    // A wrong year is told even where the cells were not swapped.
    expect(findings(sheet({ swapped_sheet: false, dates: { given: 3, placed: 3, swapped: 0, year_fixed: 2, unplaced: 0, none: 0 } }))[2])
      .toBe('A wrong year (2027, 2028 ...) was put to 2026 for 2 students.');
  });
});
