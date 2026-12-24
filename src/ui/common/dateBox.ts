// Ctrl+C, Ctrl+X and Ctrl+V in a date box (SPEC §7.15). The browsers do nothing with these keys in a native date input, so
// a date copied from a cell or from Excel couldn't go into an open editor, the drawer or a dialog.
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
      const near = useStore.getState().plan?.project.projectStart ?? todayISO();
      const { value, message } = dateBoxValue(e.clipboardData?.getData('text/plain') ?? '', near, box.type === 'datetime-local' ? (box.dataset.time ?? '00:00') : undefined);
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
