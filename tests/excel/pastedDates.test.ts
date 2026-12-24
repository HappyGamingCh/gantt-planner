import { describe, expect, it } from 'vitest';
import { dateOrder, looksLikeDate, readDate, tableOrder, type DateOrder } from '../../src/excel/pastedDates';

const NEAR = '2026-11-02'; // Project Start
const read = (text: string, order: DateOrder = 'dmy', near = NEAR) => {
  const d = readDate(text, order, near);
  return d && `${d.date}${d.time === undefined ? '' : ` ${Math.floor(d.time / 60)}:${String(d.time % 60).padStart(2, '0')}`}`;
};

describe('dates in pasted text (SPEC §7.15)', () => {
  it.each([
    '2026-11-02',
    '2026/11/02',
    '2026-11-2',
    '02-11-26',
    '2/11/2026',
    '02.11.2026',
    '2/11/2569', // Buddhist-era
    '02/11/69',
    '02 Nov 26',
    '2-Nov-26',
    '2/Nov/26',
    '02Nov26',
    '2 November 2026',
    '2 nov. 2026',
    'Nov 2, 2026',
    'November 2 2026',
    'Mon 2/11/26',
    'Monday, 2 November 2026',
    '2 พ.ย. 69',
    '2-พ.ย.-69',
    '2 พ.ย. 2569',
    '2 พฤศจิกายน 2569',
    'จ. 2 พ.ย. 69',
    'วันจันทร์ที่ 2 พฤศจิกายน 2569',
    '๒ พ.ย. ๖๙',
    '2\u00a0Nov\u00a026', // Excel's no-break spaces
    '02-Nov-26*', // Primavera: a constrained date
    '02-Nov-26 A', // and an actual one
    '2026-11-02 00:00',
    '02-11-26 12:00 AM',
    '2 Nov', // no year: the nearest to Project Start
  ])('%s is 2 Nov 2026', (text) => {
    expect(read(text)).toBe('2026-11-02');
  });

  it.each([
    ['2026-11-02 12:00', '2026-11-02 12:00'],
    ['2026-11-02T13:30', '2026-11-02 13:30'],
    ['02-11-26 8:00:00', '2026-11-02 8:00'],
    ['11/2/26 1:30 PM', '2026-02-11 13:30'],
    ['2 พ.ย. 69 13:00 น.', '2026-11-02 13:00'],
    ['2 พ.ย. 69 08.00 น.', '2026-11-02 8:00'],
    ['๒ พ.ย. ๖๙ ๑๓.๓๐ น.', '2026-11-02 13:30'],
    ['2-Oct 08:00', '2026-10-02 8:00'], // the t is the month's
    ['Oct 2, 2026 1:30 pm', '2026-10-02 13:30'],
  ])('%s keeps its time', (text, expected) => {
    expect(read(text)).toBe(expected);
  });

  it.each(['', 'TBA', 'Nov-26', 'November', '2-4 Nov 26', '46328', '5', '1.1.10', '1.1.2', '31/02/26', '30-Feb-26', '00-01-00', '2/11', '2 Foo 26', '########', '#N/A', '2026-11-02 25:00', '2026-11-02 13:00 PM', '02/11/1949', '2/11/2200', '3FS+2', '2 11 26', '12/13/14/15', 'Nov 2', '02-Nov-26 08.00', '02-Nov-26 (Mon)'])('%s is no date', (text) => {
    expect(read(text)).toBeUndefined();
  });

  it('reads three numbers in the order of the paste', () => {
    expect(read('11/2/2026', 'dmy')).toBe('2026-02-11');
    expect(read('11/2/2026', 'mdy')).toBe('2026-11-02');
    expect(read('11/14/26', 'dmy')).toBeUndefined();
    expect(read('2026-11-02', 'mdy')).toBe('2026-11-02'); // the year first: no question
  });

  it('takes a two-digit year in the era nearer Project Start', () => {
    expect(read('2/11/69', 'dmy', '2026-11-02')).toBe('2026-11-02');
    expect(read('2/11/69', 'dmy', '2068-01-01')).toBe('2069-11-02');
    expect(read('2/11/26', 'dmy', '2026-11-02')).toBe('2026-11-02');
  });

  it('knows what is meant as a date though it can’t be read', () => {
    expect(['2/11', '02-11', 'Nov 2', 'Mon-02-Nov-26', '02-Nov-26 (Mon)', '02.11.26', '31/02/26', '2 พ.ย. 69 25.00 น.', '๒/๑๑', '2-4 Nov 26', 'Nov-26'].filter((t) => !looksLikeDate(t))).toEqual([]);
    expect(['', 'TBA', 'Monday', '08:00', '1,250', '46328', '1.1', '1.1.2', 'P-101', 'V-2/11', 'Day 1', '2 weeks', '2 days', '2/11 or later', '####', 'SEP-101', '3/4"', '1-1/2"'].filter(looksLikeDate)).toEqual([]);
  });

  it('puts a date without a year in the year that brings it nearest Project Start', () => {
    expect(read('28-Dec', 'dmy', '2026-12-21')).toBe('2026-12-28');
    expect(read('4-Jan', 'dmy', '2026-12-21')).toBe('2027-01-04');
    expect(read('20 Dec', 'dmy', '2027-01-04')).toBe('2026-12-20');
    expect(read('29 Feb', 'dmy', '2027-06-01')).toBe('2028-02-29'); // no such day in 2026 and 2027
  });
});

