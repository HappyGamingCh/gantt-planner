// What the browsers' own date boxes don't do. Ctrl+C, Ctrl+X and Ctrl+V (SPEC §7.15): they do nothing with these keys, so a
// date copied from a cell or from Excel couldn't go into an open editor, the drawer or a dialog. A whole date typed in a row
// (§7.7): where Windows writes the month by its name (02-Nov-26) they keep every digit after the day in the month.
import { useEffect } from 'react';
import { formatTime as clock, parseTime } from '../../engine/hours';
import type { ISODate } from '../../engine/types';
import { hasValue, parseTable } from '../../excel/clipboardText';
import { dateOrder, readDate } from '../../excel/pastedDates';
import { showToast, todayISO, useStore } from '../../store/store';
import { formatDate, withClock } from './format';

/**
 * A pasted text as a date box's value, or why it can't be one. `dayTime`: in a box with a time, the time of a date
 * pasted without one (`08:00`); undefined: a box without a time.
 */
export function dateBoxValue(text: string, near: ISODate, dayTime?: string): { value?: string; message?: string } {
  const values = parseTable(text).flat().filter(hasValue);
  if (values.length === 0) return { message: 'Nothing to paste: copy the date again' };
  if (values.length > 1) return { message: 'This box takes one date: copy one cell' };
  const read = readDate(values[0]!, dateOrder(values, near).order, near);
  if (!read) return { message: `“${values[0]!.trim()}” is not a date` };
  return { value: dayTime === undefined ? read.date : `${read.date}T${read.time === undefined ? dayTime : clock(read.time)}` };
}

const focusedDateBox = (): HTMLInputElement | null => {
  const el = document.activeElement;
  return el instanceof HTMLInputElement && (el.type === 'date' || el.type === 'datetime-local') && !el.disabled ? el : null;
};

/** Project Start, which settles a year of two digits (§7.15). */
const near = (): ISODate => useStore.getState().plan?.project.projectStart ?? todayISO();

/** Sets an input as typing does, so the component that owns it hears of it. */
function type(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Every date box of the app; `data-time` on a box with a time is the time of a date without one. */
export function useDateBoxClipboard(): void {
  useEffect(() => {
    const onCopy = (e: ClipboardEvent) => {
      const box = focusedDateBox();
      if (!box || !e.clipboardData) return;
      e.preventDefault();
      const [date, time] = box.value.split('T');
      e.clipboardData.setData('text/plain', box.value.replace('T', ' '));
      showToast(date ? `Copied: ${withClock(formatDate(date), time === undefined ? undefined : parseTime(time))}` : 'The date is empty');
      if (e.type === 'cut' && date) type(box, '');
    };
    const onPaste = (e: ClipboardEvent) => {
      const box = focusedDateBox();
      if (!box) return;
      e.preventDefault();
      const { value, message } = dateBoxValue(e.clipboardData?.getData('text/plain') ?? '', near(), box.type === 'datetime-local' ? (box.dataset.time ?? '00:00') : undefined);
      if (value !== undefined) type(box, value);
      else if (message) showToast(message);
    };
    document.addEventListener('copy', onCopy);
    document.addEventListener('cut', onCopy);
    document.addEventListener('paste', onPaste);
    return () => {
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('cut', onCopy);
      document.removeEventListener('paste', onPaste);
    };
  }, []);
}

/** A whole date typed in a row, the day first; a year of two digits only where it can't go on as 19.., 20.. or 21... */
const TYPED = [
  /^([4-9]|\d\d)([2-9]|\d\d)((?:19|20|21)\d\d|25[4-9]\d)$/, // 05012027, 05012570; 5012027: after a 5 the browser's boxes go on to the month too
  /^(\d\d)(0\d|1[0-2])((?!19|20|21)\d\d)$/, // 050127
  /^(\d\d?)[-/. ](\d\d?)[-/. ]((?:19|20|21)\d\d|25[4-9]\d|(?!19|20|21)\d\d)$/, // 5/1/2027, 5-1-27
  /^(\d\d?)[-/. ]?([a-z]{3,9})[-/. ]?((?:19|20|21)\d\d|25[4-9]\d|(?!19|20|21)\d\d)$/i, // 05-Jan-27, as the grid and Excel show it
];
/** 25 for 2025 so far, that goes on as a Buddhist-era year (2569). */
const GOES_ON = /(?<!20)25[4-9]$/;
/** A time behind it: 0930, 9:30, 130p. */
const TYPED_TIME = /^ ?(\d\d?)[:.]?(\d\d) ?(?:([ap])m?)?$/i;

/**
 * The date that `text`, typed in a row in a date box that shows `value` so far, says with its last digit, read as a pasted one
 * (`nearTo`: Project Start). Undefined while it is none, and when the box has understood it itself: it is in the year by then,
 * with that day and month in one order or the other, or had the year first.
 */
export function typedDate(text: string, value: string, nearTo: ISODate): ISODate | undefined {
  for (const form of TYPED) {
    const [, day, month, year] = form.exec(text) ?? [];
    const date = year === undefined ? undefined : dateBoxValue(`${day}-${month}-${year}`, nearTo).value;
    if (date === undefined) continue;
    const [y, m, d] = value.slice(0, 10).split('-');
    const inYear = Number(y) === Number(year!.slice(0, -1)) && [`${m}-${d}`, `${d}-${m}`].includes(date.slice(5));
    return inYear || Number(y) === Number(text.slice(0, 4)) ? undefined : date;
  }
  return undefined;
}

/** Sets a date box to the whole date typed in it, and to the time typed behind that, where the browser goes on in the month. */
export function useDateBoxTyping(): void {
  useEffect(() => {
    let box: HTMLInputElement | null = null;
    let text = ''; // typed in a row in it
    let date = ''; // the date it says, set here
    let end = 0; // where that ends in the text: a time follows, or another date
    // After the grid's own handler: a digit typed on a cell has opened the box by then.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Shift' || e.key === 'NumLock') return;
      const at = focusedDateBox();
      const character = e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey;
      const timed = at?.type === 'datetime-local';
      const goesOn = date !== '' && text.length <= end + 1 && GOES_ON.test((text + e.key).slice(0, end + 1));
      if (at !== box || !character || (date && !timed && !goesOn)) [box, text, date, end] = [at, '', '', 0];
      if (!at || !character) return;
      text += e.key;
      const day = typedDate(text, at.value, near());
      if (day) [date, end] = [day, text.length];
      if (date || (e.key === ' ' && text !== ' ')) e.preventDefault(); // behind a day a space stands for a hyphen; alone it opens the calendar
      const [, hour, minute, half] = TYPED_TIME.exec(text.slice(end)) ?? [];
      if (!day && (!date || hour === undefined)) return;
      const clocked = hour === undefined ? date : `${date} ${hour}:${minute}${half ? ` ${half}m` : ''}`;
      const { value } = dateBoxValue(clocked, near(), timed ? (at.value.split('T')[1] ?? at.dataset.time ?? '00:00') : undefined);
      if (value !== undefined) type(at, value);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
