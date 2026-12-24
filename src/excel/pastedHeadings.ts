// The column names of a table copied from Excel (SPEC §7.15), and whether the values below a name can be what it says.
// Pure. These names are for pasting only: a file is read by schema.ts, where they could turn a user's own column into
// Assigned or ID.
import type { Calendar } from '../engine/calendar';
import type { ISODate } from '../engine/types';
import { parseDuration } from './cells';
import { hasValue, isBlankCell, isExcelError } from './clipboardText';
import { looksLikeDate, readDate, type DateOrder } from './pastedDates';
import { fieldOfHeader, headerKey, type TaskField } from './schema';

/** The task values a pasted column can hold. `id`: the row's number in the list, which the others' links name. */
export const PASTE_FIELDS = ['name', 'assigned', 'plannedStart', 'plannedDuration', 'plannedFinish', 'remarks', 'level', 'id', 'predecessors'] as const;
export type PasteField = (typeof PASTE_FIELDS)[number];
/** What a column is used for: a field, one of the plan's own columns, or nothing (''). */
export type ColumnUse = PasteField | `extra:${string}` | '';

/** Start, Duration and Finish: they place a task, and a major task takes them from its tasks (§5.12). */
export const PLANNED: readonly PasteField[] = ['plannedStart', 'plannedDuration', 'plannedFinish'];
export const isPlanned = (use: string): boolean => (PLANNED as readonly string[]).includes(use);

/** What the plan says about how to read a paste. */
export interface PasteContext {
  /** Project Start: two-digit years and dates without a year are the nearest to it. */
  near: ISODate;
  order: DateOrder;
  /** An hours plan's Hours per Day (§5.14). */
  hoursPerDay?: number;
  /** Its working days and hours; without it every day counts. */
  calendar?: Calendar;
  /** Its assignees and resources. */
  people: readonly string[];
  /** The headings of its own columns. */
  ownColumns: readonly string[];
  /** Those of them that hold nothing but numbers. */
  numberColumns?: ReadonlySet<string>;
}

const words = (...names: string[]) => names.map(headerKey);

/** Heading names besides the Tasks sheet's own (§4.3), best first. */
const MORE_NAMES: readonly [PasteField, readonly string[]][] = [
  ['name', words('Activity', 'Activity Name', 'กิจกรรม', 'Task Description', 'Activity Description', 'Work Description', 'Job Description', 'Description of Work', 'Scope of Work', 'รายละเอียดงาน', 'รายการงาน', 'ขั้นตอน', 'Description', 'รายการ', 'รายละเอียด', 'งาน', 'Item', 'Job', 'Work', 'Scope')],
  ['assigned', words('Responsible', 'Responsible Person', 'Resource Names', 'RP', 'Resp', 'Contractor', 'ผู้รับผิดชอบ', 'ผู้รับเหมา', 'ผู้ดำเนินการ', 'หน่วยงาน', 'Crew', 'Team', 'ทีม', 'ทีมงาน')],
  ['plannedStart', words('Start Date', 'Plan Start Date', 'Planned Start Date', 'วันที่เริ่ม', 'วันเริ่ม', 'วันที่เริ่มต้น', 'เริ่ม', 'เริ่มต้น', 'Begin', 'From', 'ตั้งแต่', 'จาก')],
  ['plannedFinish', words('End', 'End Date', 'Finish Date', 'Plan End', 'Planned End', 'Planned Finish Date', 'วันที่สิ้นสุด', 'วันสิ้นสุด', 'สิ้นสุด', 'วันที่แล้วเสร็จ', 'วันที่เสร็จ', 'วันที่เสร็จสิ้น', 'วันเสร็จ', 'กำหนดเสร็จ', 'แล้วเสร็จ', 'เสร็จสิ้น', 'เสร็จ', 'Completion Date', 'Completion', 'Complete', 'Due Date', 'Until', 'To', 'ถึง')],
  ['plannedDuration', words('Days', 'Dur', 'Original Duration', 'Duration Days', 'Working Days', 'No. of Days', 'ระยะเวลา', 'จำนวนวัน', 'Hours', 'Hrs', 'จำนวนชั่วโมง')],
  ['id', words('ลำดับ', 'ลำดับที่', 'ที่', 'Activity ID', 'WBS', 'Item', 'Item No', 'Task No', 'Activity No', 'S/N')],
  ['remarks', words('Note', 'หมายเหตุ')],
];

export interface HeadingName {
  field: TaskField;
  rank: number;
}

/** A heading without text in parentheses, case, spaces and a final `.` `:` or `*`. */
const nameKey = (heading: string) => headerKey(heading.replace(/\([^)]*\)/g, ' ')).replace(/[.:*]+$/, '');

function namesOfKey(key: string): HeadingName[] {
  const own = fieldOfHeader(key);
  const more = MORE_NAMES.flatMap(([field, names]) => (names.includes(key) ? [{ field, rank: 1 + names.indexOf(key) }] : []));
  // Over a list of work, "Scope" is the task.
  return [...(own && own !== 'scope' ? [{ field: own, rank: 0 }] : []), ...more.sort((a, b) => a.rank - b.rank)];
}

