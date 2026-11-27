import {
  filterCount, filtersFromParams, missingText, NO_FILTERS, percentText, queryOf, wasChanged, wasText,
} from './submitted';

describe('the filters and the query', () => {
  it('reads the filters from the address and ignores a switch it does not know', () => {
    const f = filtersFromParams(new URLSearchParams('district=Nashik&block=Yeola&flag=changed,nonsense,duplicate&q=asha'));
    expect(f).toEqual({ ...NO_FILTERS, district: 'Nashik', block: 'Yeola', q: 'asha', flag: ['changed', 'duplicate'] });
  });

  it('asks the server only for what is filled in, with extras after', () => {
    expect(queryOf(NO_FILTERS)).toBe('');
    const f = { ...NO_FILTERS, grade: '7', flag: ['missing', 'changed'] };
    expect(queryOf(f, { offset: 100, limit: 100 })).toBe('grade=7&flag=missing%2Cchanged&offset=100&limit=100');
  });

  it('counts each filter and each switch', () => {
    expect(filterCount(NO_FILTERS)).toBe(0);
    expect(filterCount({ ...NO_FILTERS, district: 'Nashik', session: 'b1', flag: ['changed'] })).toBe(3);
  });
});

describe('percentText', () => {
  it('shows a fraction as a percent, with a decimal only when there is one', () => {
    expect(percentText(0.72)).toBe('72%');
    expect(percentText(0.7245)).toBe('72.5%');
    expect(percentText(1)).toBe('100%');
    expect(percentText(null)).toBe('–');
  });
});

describe('corrected boxes', () => {
  const row = { changed: ['Name', 'q7', 'Hands-on score'], was: { student: 'ASHA PATL', q7: 'C', hands_on: 2 } };

  it('knows a box the page names differently from the server', () => {
    expect(wasChanged(row, 'student')).toBe(true);
    expect(wasChanged(row, 'q7')).toBe(true);
    expect(wasChanged(row, 'hands_on')).toBe(true);
    expect(wasChanged(row, 'gender')).toBe(false);
  });

  it('says what the scan first read', () => {
    expect(wasText(row, 'student')).toBe('First reading: ASHA PATL');
    expect(wasText(row, 'hands_on')).toBe('First reading: 2');
    expect(wasText(row, 'gender')).toBe('');
    expect(wasText({ changed: ['gender'], was: { gender: '' } }, 'gender')).toBe('First reading: empty');
  });
});

describe('missingText', () => {
  it('lists what is missing in words', () => {
    expect(missingText(['gender'])).toBe('gender');
    expect(missingText(['gender', 'school'])).toBe('gender and school');
    expect(missingText(['gender', 'school', 'grade'])).toBe('gender, school and grade');
  });
});
