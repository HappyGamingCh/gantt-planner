// Dates in pasted text (SPEC §7.15): what Excel, Primavera and people write, in English or Thai. A file's cells are read
// by parseDate (§4.7), which stays stricter: there a wrong guess would change the user's data on Save. Pure.
import { dayOfWeek, isPlanDate, toDayNumber } from '../engine/dates';
import type { ISODate } from '../engine/types';
import { BE_OFFSET, isBuddhistYear, MONTHS, THAI_MONTH_NAMES, THAI_MONTHS } from './cells';
import { weekdayNamed } from './workingDays';

/** Day or month first in dates written as three numbers: one order for a whole paste. */
export type DateOrder = 'dmy' | 'mdy';

export interface PastedDate {
  date: ISODate;
  /** Minutes after midnight; absent without a time, and for 0:00, which Excel shows on a date without one. */
  time?: number;
}

/** A date as written, before its order and its century are settled. */
type Written = { time?: number } & (
  | { kind: 'date'; day: number; month: number; year?: string }
  | { kind: 'numbers'; first: number; second: number; year: string; weekday?: number }
);

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** The date, or undefined when there is no such day or it is outside the plan's years. */
function toISO(year: number, month: number, day: number): ISODate | undefined {
  const iso = `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
  return isPlanDate(iso) ? iso : undefined;
}

function monthNamed(text: string): number | undefined {
  const word = text.toLowerCase().replace(/\./g, '');
  const names = [MONTHS, THAI_MONTHS, THAI_MONTH_NAMES].map((list) => list.indexOf(word));
  // English in full or cut short: "Sept", "November". May is its own short form.
  const long = word.length > 3 ? ENGLISH_MONTHS.findIndex((m) => m.startsWith(word)) : -1;
  const at = Math.max(...names, long);
  return at < 0 ? undefined : at + 1;
}
const ENGLISH_MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

const withPlainDigits = (text: string) => text.replace(/[\u0e50-\u0e59]/g, (c) => String(c.charCodeAt(0) - 0x0e50));
/** A time after the date: `8:00`, `08:00:00`, `1:30 PM`, `13:00 น.`, `13.00 น.`. */
const TIME = /\s(\d{1,2})(?::(\d{2})(?::\d{2})?\s*([ap]m)?\s*(?:น\.?)?|\.(\d{2})\s*น\.?)$/i;
/** Primavera's marks after a date: `A` an actual date, `*` a constrained one. */
const MARK = /\s*(?:\*|\sA)$/;
/** A weekday before the date: `Mon 2/11/26`, `Monday, 2 November`, `จ. 2 พ.ย.`, `วันจันทร์ที่ 2 พ.ย.`. */
const WEEKDAY = /^([a-z]+|[\u0e01-\u0e4e.]+)[.\s,]+(?=[\da-z])/i;

function written(text: string): Written | undefined {
  let s = withPlainDigits(text)
    .replace(/\s+/g, ' ') // Excel's no-break spaces too
    .trim()
    .replace(MARK, '')
    .replace(/(\d)T(?=\d)/i, '$1 '); // 2026-11-02T08:00
  const clock = TIME.exec(s);
  let time: number | undefined;
  if (clock) {
    const [hour, minute, half] = [Number(clock[1]), Number(clock[2] ?? clock[4]), clock[3]?.toLowerCase()];
    if (minute > 59 || hour > (half ? 12 : 23)) return undefined;
    time = (half ? (hour % 12) + (half === 'pm' ? 12 : 0) : hour) * 60 + minute || undefined;
    s = s.slice(0, clock.index);
  }
  const named = WEEKDAY.exec(s);
  const weekday = named ? weekdayNamed(named[1]!.toLowerCase().replace(/\./g, '').replace(/ที่$/, '')) : undefined;
  if (named && weekday !== undefined) s = s.slice(named[0].length);

  let m = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})$/.exec(s);
  if (m) return { kind: 'date', year: m[1], month: Number(m[3]), day: Number(m[4]), time };
  m = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{4}|\d{2})$/.exec(s);
  // Dots need a four-digit year: 1.1.10 is an outline number.
  if (m) return m[2] === '.' && m[4]!.length === 2 ? undefined : { kind: 'numbers', first: Number(m[1]), second: Number(m[3]), year: m[4]!, weekday, time };
  m = /^(\d{1,2})[-/. ]*([a-z]{3,9}|[\u0e01-\u0e4e.]+?)[-/., ]*(\d{4}|\d{2})?$/i.exec(s);
  let month = m ? monthNamed(m[2]!) : undefined;
  if (m && month !== undefined) return { kind: 'date', day: Number(m[1]), month, year: m[3], time };
  m = /^([a-z]{3,9})[-/. ]+(\d{1,2})[-/, ]+(\d{4}|\d{2})$/i.exec(s);
  month = m ? monthNamed(m[1]!) : undefined;
  return m && month !== undefined ? { kind: 'date', day: Number(m[2]), month, year: m[3], time } : undefined;
}

/**
 * Whether a text is meant as a date though it may not be readable as one: only numbers and the names of months and
 * weekdays, with a month's name or numbers between `-` `/` or two dots (`2/11`, `Nov 2`, `Mon-02-Nov-26`, `02.11.26`).
 * A number of three digits (`SEP-101`) or an inch mark (`3/4"`) is in none.
 */
export function looksLikeDate(text: string): boolean {
  const plain = withPlainDigits(text);
  const names = plain.match(/[a-z]+|[\u0e01-\u0e4e.]*[\u0e01-\u0e4e][\u0e01-\u0e4e.]*/gi) ?? [];
  const isMonth = (word: string) => monthNamed(word) !== undefined;
  const isDay = (word: string) => weekdayNamed(word.toLowerCase().replace(/\./g, '')) !== undefined;
  if (!/\d/.test(plain) || /(^|\D)\d{3}(\D|$)|["”″]/.test(plain) || !names.every((w) => isMonth(w) || isDay(w) || /^([ap]m|น\.?)$/i.test(w))) return false;
  return names.some(isMonth) || /^\D*\d{1,2}([-/]\d{1,2}(?!\d)|\.\d{1,2}\.\d{2})/.test(plain);
}

/** Four digits as they are, or Buddhist-era; two digits 20yy or 25yy − 543, whichever is nearer the plan's year. */
function yearOf(text: string, near: ISODate): number {
  const n = Number(text);
  if (text.length === 4) return isBuddhistYear(n) ? n - BE_OFFSET : n;
  const plan = Number(near.slice(0, 4));
  const [common, buddhist] = [2000 + n, 2500 - BE_OFFSET + n];
  return Math.abs(common - plan) <= Math.abs(buddhist - plan) ? common : buddhist;
}

/** A three-number date read in one order. */
function inOrder(w: Extract<Written, { kind: 'numbers' }>, order: DateOrder, near: ISODate): ISODate | undefined {
  const year = yearOf(w.year, near);
  return order === 'dmy' ? toISO(year, w.second, w.first) : toISO(year, w.first, w.second);
}

/**
 * The date a pasted text shows, or undefined when it isn't one. `near`: Project Start, which settles two-digit years
 * and dates without a year. A number, a month with a year (`Nov-26`) or a range is no date.
 */
export function readDate(text: string, order: DateOrder, near: ISODate): PastedDate | undefined {
  const w = written(text);
  if (!w) return undefined;
  let date: ISODate | undefined;
  if (w.kind === 'numbers') date = inOrder(w, order, near);
  else if (w.year !== undefined) date = toISO(yearOf(w.year, near), w.month, w.day);
  else {
    const year = Number(near.slice(0, 4));
    const away = (d: ISODate) => Math.abs(toDayNumber(d) - toDayNumber(near));
    date = [year - 1, year, year + 1]
      .map((y) => toISO(y, w.month, w.day))
      .filter((d): d is ISODate => d !== undefined)
      .sort((a, b) => away(a) - away(b))[0];
  }
  if (date === undefined) return undefined;
  return w.time === undefined ? { date } : { date, time: w.time };
}

export interface OrderReading {
  order: DateOrder;
  /** The user has to choose: some date reads both ways and none settles it, or the dates contradict each other. */
  ask: boolean;
  /** A pasted date that reads both ways, to choose by. */
  example?: string;
}

/**
 * Whether the paste's three-number dates put the day or the month first. A number above 12 settles it, and so does a
 * weekday that fits one reading only; otherwise the day comes first, as Thai and most Excel sheets have it.
 */
export function dateOrder(cells: readonly string[], near: ISODate): OrderReading {
  let [dayFirst, monthFirst] = [false, false];
  let example: string | undefined;
  for (const cell of cells) {
    const w = written(cell);
    if (w?.kind !== 'numbers') continue;
    let [dmy, mdy] = [inOrder(w, 'dmy', near), inOrder(w, 'mdy', near)];
    if (dmy && mdy && w.weekday !== undefined) {
      const fits = (d: ISODate) => dayOfWeek(d) === w.weekday;
      if (fits(dmy) !== fits(mdy)) [dmy, mdy] = [fits(dmy) ? dmy : undefined, fits(mdy) ? mdy : undefined];
    }
    if (dmy && mdy) example ??= dmy === mdy ? undefined : cell.trim();
    else if (dmy) dayFirst = true;
    else if (mdy) monthFirst = true;
  }
  const contradict = dayFirst && monthFirst;
  return {
    order: monthFirst && !dayFirst ? 'mdy' : 'dmy',
    ask: contradict || (example !== undefined && !dayFirst && !monthFirst),
    ...(example !== undefined ? { example } : {}),
  };
}

/** How a three-number date is written: its mark, and the length of its year. */
const shapeOf = (text: string) => {
  const m = /^\D*\d{1,2}([-/.])\d{1,2}\1(\d{4}|\d{2})(?!\d)/.exec(text.trim());
  return m ? `${m[1]}${m[2]!.length}` : undefined;
};

/**
 * The order of a table's dates: that of its Start and Finish (`dates`). While those read both ways, other cells written
 * like them say which comes first (a delivery date does; a code 1-13-01 beside 02/11/2026 doesn't), and the user is
 * still asked: they may be codes after all.
 */
export function tableOrder(dates: readonly string[], cells: readonly string[], near: ISODate): OrderReading {
  if (dates.length === 0) return dateOrder(cells, near);
  const own = dateOrder(dates, near);
  if (!own.ask) return own;
  const shapes = new Set(dates.map(shapeOf));
  return { ...own, order: dateOrder(cells.filter((text) => shapeOf(text) !== undefined && shapes.has(shapeOf(text))), near).order };
}