/** Every value a heading can stand for, the best name first ("Item" is the number of a row, or its task). */
export function namesOf(heading: string): HeadingName[] {
  const whole = namesOfKey(nameKey(heading));
  if (whole.length > 0) return whole;
  // The same name in two languages: "No. / ลำดับ", "Responsible" over "ผู้รับผิดชอบ".
  const [first = [], ...others] = heading.split(/[/\n]/).filter((part) => !isBlankCell(part)).map((part) => namesOfKey(nameKey(part)));
  return others.length === 0 ? [] : first.filter(({ field }) => others.every((names) => names.some((n) => n.field === field)));
}

/** The plan's own column a heading names (§4.3), as its tasks keep it. */
export const ownColumn = (heading: string, { ownColumns }: PasteContext): string | undefined => (isBlankCell(heading) ? undefined : ownColumns.find((key) => headerKey(key) === headerKey(heading)));

/** `other`: a unit the app doesn't have. */
export type DurationUnit = 'h' | 'd' | 'other';

const HOURS = /^(h|hrs?|hours?|ชม|ชั่วโมง|จำนวนชั่วโมง)$/;
const DAYS = /^(d|days?|วัน|จำนวนวัน|(duration|working|no\.of)days)$/;
const OTHER = /^(weeks?|wks?|months?|minutes?|mins?|shifts?|สัปดาห์|เดือน|นาที|กะ)$/;

/** The unit a word names, in a heading or behind a number: `hrs.`, `working days`, `วันทำงาน`. */
function unitNamed(word: string): DurationUnit | undefined {
  const unit = headerKey(word.replace(/^\s*(working|work|calendar)[\s-]*(?=[a-z])|(ทำงาน|ทำการ)\s*$/gi, '')).replace(/\.$/, '');
  return OTHER.test(unit) ? 'other' : HOURS.test(unit) ? 'h' : DAYS.test(unit) ? 'd' : undefined;
}

/** The unit a Duration heading gives its plain numbers: `Duration (hrs)`, `Days`, `ระยะเวลา (วันทำงาน)`. */
export function unitOfHeading(heading: string): DurationUnit | undefined {
  const name = nameKey(heading);
  return unitNamed(/\(([^)]*)\)/.exec(heading)?.[1] ?? '') ?? (HOURS.test(name) ? 'h' : DAYS.test(name) ? 'd' : undefined);
}

/**
 * A pasted duration in the plan's unit, as it was written (`1,5 days`, `3 hrs.`), or undefined when it isn't one. `unit`:
 * the heading's, for a number without its own. Hours can't be read in a days plan, as in a file (§4.7).
 */
export function exactDuration(text: string, hoursPerDay?: number, unit?: DurationUnit): number | undefined {
  const amount = text.trim().replace(/^(\d+),(\d{1,2})(?!\d)/, '$1.$2').replace(/[^\d.,\s]\D*$/, (word) => unitNamed(word) ?? word);
  return parseDuration(unit && /^[\d.]+$/.test(amount) ? `${amount} ${unit}` : amount, false, hoursPerDay).value;
}

/** The same in the plan's steps: half days, or whole hours. */
export function readDuration(text: string, hoursPerDay?: number, unit?: DurationUnit): number | undefined {
  const value = exactDuration(text, hoursPerDay, unit);
  return value === undefined ? undefined : hoursPerDay === undefined ? Math.round(value * 2) / 2 : Math.round(value);
}

/** Whether a value can be what a heading above it says. */
export function fits(field: TaskField, text: string, ctx: PasteContext): boolean {
  const isDate = () => readDate(text, ctx.order, ctx.near) !== undefined;
  switch (field) {
    case 'plannedStart':
    case 'plannedFinish':
      return isDate() || looksLikeDate(text); // one that can't be read turns red, instead of leaving its column out
    case 'plannedDuration':
      return /^\s*[\d.]/.test(text) && !isDate();
    case 'name':
      return /[a-z\u0e01-\u0e2e]/i.test(text) && !isDate() && !looksLikeDate(text);
    case 'assigned':
      return !/^\s*[\d.,]+\s*$/.test(text) && !isDate(); // "Resource" over 6 is a head count
    case 'id':
      return /^\s*\d+\s*$/.test(text);
    case 'level':
      return /^\s*[1-8]\s*$/.test(text);
    default:
      return true;
  }
}

/** The columns of a table, and what a column's cells hold. */
export const columnsOf = (rows: readonly string[][]) => Array.from({ length: Math.max(0, ...rows.map((r) => r.length)) }, (_, c) => c);
export const valuesIn = (rows: readonly string[][], c: number) => rows.map((r) => r[c]).filter(hasValue);

/** Whether a column's cells can be what its heading says: one value that fits is enough (the others show as unreadable). */
export function columnFits(field: TaskField, rows: readonly string[][], c: number, ctx: PasteContext): boolean {
  const values = valuesIn(rows, c);
  if (values.some((v) => fits(field, v, ctx))) return true;
  // With nothing but #### the heading is all there is, so the dialog can say that its dates can't be read.
  return (values.length === 0 ? field !== 'name' : isPlanned(field)) && rows.some((r) => isExcelError(r[c] ?? ''));
}

