// A table copied from Excel (SPEC §7.15): its heading row, what each column holds, and one task per row. Pure. The
// heading names here are for pasting only: a file is read by schema.ts, where they could turn a user's own column into
// Assigned or ID.
import { toDayNumber } from '../engine/dates';
import { MAX_LEVEL } from '../engine/outline';
import type { ISODate } from '../engine/types';
import { cleanName, parseDuration } from './cells';
import { hasValue, isBlankCell, isExcelError } from './clipboardText';
import { readDate, type DateOrder, type PastedDate } from './pastedDates';
import { fieldOfHeader, headerKey, type TaskField } from './schema';

/** The task values a pasted column can hold. `id`: the row's number in the list, which the others' links name. */
export const PASTE_FIELDS = ['name', 'assigned', 'plannedStart', 'plannedDuration', 'plannedFinish', 'remarks', 'level', 'id', 'predecessors'] as const;
export type PasteField = (typeof PASTE_FIELDS)[number];
/** What a column is used for: a field, one of the plan's own columns, or nothing (''). */
export type ColumnUse = PasteField | `extra:${string}` | '';

/** What the plan says about how to read a paste. */
export interface PasteContext {
  /** Project Start: two-digit years and dates without a year are the nearest to it. */
  near: ISODate;
  order: DateOrder;
  /** An hours plan's Hours per Day (§5.14). */
  hoursPerDay?: number;
  /** Its assignees and resources. */
  people: readonly string[];
  /** The headings of its own columns. */
  ownColumns: readonly string[];
}

type DurationUnit = 'h' | 'd';

const words = (...names: string[]) => names.map(headerKey);

/** Heading names besides the Tasks sheet's own (§4.3), best first. */
const MORE_NAMES: readonly [PasteField, readonly string[]][] = [
  ['name', words('Activity', 'Activity Name', 'กิจกรรม', 'Task Description', 'Activity Description', 'Work Description', 'Job Description', 'Description of Work', 'Scope of Work', 'รายละเอียดงาน', 'รายการงาน', 'ขั้นตอน', 'Description', 'รายการ', 'รายละเอียด', 'งาน', 'Item', 'Job', 'Work', 'Scope')],
  ['assigned', words('Responsible', 'Responsible Person', 'Resource Names', 'RP', 'Resp', 'Contractor', 'ผู้รับผิดชอบ', 'ผู้รับเหมา', 'ผู้ดำเนินการ', 'หน่วยงาน', 'Crew', 'Team', 'ทีม', 'ทีมงาน')],
  ['plannedStart', words('Start Date', 'Plan Start Date', 'Planned Start Date', 'วันที่เริ่ม', 'วันเริ่ม', 'วันที่เริ่มต้น', 'เริ่ม', 'เริ่มต้น', 'Begin', 'From', 'ตั้งแต่', 'จาก')],
  ['plannedFinish', words('End', 'End Date', 'Finish Date', 'Plan End', 'Planned End', 'Planned Finish Date', 'วันที่สิ้นสุด', 'วันสิ้นสุด', 'สิ้นสุด', 'วันที่แล้วเสร็จ', 'วันที่เสร็จ', 'แล้วเสร็จ', 'Completion Date', 'Due Date', 'Until', 'To', 'ถึง')],
  ['plannedDuration', words('Days', 'Dur', 'Original Duration', 'ระยะเวลา', 'จำนวนวัน', 'Hours', 'Hrs', 'จำนวนชั่วโมง')],
  ['id', words('ลำดับ', 'ลำดับที่', 'ที่', 'Activity ID', 'WBS', 'Item')],
  ['remarks', words('Note', 'หมายเหตุ')],
];

const HOURS = /^(h|hrs?|hours?|ชม|ชั่วโมง|จำนวนชั่วโมง)$/;
const DAYS = /^(d|days?|วัน|จำนวนวัน)$/;

/** A heading without text in parentheses, case, spaces and a final `.` `:` or `*`. */
const nameKey = (heading: string) => headerKey(heading.replace(/\([^)]*\)/g, ' ')).replace(/[.:*]+$/, '');

