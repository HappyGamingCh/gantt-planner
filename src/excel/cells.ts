// Cell value parsing (SPEC §4.7). Pure functions over ExcelJS cell values; nothing here throws.
import { MAX_DAYS } from '../config';
import { fromDayNumber, isPlanDate } from '../engine/dates';
import { formatTime, startIndexAt } from '../engine/hours';
import type { ISODate, TimeSettings } from '../engine/types';
import type { CellFormulaValue, CellValue } from './exceljs';
import { decoded } from './file/xml';

type Plain = string | number | boolean | Date | null;

/** What the cell shows: a formula's cached result, a hyperlink's text, rich text joined, an error code. */
export function plainValue(value: CellValue): Plain {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object' || value instanceof Date) return value;
  if ('formula' in value || 'sharedFormula' in value) {
    const { result = null } = value;
    return typeof result === 'string' ? decoded(result) : plainValue(result); // ExcelJS decodes typed texts only
  }
  if ('richText' in value) return value.richText.map((r) => r.text).join('');
  if ('hyperlink' in value) return plainValue(value.text);
  if ('error' in value) return value.error;
  return null;
}

export function isFormula(value: CellValue): boolean {
  return typeof value === 'object' && value !== null && ('formula' in value || 'sharedFormula' in value);
}

/** A formula without a result, as `valueWithResult` gives it: nobody has worked it out yet, so what it shows isn't known (§4.7). */
export const isUncalculated = (value: CellValue): boolean => isFormula(value) && (value as CellFormulaValue).result === undefined;

/** What an array formula in another cell shows here (V2#, file/open.ts). */
export const isSpilled = (value: CellValue): boolean => formulaText(value).endsWith('#');

/** A formula as Excel's formula bar shows it (`=TODAY()`); '' for any other value. */
export function formulaText(value: CellValue): string {
  if (typeof value !== 'object' || value === null || value instanceof Date || !isFormula(value)) return '';
  return 'formula' in value && typeof value.formula === 'string' ? `=${value.formula}` : 'a formula';
}

/** Cell text, untrimmed. Dates become ISO dates, a time alone HH:MM; a date too large for Excel shows as there (#####). */
export function cellText(value: CellValue): string {
  const v = plainValue(value);
  if (v === null) return '';
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '#####' : isTimeOnly(v) ? formatTime(timeOf(v) ?? 0) : utcDate(v);
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return String(v);
}

export function isBlank(value: CellValue): boolean {
  return cellText(value).trim() === '';
}

/** A number too large for a date in a date-formatted cell (Excel shows #####): ExcelJS loads it as an Invalid Date. */
export function isInvalidDate(value: CellValue): boolean {
  const v = plainValue(value);
  return v instanceof Date && Number.isNaN(v.getTime());
}

