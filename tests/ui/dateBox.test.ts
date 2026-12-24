import { createElement } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { typedDate, useDateBoxTyping } from '../../src/ui/common/dateBox';
import { load, small } from '../store/editHelpers';
import { FakeElement } from './fakeDom';
import { mounted } from './mount';

// A whole date typed in a row in a browser's own date box (SPEC §7.7). Where Windows writes the month by its name (02-Nov-26)
// the browsers keep every digit after the day in the month: 05012027 is "05 Dec" there, and the year is never reached.

const NEAR = '2026-11-02'; // Project Start

describe('a whole date typed in a row — SPEC §7.7', () => {
  it('is that date with its last digit, the day first, whatever the box has made of it', () => {
    const typed: [string, string, string][] = [
      ['05012027', '2026-12-05', '2027-01-05'],
      ['15012026', '2026-12-15', '2026-01-15'],
      ['12112026', '', '2026-11-12'], // an empty box: half typed for the browser
      ['5012027', '2026-12-05', '2027-01-05'],
      ['050127', '2026-12-05', '2027-01-05'],
      ['5/1/2027', '2026-12-05', '2027-01-05'],
      ['05-01-27', '2026-12-05', '2027-01-05'],
      ['5.1.2027', '', '2027-01-05'],
      ['05-Jan-27', '2026-12-05', '2027-01-05'], // as the grid, Excel and the box itself show it
      ['5jan2027', '', '2027-01-05'],
      ['05012569', '2025-01-05', '2026-01-05'], // Buddhist-era, as in a file or a paste (§4.7)
      ['5/1/2570', '2026-12-05', '2027-01-05'],
    ];
    for (const [text, box, date] of typed) expect(typedDate(text, box, NEAR), text).toBe(date);
  });

  it('is none before its last digit, nor when there is no such day', () => {
    for (const text of ['05', '0501', '05012', '050120', '0501202', '5/1/20', '05-Jan-20', '31022027', '99999999', 'later']) expect(typedDate(text, '2026-12-05', NEAR), text).toBeUndefined();
  });

  it('is left to a box that understands it itself: it is in the year by then, the day or the month first, or had the year first', () => {
    expect(typedDate('05012027', '0202-01-05', NEAR)).toBeUndefined(); // months as numbers
    expect(typedDate('05012027', '0202-05-01', NEAR)).toBeUndefined(); // an American order: the first of May there
    expect(typedDate('20270105', '2027-01-10', NEAR)).toBeUndefined();
  });
});

describe('the box it is typed in', () => {
  const ui = mounted();
  const press = { current: (_: object): void => {} };
  beforeAll(() => {
    vi.stubGlobal('HTMLInputElement', FakeElement);
    vi.spyOn(window, 'addEventListener').mockImplementation((_: string, run: unknown) => void (press.current = run as typeof press.current));
  });
  afterEach(() => Object.defineProperty(document, 'activeElement', { value: null, configurable: true }));
  afterAll(() => vi.restoreAllMocks());

  /** Types `keys` (a character each, or a name of more letters) in a box that shows `value`; which of them it took from the browser. */
  const typeIn = async (type: 'date' | 'datetime-local', value: string, keys: string[]) => {
    load(small());
    const Box = () => {
      useDateBoxTyping();
      return createElement('input', { type, 'aria-label': type });
    };
    await ui.mount(createElement(Box));
    const box = Object.assign(ui.named(type), { value, dataset: { time: '08:00' }, dispatchEvent: () => true });
    Object.defineProperty(document, 'activeElement', { value: box, configurable: true });
    const taken: string[] = [];
    for (const key of keys) press.current({ key, ctrlKey: false, altKey: false, metaKey: false, preventDefault: () => void taken.push(key) });
    return [box.value, taken.join('')];
  };

  it('shows the date with the last digit, which the browser doesn’t get as well', async () => {
    expect(await typeIn('date', '2026-12-05', [...'05012027'])).toEqual(['2027-01-05', '7']);
  });

  it('another key in between, and it is typed part by part: that is the browser’s', async () => {
    expect(await typeIn('date', '2026-12-05', [...'0501', 'ArrowRight', ...'2027'])).toEqual(['2026-12-05', '']);
  });

  it('is 2025 until 69 follows, a Buddhist-era year; another digit starts another date', async () => {
    expect(await typeIn('date', '2026-12-05', [...'050125'])).toEqual(['2025-01-05', '5']);
    expect(await typeIn('date', '2026-12-05', [...'05012569'])).toEqual(['2026-01-05', '569']);
    for (const two of ['05012506012027', '050120256012027']) expect((await typeIn('date', '2026-12-05', [...two]))[0], two).toBe('2027-01-06');
    expect(await typeIn('datetime-local', '2026-12-05T10:00', [...'050125690930'])).toEqual(['2026-01-05T09:30', '5690930']);
    expect(await typeIn('datetime-local', '2026-12-05T10:00', [...'0501250930'])).toEqual(['2025-01-05T09:30', '50930']);
  });

  it('a space behind the day stands for a hyphen; pressed alone it opens the calendar', async () => {
    expect(await typeIn('date', '2026-12-05', [...'5 Jan 27'])).toEqual(['2027-01-05', '  7']);
    expect(await typeIn('date', '2026-12-05', [' '])).toEqual(['2026-12-05', '']);
  });

  it('in an hours plan the time goes on behind it, 9 as 09; without one the box keeps its own', async () => {
    expect(await typeIn('datetime-local', '2026-12-05T10:00', [...'05012027'])).toEqual(['2027-01-05T10:00', '7']);
    expect(await typeIn('datetime-local', '', [...'05012027'])).toEqual(['2027-01-05T08:00', '7']);
    for (const [time, clock] of [[' 13:30', '13:30'], ['0930', '09:30'], [' 9:30', '09:30'], ['130p', '13:30']] as const)
      expect((await typeIn('datetime-local', '2026-12-05T10:00', [...`05012027${time}`]))[0], time).toBe(`2027-01-05T${clock}`);
  });
});