/** Rows of the paste that hold the column names, first and last (they can take two rows). */
export interface Heading {
  first: number;
  last: number;
}

const HEADING_ROWS = 10; // how far down the names may start
/** Values a first task would have below their names, where a second row of names has none. */
const MEASURED: readonly TaskField[] = ['id', 'level', ...PLANNED];

/**
 * §7.15 Heading row: the one with the most known names over values that fit them; else one with nothing but known names;
 * else one with a word over every date or number.
 */
export function findHeading(rows: readonly string[][], ctx: PasteContext): Heading | undefined {
  const known = (i: number) => {
    const below = rows.slice(i + 1);
    const names = (rows[i] ?? []).flatMap((cell, c): string[] => {
      const field = namesOf(cell).find((n) => columnFits(n.field, below, c, ctx))?.field;
      const own = field ?? ownColumn(cell, ctx);
      return own !== undefined && (field || valuesIn(below, c).length > 0) ? [own] : [];
    });
    return new Set(names).size;
  };
  const counts = rows.slice(0, HEADING_ROWS).map((_, i) => known(i));
  const most = Math.max(0, ...counts);
  if (most >= 2) {
    const best = counts.indexOf(most);
    // Plan / Actual over Start / Finish: a neighbouring row with two names of its own belongs to the heading. A first
    // task called "Start", by "Contractor", doesn't: its number or its date stands below the name for it.
    const isTask = (i: number) => (rows[i] ?? []).some((v, c) => hasValue(v) && namesOf(rows[best]![c] ?? '').some(({ field }) => MEASURED.includes(field) && fits(field, v, ctx)));
    const isNames = (i: number) => !isTask(i) && new Set((rows[i] ?? []).flatMap((cell) => namesOf(cell).slice(0, 1).map((n) => n.field))).size >= 2;
    return { first: best > 0 && isNames(best - 1) ? best - 1 : best, last: isNames(best + 1) ? best + 1 : best };
  }
  // Activity, Start and Finish over times of day, or over "Day 1".
  const names = rows.slice(0, HEADING_ROWS).findIndex((r) => {
    const fields = r.filter((v) => !isBlankCell(v)).map((v) => namesOf(v).map((n) => n.field));
    return fields.every((f) => f.length > 0) && new Set(fields.map((f) => f[0])).size >= 3;
  });
  if (names >= 0) return { first: names, last: names };

  const first = rows.findIndex((r) => r.some((v) => !isBlankCell(v)));
  const isAmount = (v: string) => readDate(v, ctx.order, ctx.near) !== undefined || readDuration(v, ctx.hoursPerDay) !== undefined;
  const amounts = columnsOf(rows).filter((c) => {
    const below = valuesIn(rows.slice(first + 1), c);
    return below.filter(isAmount).length > below.length / 2;
  });
  const over = amounts.map((c) => rows[first]?.[c]).filter((v): v is string => hasValue(v) && !isAmount(v));
  // A different word over each: a first task whose dates are both "TBA" is no heading.
  const distinct = new Set(over.map((v) => v.trim().toLowerCase())).size;
  return amounts.length >= 2 && distinct === amounts.length ? { first, last: first } : undefined;
}

/** Each column's name: the lowest one of the heading's rows; '' without a heading. */
export function headingCells(rows: readonly string[][], heading: Heading | undefined): string[] {
  const lines = heading ? rows.slice(heading.first, heading.last + 1) : [];
  return columnsOf(rows).map((c) => lines.reduce((name, r) => (isBlankCell(r[c]) ? name : r[c]!.trim()), ''));
}

/** The word over each Start, Finish or Days, merged over its columns in the row above the names: Plan, or Actual; '' without one. */
export function headingBands(rows: readonly string[][], heading: Heading | undefined): string[] {
  const names = headingCells(rows, heading);
  const isDated = (c: number) => namesOf(names[c]!).some(({ field }) => isPlanned(field));
  const above = heading ? rows.slice(Math.max(0, heading.first - 1), heading.last).reverse() : [];
  return names.map((_, c) => {
    if (!isDated(c)) return '';
    for (const r of above) {
      let at = c;
      while (at > 0 && isBlankCell(r[at])) at--;
      const word = (r[at] ?? '').trim();
      if (!isBlankCell(word) && isDated(at) && word !== names[at]) return word; // over another column it is a title
    }
    return '';
  });
}

/** The rows below the heading (all of them without one), blank ones left out. */
export const dataRows = (rows: readonly string[][], heading: Heading | undefined) =>
  rows.slice(heading ? heading.last + 1 : 0).filter((r) => r.some((v) => !isBlankCell(v)));

/** The columns that hold something below the heading: the others aren't shown. */
export function usedColumns(rows: readonly string[][], heading: Heading | undefined): number[] {
  const data = dataRows(rows, heading);
  return columnsOf(rows).filter((c) => data.some((r) => !isBlankCell(r[c])));
}