/** Trim and collapse repeated spaces (task, assignee and resource names). */
export function cleanName(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

/** The names in an Assigned cell (§4.7). */
export const namesIn = (text: string): string[] => text.split(/[,;]/).map(cleanName).filter(Boolean);

/** Each line trimmed with single spaces, blank lines dropped: a tidy multi-line (Alt+Enter) Task cell is unchanged. */
export function tidyLines(text: string): string {
  return text.split(/\r\n?|\n/).map(cleanName).filter(Boolean).join('\n');
}

/**
 * What Save writes in a Task cell with line breaks (Alt+Enter) that reads as `name`: its lines, tidied (the app shows
 * names on one line). Undefined when the cell has a single line or the name was changed in the app.
 */
export function nameLines(text: string, name: string): string | undefined {
  const lines = tidyLines(text);
  return lines.includes('\n') && cleanName(text) === name ? lines : undefined;
}

export interface Parsed<T> {
  value?: T;
  /** Not blank, but not understood: the caller warns and keeps the original text. */
  bad: boolean;
  /** Planned Duration text with a day unit (`5 days`), read as the number: the reader records a Change. */
  unitRemoved?: boolean;
  /** A Buddhist-era year (2569 → 2026) was converted: the reader records a Change. */
  buddhist?: boolean;
}

/** Month names, January first: English by its first three letters, Thai short (without dots) and in full. */
export const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export const THAI_MONTHS = ['มค', 'กพ', 'มีค', 'เมย', 'พค', 'มิย', 'กค', 'สค', 'กย', 'ตค', 'พย', 'ธค']; // ม.ค. … ธ.ค. without dots
export const THAI_MONTH_NAMES = [
  'มกราคม',
  'กุมภาพันธ์',
  'มีนาคม',
  'เมษายน',
  'พฤษภาคม',
  'มิถุนายน',
  'กรกฎาคม',
  'สิงหาคม',
  'กันยายน',
  'ตุลาคม',
  'พฤศจิกายน',
  'ธันวาคม',
];
const EXCEL_EPOCH = -25569; // day number of 1899-12-30, Excel's day 0
const EXCEL_EPOCH_1904 = -24107; // day number of 1904-01-01, day 0 of the 1904 date system (old Mac workbooks)
const MAX_SERIAL = 2958465; // 9999-12-31, Excel's last day; a larger number would overflow a JS Date
const FIRST_PLAN_DAY = Date.UTC(1950, 0, 1);
const MS_PER_DAY = 86_400_000;

/** Thai users type Buddhist-era (พ.ศ.) years: 2493–2742 is 1950–2199 + 543, so no accepted year is ever reread. */
export const BE_OFFSET = 543;
export const isBuddhistYear = (y: number) => y >= 1950 + BE_OFFSET && y <= 2199 + BE_OFFSET;

const iso = (y: number, m: number, d: number) =>
  `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

function utcDate(d: Date): ISODate {
  return iso(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

type Ymd = [year: number, month: number, day: number];

/**
 * Excel date cell, serial number, `YYYY-MM-DD`, `d/m/yyyy`, `d-MMM-yy` or `d MMM yyyy` (English or Thai month).
 * Dates must fall in 1950–2199 so a stray small number can't stretch the plan back to 1900; a Buddhist-era year is
 * converted first. `date1904`: the workbook counts serial numbers from 1904 (ExcelJS converts date cells itself).
 */
export function parseDate(value: CellValue, date1904 = false): Parsed<ISODate> {
  const v = plainValue(value);
  if (v === null || (typeof v === 'string' && v.trim() === '')) return { bad: false };
  let ymd: Ymd | undefined;
  if (v instanceof Date) {
    if (!Number.isNaN(v.getTime())) ymd = [v.getUTCFullYear(), v.getUTCMonth() + 1, v.getUTCDate()];
  } else if (typeof v === 'number') {
    // Range first: a 10-digit number (a work-order number in the wrong column) would overflow a Date.
    if (Number.isFinite(v) && v >= 1 && v <= MAX_SERIAL) {
      const [y, m, d] = fromDayNumber(Math.floor(v) + (date1904 ? EXCEL_EPOCH_1904 : EXCEL_EPOCH)).split('-').map(Number);
      ymd = [y, m, d];
    }
  } else if (typeof v === 'string') {
    ymd = parseDateText(v.trim());
  }
  if (!ymd) return { bad: true };
  // Only a date the user sees as one (a date cell or text): a plain number of 6 digits is more likely a stray number.
  const buddhist = typeof v !== 'number' && isBuddhistYear(ymd[0]);
  const date = iso(buddhist ? ymd[0] - BE_OFFSET : ymd[0], ymd[1], ymd[2]);
  if (!isPlanDate(date)) return { bad: true };
  return buddhist ? { value: date, bad: false, buddhist } : { value: date, bad: false };
}

function parseDateText(s: string): Ymd | undefined {
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return [Number(m[3]), Number(m[2]), Number(m[1])];
  m = /^(\d{1,2})[-\s]([a-z]{3,9})\.?[-\s,]+(\d{2}|\d{4})$/i.exec(s);
  if (m) {
    const month = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1;
    const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    if (month > 0) return [year, month, Number(m[1])];
  }
  // Thai month, with or without dots or in full: `2 พ.ย. 2569`, `2-พ.ย.-69`, `2 พฤศจิกายน 2569`. A 2-digit year is then
  // Buddhist-era.
  m = /^(\d{1,2})[-\s]*([฀-๿.]+?)[-\s]*(\d{2}|\d{4})$/.exec(s);
  if (m) {
    const name = m[2].replace(/\./g, '');
    const month = Math.max(THAI_MONTHS.indexOf(name), THAI_MONTH_NAMES.indexOf(name)) + 1;
    const year = m[3].length === 2 ? 2500 + Number(m[3]) : Number(m[3]);
    if (month > 0) return [year, month, Number(m[1])];
  }
  return undefined;
}

/**
 * A number or numeric text; with `percentText`, `50%` reads as 50. ExcelJS hands a number in a date-formatted cell
 * over as a Date (Planned Duration 5 shows as 05-Jan-00): before 1950 it can only be such a number, so it is read
 * back as its serial; a real date stays bad.
 */
export function parseNumber(value: CellValue, percentText = false, date1904 = false): Parsed<number> {
  const v = plainValue(value);
  if (v === null || (typeof v === 'string' && v.trim() === '')) return { bad: false };
  if (typeof v === 'number') return Number.isFinite(v) ? { value: v, bad: false } : { bad: true };
  if (v instanceof Date) {
    const t = v.getTime();
    // The inverse of ExcelJS's serial → Date conversion.
    const serial = Math.round((t / MS_PER_DAY - (date1904 ? EXCEL_EPOCH_1904 : EXCEL_EPOCH)) * 1e6) / 1e6;
    return Number.isFinite(serial) && serial >= 0 && t < FIRST_PLAN_DAY ? { value: serial, bad: false } : { bad: true };
  }
  if (typeof v !== 'string') return { bad: true };
  let s = v.trim();
  if (percentText && s.endsWith('%')) s = s.slice(0, -1).trim();
  return /^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(s) ? { value: Number(s), bad: false } : { bad: true };
}

/** A day unit after a duration: `5d`, `5 d`, `1 day`, `5 Days`, `5 วัน`, MS Project's estimated `5 days?`. */
const DAY_UNIT = /^\s*(\d+(?:\.\d*)?|\.\d+)\s*(?:d|days?|วัน)\s*\??\s*$/i;

/** An hour unit after an hours plan's duration (§4.7, §5.14): `5h`, `5 hr`, `5 hrs`, `5 hours`, `5 ชม.`, `5 ชั่วโมง`. */
const HOUR_UNIT = /^\s*(\d+(?:\.\d*)?|\.\d+)\s*(?:h|hrs?|hours?|ชม\.?|ชั่วโมง)\s*$/i;

/**
 * Planned Duration: a number of working days from 0 to MAX_DAYS, also with a day unit (`unitRemoved`). A negative or
 * huge number is as bad as text: a typo can't stretch the plan over centuries. `hoursPerDay`: an hours plan's
 * (§5.14), whose durations are hours (also with an hour unit) and a day unit Hours per Day hours.
 */
export function parseDuration(value: CellValue, date1904 = false, hoursPerDay?: number): Parsed<number> {
  const v = plainValue(value);
  const unit = typeof v === 'string' ? DAY_UNIT.exec(v) : null;
  const hourUnit = hoursPerDay !== undefined && typeof v === 'string' ? HOUR_UNIT.exec(v) : null;
  const p: Parsed<number> = unit
    ? { value: Number(unit[1]) * (hoursPerDay ?? 1), bad: false, unitRemoved: true }
    : hourUnit
      ? { value: Number(hourUnit[1]), bad: false, unitRemoved: true }
      : parseNumber(value, false, date1904);
  const max = hoursPerDay === undefined ? MAX_DAYS : MAX_DAYS * hoursPerDay;
  return p.value !== undefined && (p.value < 0 || p.value > max) ? { bad: true } : p;
}

/** An Excel number format that shows a date (d, m or y outside quotes and brackets). */
export function isDateFormat(numFmt: string | undefined): boolean {
  return !!numFmt && /[dmy]/i.test(numFmt.replace(/"[^"]*"|\[[^\]]*\]/g, ''));
}

/** A percent number format: `%` outside quoted text, [..] sections and escaped characters (`0"%"` is not one). */
export function isPercentFormat(numFmt: string | undefined): boolean {
  return !!numFmt && numFmt.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '').includes('%');
}

/**
 * Progress in percent (§4.7): a fraction in a % cell (0.5 → 50, 1.05 → 105), a number, or text such as `50%`. A whole number
 * above 1 in a % cell is a percentage typed before the cell had that format.
 */
export function parseProgress(value: CellValue, numFmt: string | undefined, date1904 = false): Parsed<number> {
  const p = parseNumber(value, true, date1904);
  const small = p.value !== undefined && (p.value <= 1 || (p.value < 10 && !Number.isInteger(p.value)));
  const fraction = small && typeof plainValue(value) === 'number' && isPercentFormat(numFmt);
  return fraction ? { value: Math.round(p.value! * 1e8) / 1e6, bad: false } : p;
}

/**
 * ISO date → the Date ExcelJS writes as that calendar day. A written date with its half (§4.8: `2026-11-03 afternoon`,
 * `2026-11-03 midday`) gets the time 12:00, which a date format hides; an hours plan's (`2026-11-03 15:00`, §5.14) its
 * time — the end of a day that runs to midnight (24:00) as 23:59, so the date stays that day.
 */
export function excelDate(d: string): Date {
  const date = new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))));
  const time = /(\d{2}):(\d{2})$/.exec(d);
  if (time) {
    const minutes = Math.min(23 * 60 + 59, Number(time[1]) * 60 + Number(time[2]));
    date.setUTCHours(Math.floor(minutes / 60), minutes % 60);
  } else if (d.length > 10) date.setUTCHours(12);
  return date;
}

/**
 * The time of day in a date cell or a serial number, in minutes after midnight; undefined for midnight or no date
 * (§4.7, §5.14: a date without a time). Seconds round to the nearest minute.
 */
export function timeOf(value: CellValue): number | undefined {
  const v = plainValue(value);
  let minutes: number | undefined;
  if (v instanceof Date && !Number.isNaN(v.getTime())) minutes = Math.round((v.getTime() - Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate())) / 60000);
  else if (typeof v === 'number' && Number.isFinite(v)) minutes = Math.round((v - Math.floor(v)) * 24 * 60);
  return minutes === undefined || minutes === 0 || minutes >= 24 * 60 ? undefined : minutes;
}

/** A time of day by itself: Excel stores one as a number below 1 (a plain 8 is eight days, which it shows as 0:00). */
export function isTimeOnly(value: CellValue): boolean {
  const v = plainValue(value);
  if (v instanceof Date) return !Number.isNaN(v.getTime()) && ['1899-12-30', '1904-01-01'].includes(utcDate(v));
  return typeof v === 'number' && v >= 0 && v < 1;
}

/** An Excel number format that shows a time and no day (`h:mm`, `[h]:mm`). */
export function isTimeFormat(numFmt: string | undefined): boolean {
  if (!numFmt) return false;
  const code = numFmt.replace(/"[^"]*"|\\./g, '').replace(/\[(h+|m+|s+)\]/gi, '$1').replace(/\[[^\]]*\]/g, '');
  return /[hs]/i.test(code) && !/[dy]/i.test(code);
}

/** Exactly 12:00 (§4.7): a date cell at noon, or a serial number ending in .5. Any other time is not a half day. */
export function isNoon(value: CellValue): boolean {
  const v = plainValue(value);
  if (v instanceof Date) {
    return !Number.isNaN(v.getTime()) && v.getUTCHours() === 12 && v.getUTCMinutes() === 0 && v.getUTCSeconds() === 0 && v.getUTCMilliseconds() === 0;
  }
  return typeof v === 'number' && Number.isFinite(v) && v - Math.floor(v) === 0.5;
}

/**
 * A date cell on the written date's day, perhaps with a time of day (a night-shift start at 19:00): Save keeps such a
 * cell as it is while its day is unchanged — and, with `halves` (Planned Start, §4.8), while 12:00 still says whether
 * the task starts in the afternoon.
 */
export function keepsTime(original: CellValue, written: string, halves = false): boolean {
  if (!(original instanceof Date) || Number.isNaN(original.getTime()) || utcDate(original) !== written.slice(0, 10)) return false;
  return !halves || isNoon(original) === written.length > 10;
}

/**
 * An hours plan's Planned Start cell (§4.8, §5.14): kept as it is while it is on the written day and its time falls in the
 * same hour as the written time (a start at 10:30 stays while the task starts in the 10:00 hour).
 */
export function keepsHour(original: CellValue, written: string, t: TimeSettings): boolean {
  if (!(original instanceof Date) || Number.isNaN(original.getTime()) || utcDate(original) !== written.slice(0, 10)) return false;
  const m = /(\d{2}):(\d{2})$/.exec(written);
  const hourOf = (minutes: number | undefined) => startIndexAt(minutes ?? t.workStart, t);
  return hourOf(timeOf(original)) === hourOf(m ? Number(m[1]) * 60 + Number(m[2]) : undefined);
}

/** An hours plan's actual date cell: kept while it says the written moment to the minute, for it is a record (§4.8, §5.14). */
export const keepsMinute = (original: CellValue, written: string): boolean =>
  original instanceof Date && Math.round(original.getTime() / 60000) === excelDate(written).getTime() / 60000;