/** Every value a heading can stand for, the best name first ("Item" is the number of a row, or its task). */
export function namesOf(heading: string): { field: TaskField; rank: number }[] {
  const key = nameKey(heading);
  const own = fieldOfHeader(key);
  const more = MORE_NAMES.flatMap(([field, names]) => (names.includes(key) ? [{ field, rank: 1 + names.indexOf(key) }] : []));
  // Over a list of work, "Scope" is the task.
  return [...(own && own !== 'scope' ? [{ field: own, rank: 0 }] : []), ...more.sort((a, b) => a.rank - b.rank)];
}

/** The plan's own column a heading names (§4.3), as its tasks keep it. */
const ownColumn = (heading: string, { ownColumns }: PasteContext) => (isBlankCell(heading) ? undefined : ownColumns.find((key) => headerKey(key) === headerKey(heading)));

/** The unit a Duration heading gives its plain numbers: `Duration (hrs)`, `Days`, `ระยะเวลา (วัน)`. */
export function unitOfHeading(heading: string): DurationUnit | undefined {
  const inside = headerKey(/\(([^)]*)\)/.exec(heading)?.[1] ?? '').replace(/\.$/, '');
  const found = [inside, nameKey(heading)].find((word) => HOURS.test(word) || DAYS.test(word));
  return found === undefined ? undefined : HOURS.test(found) ? 'h' : 'd';
}

/**
 * A pasted duration in the plan's unit and steps (§4.7), or undefined when it isn't one. `unit`: the heading's, for a
 * number without its own. Hours can't be read in a days plan, as in a file.
 */
export function readDuration(text: string, hoursPerDay?: number, unit?: DurationUnit): number | undefined {
  const amount = text.trim().replace(/^(\d+),(\d{1,2})$/, '$1.$2');
  const { value } = parseDuration(unit && /^[\d.]+$/.test(amount) ? `${amount} ${unit}` : amount, false, hoursPerDay);
  if (value === undefined) return undefined;
  return hoursPerDay === undefined ? Math.round(value * 2) / 2 : Math.round(value);
}

/** Outline numbers: 1, 1.1, 1.1.2, 2.0. */
const OUTLINE = /^\d+(\.\d+)*\.?$/;
/** The Level an outline number is at: 1.1.2 = 3, 1.0 = 1. */
const outlineLevel = (text: string) => text.trim().replace(/\.$/, '').replace(/(\.0+)+$/, '').split('.').length;