describe('day or month first (SPEC §7.15)', () => {
  const order = (...cells: string[]) => dateOrder(cells, NEAR);

  it('settles it by a number above 12', () => {
    expect(order('Leak test', '02/11/26', '13/11/26')).toEqual({ order: 'dmy', ask: false, example: '02/11/26' });
    expect(order('11/2/26', '11/13/26')).toEqual({ order: 'mdy', ask: false, example: '11/2/26' });
  });

  it('settles it by a weekday that fits one reading only', () => {
    expect(order('Mon 11/2/26')).toEqual({ order: 'mdy', ask: false });
    expect(order('จ. 2/11/26')).toEqual({ order: 'dmy', ask: false });
    expect(order('Fri 11/2/26').ask).toBe(true); // neither: 2 Nov is a Monday, 11 Feb a Wednesday
  });

  it('takes the day first and asks when nothing settles it, or the dates contradict each other', () => {
    expect(order('02-11-26', '03-11-26')).toEqual({ order: 'dmy', ask: true, example: '02-11-26' });
    expect(order('13/11/26', '11/14/26', '3/4/26')).toEqual({ order: 'dmy', ask: true, example: '3/4/26' });
  });

  it('in a table takes the order of its Start and Finish, not of a code or a remark beside them', () => {
    const table = (dates: string[], ...others: string[]) => tableOrder(dates, [...others, ...dates], NEAR);
    expect(table(['11/2/2026', '11/13/2026'], '13-1-01')).toEqual({ order: 'mdy', ask: false, example: '11/2/2026' });
    expect(table(['02 Nov 26'], '1-13-01', '10/28/26')).toEqual({ order: 'dmy', ask: false });
    expect(table(['02/11/2026', '03/11/2026'], '1-13-01', '10/28/26')).toEqual({ order: 'dmy', ask: true, example: '02/11/2026' });
    // Written like them, another date says which comes first; it may be a code after all, so the choice stays.
    expect(table(['11/2/2026', '11/3/2026'], '10/25/2026')).toEqual({ order: 'mdy', ask: true, example: '11/2/2026' });
    expect(table([], '13/11/26', '2/11/26')).toEqual({ order: 'dmy', ask: false, example: '2/11/26' }); // no such column: every cell
  });

  it('has nothing to ask without such dates', () => {
    expect(order('2026-11-02', '2 Nov 26', '5')).toEqual({ order: 'dmy', ask: false });
    expect(order('5/5/26')).toEqual({ order: 'dmy', ask: false }); // the same either way
  });
});