/** Whether a value can be what a heading above it says. */
function fits(field: TaskField, text: string, ctx: PasteContext): boolean {
  const isDate = () => readDate(text, ctx.order, ctx.near) !== undefined;
  switch (field) {
    case 'plannedStart':
    case 'plannedFinish':
      return isDate();
    case 'plannedDuration':
      return /^\s*[\d.]/.test(text) && !isDate();
    case 'name':
      return /[a-z\u0e01-\u0e2e]/i.test(text) && !isDate();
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

/**
 * Whether a column's cells can be what its heading says: one value that fits is enough (the others show as unreadable).
 * With nothing but `####` the heading is all there is, so the dialog can say that its dates can't be read.
 */
function columnFits(field: TaskField, rows: readonly string[][], c: number, ctx: PasteContext): boolean {
  const values = valuesIn(rows, c);
  return values.length > 0 ? values.some((v) => fits(field, v, ctx)) : field !== 'name' && rows.some((r) => isExcelError(r[c] ?? ''));
}

/** Rows of the paste that hold the column names, first and last (they can take two rows). */
export interface Heading {
  first: number;
  last: number;
}

const HEADING_ROWS = 10; // how far down the names may start

const columnsOf = (rows: readonly string[][]) => Array.from({ length: Math.max(0, ...rows.map((r) => r.length)) }, (_, c) => c);
const valuesIn = (rows: readonly string[][], c: number) => rows.map((r) => r[c]).filter(hasValue);

/** §7.15 Heading row: the one with the most known names over values that fit them; else one with a word over every date or number. */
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
    // Plan / Actual over Start / Finish: a neighbouring row with two names of its own belongs to the heading.
    const names = (i: number) => new Set((rows[i] ?? []).flatMap((cell) => namesOf(cell).slice(0, 1).map((n) => n.field))).size >= 2;
    const best = counts.indexOf(most);
    return { first: best > 0 && names(best - 1) ? best - 1 : best, last: names(best + 1) ? best + 1 : best };
  }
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

/** The rows below the heading (all of them without one), blank ones left out. */
export const dataRows = (rows: readonly string[][], heading: Heading | undefined) =>
  rows.slice(heading ? heading.last + 1 : 0).filter((r) => r.some((v) => !isBlankCell(v)));

/** The columns that hold something below the heading: the others aren't shown. */
export function usedColumns(rows: readonly string[][], heading: Heading | undefined): number[] {
  const data = dataRows(rows, heading);
  return columnsOf(rows).filter((c) => data.some((r) => !isBlankCell(r[c])));
}

type Kind = 'date' | 'number' | 'outline' | 'text' | 'none';

/** What most of a column's values are. */
function kindOf(values: readonly string[], ctx: PasteContext): Kind {
  const most = (test: (v: string) => boolean) => values.filter(test).length > values.length / 2;
  if (values.length === 0) return 'none';
  if (most((v) => readDate(v, ctx.order, ctx.near) !== undefined)) return 'date';
  if (most((v) => readDuration(v, ctx.hoursPerDay) !== undefined)) return 'number';
  return most((v) => OUTLINE.test(v.trim())) ? 'outline' : 'text';
}

/** Whether some column holds text, so the table can have task names at all. */
export const hasText = (rows: readonly string[][], ctx: PasteContext): boolean => columnsOf(rows).some((c) => kindOf(valuesIn(rows, c), ctx) === 'text');

/** §7.15: what each column is, by its heading and then by its values. */
export function guessColumns(rows: readonly string[][], heading: Heading | undefined, ctx: PasteContext): ColumnUse[] {
  const names = headingCells(rows, heading);
  const data = dataRows(rows, heading);
  const uses: ColumnUse[] = names.map(() => '');
  const columns = usedColumns(rows, heading);
  const free = new Set(columns);
  const values = columns.reduce((all, c) => all.set(c, valuesIn(data, c)), new Map<number, string[]>());
  const kinds = new Map(columns.map((c) => [c, kindOf(values.get(c)!, ctx)]));
  const put = (c: number | undefined, use: ColumnUse) => {
    if (c === undefined) return;
    uses[c] = use;
    free.delete(c);
  };
  const has = (use: PasteField) => uses.includes(use);
  const freeOf = (kind: Kind) => [...free].filter((c) => kinds.get(c) === kind);

  // 1. By name, the best name first. A value the dialog doesn't take (progress, an actual date) sets its column aside.
  const named = columns.flatMap((c) => namesOf(names[c]!).map((n) => ({ c, ...n }))).sort((a, b) => a.rank - b.rank || a.c - b.c);
  for (const { c, field } of named) {
    if (!free.has(c)) continue;
    if (!(PASTE_FIELDS as readonly string[]).includes(field)) free.delete(c);
    else if (!has(field as PasteField) && columnFits(field, data, c, ctx)) put(c, field as PasteField);
  }
  for (const c of [...free]) {
    const own = ownColumn(names[c]!, ctx);
    if (own !== undefined && !uses.includes(`extra:${own}`)) put(c, `extra:${own}`);
  }

  // 2. Task: the text column that says the most (tags are short, crews repeat), left of the dates when one is there.
  const dates = columns.filter((c) => kinds.get(c) === 'date');
  if (!has('name')) {
    const text = freeOf('text').filter((c) => values.get(c)!.length >= data.length / 2);
    const left = text.filter((c) => dates.length === 0 || c < dates[0]!);
    const said = (c: number) => [...new Set(values.get(c)!.map((v) => v.trim()))].reduce((n, v) => n + v.length, 0);
    put((left.length > 0 ? left : text).sort((a, b) => said(b) - said(a))[0], 'name');
  }
  const task = uses.indexOf('name');

  // 3. Outline numbers left of Task are its Level, under a "No." heading too.
  if (task >= 0 && !has('level')) {
    const outline = columns.find((c) => {
      const v = values.get(c)!;
      return c < task && (free.has(c) || uses[c] === 'id') && v.length >= data.length / 2 && v.every((x) => OUTLINE.test(x.trim())) && v.some((x) => /^\d+\.\d/.test(x.trim()));
    });
    put(outline, 'level');
  }

  // 4. Dates no heading names are the start and the finish: left out, they would be lost unseen.
  const [start, finish] = dates.filter((c) => free.has(c));
  const byName = new Set(named.map((n) => n.field)).size >= 2;
  if (!byName || !(has('plannedStart') || has('plannedFinish'))) {
    if (!has('plannedStart')) put(start, 'plannedStart');
    if (!has('plannedFinish')) put(finish, 'plannedFinish');
  }

  // 5. Without a heading row that names the columns, the duration and the assignees by their values too.
  if (byName) return uses;
  if (!has('plannedDuration')) {
    const [s, f] = [uses.indexOf('plannedStart'), uses.indexOf('plannedFinish')];
    const numbers = freeOf('number');
    if (s >= 0 && f >= 0) put(agreeingColumn(data, s, f, numbers, ctx), 'plannedDuration');
    else {
      const right = numbers.filter((c) => c > task);
      if (right.length === 1) put(right[0], 'plannedDuration');
    }
  }
  if (!has('assigned')) {
    const people = new Set(ctx.people.map((p) => p.toLowerCase()));
    put(freeOf('text').find((c) => values.get(c)!.some((v) => v.split(/[,;]/).some((name) => people.has(cleanName(name).toLowerCase())))), 'assigned');
  }
  return uses;
}

/** The number column that says what the two dates say in most rows: the days from one to the other, 0 or a half on one day. */
function agreeingColumn(data: readonly string[][], start: number, finish: number, numbers: readonly number[], ctx: PasteContext): number | undefined {
  const dated = data.flatMap((r) => {
    const [s, f] = [start, finish].map((c) => readDate(r[c] ?? '', ctx.order, ctx.near)?.date);
    return s && f ? [{ row: r, days: toDayNumber(f) - toDayNumber(s) + 1 }] : [];
  });
  const agreeing = (c: number) =>
    dated.filter(({ row, days }) => {
      const amount = readDuration(row[c] ?? '', ctx.hoursPerDay);
      const inDays = amount === undefined ? undefined : amount / (ctx.hoursPerDay ?? 1);
      return inDays !== undefined && (Math.ceil(inDays) === days || (inDays === 0 && days === 1));
    }).length;
  const best = [...numbers].sort((a, b) => agreeing(b) - agreeing(a))[0];
  return best !== undefined && agreeing(best) > dated.length / 2 ? best : undefined;
}

/** A pasted row as a task, before it has a place, an ID and links. */
export interface PastedRow {
  name: string;
  assigned: string[];
  start?: PastedDate;
  finish?: PastedDate;
  /** In the plan's unit. */
  duration?: number;
  level?: number;
  /** Its number in the pasted list, which the links of the other rows name. */
  no?: number;
  predecessors: string;
  remarks: string;
  /** Values of the plan's own columns. */
  extra: Record<string, string | number>;
  /** The row as pasted, and the columns whose value can't be read. */
  cells: string[];
  unreadable: number[];
}

export interface PastedRows {
  rows: PastedRow[];
  /** Rows with values but without a name: left out. */
  nameless: number;
  /** Rows with only a name before a row with values: major tasks if the user says so (0: nothing to ask). */
  headings: number;
  /** The list starts with such a row, so they are taken for major tasks unless the user says no. */
  headingFirst: boolean;
}

/** §7.15 Rows: one task per row that has a name. `majors`: rows with only a name are major tasks (default: headingFirst). */
export function readRows(rows: readonly string[][], heading: Heading | undefined, uses: readonly ColumnUse[], ctx: PasteContext, majors?: boolean): PastedRows {
  const names = headingCells(rows, heading);
  const columnOf = (use: PasteField) => uses.indexOf(use);
  const task = columnOf('name');
  const data = dataRows(rows, heading);
  const unit = columnOf('plannedDuration') >= 0 ? unitOfHeading(names[columnOf('plannedDuration')]!) : undefined;
  /** The column a row's name stands in: Task, or left of it when that is the row's only text (a heading merged across the row, as in a file, §4.7). */
  const nameColumn = (r: string[]): number => {
    if (hasValue(r[task])) return task;
    const filled = r.flatMap((v, c) => (hasValue(v) ? [c] : []));
    return filled.length === 1 && filled[0]! < task && !OUTLINE.test(r[filled[0]!]!.trim()) ? filled[0]! : -1;
  };
  const kept = task < 0 ? [] : data.map((cells) => ({ cells, from: nameColumn(cells) })).filter((r) => r.from >= 0);
  const cellOf = (r: { cells: string[] }, use: PasteField) => r.cells[columnOf(use)];
  const onlyName = kept.map((r) => !(['plannedStart', 'plannedFinish', 'plannedDuration', 'assigned'] as const).some((f) => hasValue(cellOf(r, f))));
  const leads = onlyName.map((only, i) => only && onlyName[i + 1] === false);
  const headings = columnOf('level') < 0 ? leads.filter(Boolean).length : 0;
  const headingFirst = headings > 0 && onlyName[0] === true;
  const grouped = headings > 0 && (majors ?? headingFirst);
  const outline = kept.some((r) => /\d\.\d/.test(cellOf(r, 'level') ?? ''));

  const read = kept.map(({ cells, from }, i): PastedRow => {
    const unreadable: number[] = [];
    /** The column's value through `parse`; one it can't read is noted. */
    const value = <T,>(use: ColumnUse, parse: (text: string) => T | undefined): T | undefined => {
      const c = uses.indexOf(use);
      const text = cells[c];
      if (c < 0 || c === from || isBlankCell(text)) return undefined;
      const parsed = hasValue(text) ? parse(text.trim()) : undefined;
      if (parsed === undefined) unreadable.push(c);
      return parsed;
    };
    const date = (text: string) => readDate(text, ctx.order, ctx.near);
    const levelOf = (text: string) => (!OUTLINE.test(text) ? undefined : Math.min(MAX_LEVEL, outline ? outlineLevel(text) : Number(text)));
    const no = cells[columnOf('id')]?.trim() ?? '';
    const row: PastedRow = {
      name: cleanName(cells[from]!),
      assigned: value('assigned', (text) => text.split(/[,;]/).map(cleanName).filter((n) => hasValue(n) && !/^\d+$/.test(n))) ?? [],
      start: value('plannedStart', date),
      finish: value('plannedFinish', date),
      duration: value('plannedDuration', (text) => readDuration(text, ctx.hoursPerDay, unit)),
      level: grouped ? (onlyName[i] ? 1 : 2) : value('level', levelOf),
      no: /^\d+$/.test(no) ? Number(no) : undefined, // "A" is a section's letter, no problem: no link can name it
      predecessors: value('predecessors', (text) => text.replace(/(\d)\s*([dh])(ays?|rs?|ours?)\b/gi, '$1$2')) ?? '', // MS Project's `3FS+2 days`
      remarks: value('remarks', (text) => text) ?? '',
      extra: {},
      cells,
      unreadable,
    };
    for (const use of uses) {
      if (!use.startsWith('extra:')) continue;
      const text = value(use, (v) => v);
      // Not 007: a number with zeros in front is a code.
      if (text !== undefined) row.extra[use.slice('extra:'.length)] = /^-?(0|[1-9]\d*)(\.\d+)?$/.test(text) ? Number(text) : text;
    }
    return row;
  });
  return { rows: read, nameless: task < 0 ? 0 : data.length - kept.length, headings, headingFirst };
}
