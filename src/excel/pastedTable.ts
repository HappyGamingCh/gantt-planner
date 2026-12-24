// A table copied from Excel (SPEC §7.15): what each of its columns holds, and one task per row. Pure.
import { createCalendar } from '../engine/calendar';
import { toDayNumber } from '../engine/dates';
import { MAX_LEVEL } from '../engine/outline';
import { finishSlotOf, startSlotOf } from '../engine/schedule';
import { cleanName } from './cells';
import { hasValue, isBlankCell } from './clipboardText';
import { areOutline, OUTLINE, outlineLevel, SECTION } from './outlineNumbers';
import { readDate, type PastedDate } from './pastedDates';
import {
  columnFits,
  columnsOf,
  dataRows,
  exactDuration,
  fits,
  headingBands,
  headingCells,
  isPlanned,
  namesOf,
  ownColumn,
  PASTE_FIELDS,
  readDuration,
  unitOfHeading,
  usedColumns,
  valuesIn,
  type ColumnUse,
  type Heading,
  type PasteContext,
  type PasteField,
} from './pastedHeadings';

type Kind = 'date' | 'number' | 'outline' | 'text' | 'none';
/** An amount or a percentage: 1,250.00, 50%. */
const AMOUNT = /^-?[\d.,\s]+%?$/;

/** What most of a column's values are; amounts are none of these, so they can't be taken for names. */
function kindOf(values: readonly string[], ctx: PasteContext): Kind {
  const most = (test: (v: string) => boolean) => values.filter(test).length > values.length / 2;
  if (values.length === 0) return 'none';
  if (most((v) => readDate(v, ctx.order, ctx.near) !== undefined)) return 'date';
  if (most((v) => readDuration(v, ctx.hoursPerDay) !== undefined)) return 'number';
  if (most((v) => OUTLINE.test(v.trim()))) return 'outline';
  return most((v) => !AMOUNT.test(v.trim())) ? 'text' : 'none';
}

/** Whether some column holds text, so the table can have task names at all. */
export const hasText = (rows: readonly string[][], ctx: PasteContext): boolean => columnsOf(rows).some((c) => kindOf(valuesIn(rows, c), ctx) === 'text');

const ACTUAL = /actual|จริง/i;
/** Whether numbers are a running one, each one more than the one above; two durations can be 1 and 2. */
const isRunning = (values: readonly string[]) => values.length > 2 && values.every((v, i) => i === 0 || Number(v) === Number(values[i - 1]) + 1);

/** §7.15: what each column is, by its heading and then by its values. */
export function guessColumns(rows: readonly string[][], heading: Heading | undefined, ctx: PasteContext): ColumnUse[] {
  const names = headingCells(rows, heading);
  const bands = headingBands(rows, heading);
  const data = dataRows(rows, heading);
  const uses: ColumnUse[] = names.map(() => '');
  const columns = usedColumns(rows, heading);
  const free = new Set(columns);
  const values = columns.reduce((all, c) => all.set(c, valuesIn(data, c)), new Map<number, string[]>());
  const kinds = new Map(columns.map((c) => [c, kindOf(values.get(c)!, ctx)]));
  const people = new Set(ctx.people.map((p) => p.toLowerCase()));
  const isPerson = (name: string) => people.has(cleanName(name).toLowerCase());
  const put = (c: number | undefined, use: ColumnUse) => {
    if (c === undefined) return;
    uses[c] = use;
    free.delete(c);
  };
  const has = (use: PasteField) => uses.includes(use);
  const freeOf = (kind: Kind) => [...free].filter((c) => kinds.get(c) === kind);
  /** Never the plan's dates: "Start (Actual)", or Start under Actual. */
  const isActual = (c: number) => ACTUAL.test(names[c]!) || ACTUAL.test(bands[c]!);

  // 1. By name, the best name first. A value the dialog doesn't take (progress, an actual date) sets its column aside.
  const named = columns.flatMap((c) => namesOf(names[c]!).map((n) => ({ c, ...n }))).sort((a, b) => a.rank - b.rank || a.c - b.c);
  for (const { c, field, rank } of named) {
    // A name known only here names the plan's own column, if it has one called so; but a table has to have a Task.
    const isOwn = rank > 0 && field !== 'name' && ownColumn(names[c]!, ctx) !== undefined;
    if (!free.has(c) || isOwn) continue;
    if (!(PASTE_FIELDS as readonly string[]).includes(field)) free.delete(c);
    else if (!has(field as PasteField) && !(isPlanned(field) && isActual(c)) && columnFits(field, data, c, ctx)) put(c, field as PasteField);
  }
  for (const c of [...free]) {
    const own = ownColumn(names[c]!, ctx);
    if (own !== undefined && !uses.includes(`extra:${own}`)) put(c, `extra:${own}`);
  }

  // 2. Task: the text column that says the most (tags are short, crews repeat), left of the dates when one is there.
  const dates = columns.filter((c) => kinds.get(c) === 'date');
  if (!has('name')) {
    const rather = (some: number[], is: (c: number) => boolean) => (some.some(is) ? some.filter(is) : some);
    let text = freeOf('text').filter((c) => values.get(c)!.length >= data.length / 2);
    text = rather(text, (c) => values.get(c)!.some((v) => fits('name', v, ctx))); // not Mon-02-Nov-26
    text = rather(text, (c) => !values.get(c)!.every((v) => isPerson(v) || v.split(/[,;]/).every(isPerson)));
    text = rather(text, (c) => dates.length === 0 || c < dates[0]!);
    const said = (c: number) => [...new Set(values.get(c)!.map((v) => v.trim()))].reduce((n, v) => n + v.length, 0);
    put(text.sort((a, b) => said(b) - said(a))[0], 'name');
  }
  const task = uses.indexOf('name');

  // 3. Outline numbers left of Task are its Level, under "No." or in the plan's own WBS too. Titles and totals have none.
  if (task >= 0 && !has('level')) {
    const tasks = data.filter((r) => hasValue(r[task]));
    const outline = columns.find((c) => {
      const v = valuesIn(tasks, c);
      const isNumber = namesOf(names[c]!).some((n) => n.field === 'id');
      return c < task && (free.has(c) || isNumber) && v.length >= tasks.length / 2 && areOutline(v, isNumber);
    });
    put(outline, 'level');
  }

  // 4. Dates no heading names are the start and the finish: left out, they would be lost unseen.
  const [start, finish] = dates.filter((c) => free.has(c) && !isActual(c));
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
    // The rows' own numbers can agree with short tasks by chance: those running on, and those in front of the task and its
    // dates, unless they have a unit (2 days).
    const isOwn = (c: number) => isRunning(values.get(c)!) || (c < Math.min(task, s, f) && values.get(c)!.some((v) => /^[\d.,\s]+$/.test(v)));
    if (s >= 0 && f >= 0) put(agreeingColumn(data, s, f, numbers.filter((c) => !isOwn(c)), ctx), 'plannedDuration');
    else {
      const right = numbers.filter((c) => c > task);
      if (right.length === 1) put(right[0], 'plannedDuration');
    }
  }
  if (!has('assigned')) put(freeOf('text').find((c) => values.get(c)!.some((v) => v.split(/[,;]/).some(isPerson))), 'assigned');
  return uses;
}

/**
 * The number column that says in most rows how long it is from one date to the other: in days, 0 or a half on one day, or in
 * hours where the dates of an hours plan have times. Counted through, or only the days and hours the plan works.
 */
function agreeingColumn(data: readonly string[][], start: number, finish: number, numbers: readonly number[], ctx: PasteContext): number | undefined {
  const cal = ctx.calendar ?? createCalendar([]);
  const dated = data.flatMap((row) => {
    const [s, f] = [start, finish].map((c) => readDate(row[c] ?? '', ctx.order, ctx.near));
    if (!s || !f) return [];
    const days = toDayNumber(f.date) - toDayNumber(s.date);
    if (cal.time.unit !== 'Hours' || (s.time ?? f.time) === undefined) return [{ row, inHours: false, through: days + 1, worked: cal.countWorkdays(s.date, f.date) }];
    const worked = cal.countSlots(startSlotOf(cal, s.date, false, s.time), finishSlotOf(cal, f.date, false, f.time));
    return [{ row, inHours: true, through: days * 24 + Math.round(((f.time ?? 0) - (s.time ?? 0)) / 60), worked }];
  });
  const agreeing = (c: number, count: 'through' | 'worked') =>
    dated.filter(({ row, inHours, [count]: length }) => {
      const amount = readDuration(row[c] ?? '', ctx.hoursPerDay);
      if (amount === undefined || inHours) return amount === length;
      const days = amount / (ctx.hoursPerDay ?? 1);
      return Math.ceil(days) === length || (days === 0 && length === 1);
    }).length;
  const most = (c: number) => Math.max(agreeing(c, 'through'), agreeing(c, 'worked'));
  const best = [...numbers].sort((a, b) => most(b) - most(a))[0];
  return best !== undefined && most(best) > dated.length / 2 ? best : undefined;
}

/** A row that adds up the ones above it. */
const TOTAL = /^((sub|grand)[ -]?)?totals?\b|^sum\b|^รวม/i;
/** Whether a name says no more than that (`Total days` neither): such a row is no task. */
export const isTotal = (name: string): boolean => /^(((sub|grand)[ -]?)?totals?( (days|hours|duration))?|sum|รวม(ทั้งสิ้น|ทั้งหมด|จำนวน|วัน|ชั่วโมง)*)\s*:?$/i.test(name.trim());

/** A name without MS Project's units (`Crew A[2]`, `Crew A[50%]`: two and a half of them), unless the plan has someone called so. */
export const withoutUnits = (name: string, people: readonly string[]): string =>
  people.some((p) => p.toLowerCase() === cleanName(name).toLowerCase()) ? name : name.replace(/\[\d[^\]]*\]\s*$/, '');

/**
 * Where a row without a Task has its name: left of Task, as its only text (a heading merged across the row, as in a file,
 * §4.7); -1 when it has none. With dates or days beside it (Primavera's bands) only right above a task, and never a total.
 */
function titleColumn(row: readonly string[], next: readonly string[] | undefined, task: number, ctx: PasteContext): number {
  const filled = row.flatMap((v, c) => (hasValue(v) ? [c] : []));
  const isAmount = (v: string) => readDate(v, ctx.order, ctx.near) !== undefined || readDuration(v, ctx.hoursPerDay) !== undefined || AMOUNT.test(v.trim());
  const [at, ...others] = filled.length === 1 ? filled : filled.filter((c) => !isAmount(row[c]!));
  if (at === undefined || others.length > 0 || at > task || OUTLINE.test(row[at]!.trim())) return -1;
  return filled.length === 1 || (hasValue(next?.[task]) && !TOTAL.test(row[at]!.trim())) ? at : -1;
}

/**
 * The Levels of numbered rows. A title over them has no number: it goes one above the lowest, and when the numbers start
 * at the top themselves, they go one down. A note below the last task is at the top: in the group above it would move
 * that group's dates. A task without a number (undefined) goes with the deeper of its neighbours among outline numbers;
 * in a Level column it stays blank, to be read as in a file (§4.7).
 */
function levelsOf(rows: readonly { number: number | undefined; title: boolean }[], isOutline: boolean): (number | undefined)[] {
  const numbers = rows.flatMap((r) => (r.number === undefined ? [] : [r.number]));
  if (numbers.length === 0) return rows.map(() => undefined);
  const top = Math.min(...numbers);
  const last = rows.findLastIndex((r) => !r.title);
  const down = top === 1 && rows.some((r, i) => r.title && i < last) ? 1 : 0;
  const nextTo = (i: number, step: 1 | -1): number => {
    const row = rows[i + step];
    return !row || row.title ? 0 : (row.number ?? nextTo(i + step, step));
  };
  return rows.map(({ number, title }, i) => {
    if (title) return i < last ? Math.max(1, top - 1) : 1;
    const own = number ?? (isOutline ? Math.max(nextTo(i, -1), nextTo(i, 1)) : 0);
    return own === 0 ? undefined : Math.min(MAX_LEVEL, own + down);
  });
}

/** A value of one of the plan's own columns: a number when it is one and nothing is lost (not 007 or 1.10), or in a column of numbers. */
function ownValue(text: string, ofNumbers: boolean): string | number {
  const plain = /^-?[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(text) ? text.replace(/,/g, '') : text; // 1,250.50
  const exact = plain.replace(/\D/g, '').length <= 15 && (ofNumbers || String(Number(plain)) === plain); // Excel keeps 15 digits
  return /^-?(0|[1-9]\d*)(\.\d+)?$/.test(plain) && exact ? Number(plain) : text;
}

/** The number of a row of the list, which links name: "A" is a section's letter, none. */
export const rowNumber = (text: string | undefined): number | undefined => (/^\s*\d+\s*$/.test(text ?? '') ? Number(text) : undefined);

/** A pasted row as a task, before it has a place, an ID and links. */
export interface PastedRow {
  name: string;
  assigned: string[];
  start?: PastedDate;
  finish?: PastedDate;
  /** In the plan's unit. */
  duration?: number;
  /** The same before it was rounded to half days or whole hours. */
  unrounded?: number;
  level?: number;
  /** Its number in the pasted list, which the links of the other rows name. */
  no?: number;
  predecessors: string;
  remarks: string;
  /** Values of the plan's own columns. */
  extra: Record<string, string | number>;
  /** The row as pasted (a title without its own cell: it stands under Task), and the columns whose value can't be read. */
  cells: string[];
  unreadable: number[];
}

export interface PastedRows {
  rows: PastedRow[];
  /** Rows with values but without a task's name, totals among them: left out. */
  nameless: number;
  /**
   * Rows with only a name before a row with values, or among outline numbers without one before a row at the top: major
   * tasks if the user says so (0: nothing to ask).
   */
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
  // The unit of the table's durations is that of its lags, also when the durations themselves aren't used.
  const unit = unitOfHeading(names[columnOf('plannedDuration')] ?? names.find((name) => namesOf(name).some((n) => n.field === 'plannedDuration')) ?? '');
  const cellOf = (r: { cells: string[] }, use: PasteField) => (r.cells[columnOf(use)] ?? '').trim();
  const isSum = (cells: string[]) => isTotal(cells[task] ?? '') && !(['plannedStart', 'plannedFinish'] as const).some((f) => hasValue(cellOf({ cells }, f)));
  const kept = task < 0 ? [] : data.map((cells, i) => ({ cells, from: isSum(cells) ? -1 : hasValue(cells[task]) ? task : titleColumn(cells, data[i + 1], task, ctx) })).filter((r) => r.from >= 0);

  // The Levels: from outline numbers or a Level column; without one, from the rows with only a name, if those are major tasks.
  const hasLevel = columnOf('level') >= 0;
  const levelTexts = kept.map((r) => (r.from === task ? cellOf(r, 'level') : ''));
  const isOutline = levelTexts.some((text) => /\d\.\d/.test(text));
  const isSection = (text: string) => isOutline && SECTION.test(text);
  const numbers = levelTexts.map((text) => (OUTLINE.test(text) ? Math.min(MAX_LEVEL, isOutline ? outlineLevel(text) : Number(text)) : undefined));
  const top = Math.min(...numbers.filter((n) => n !== undefined));

  const onlyName = kept.map((r) => r.from !== task || !(['plannedStart', 'plannedFinish', 'plannedDuration', 'assigned'] as const).some((f) => hasValue(cellOf(r, f))));
  const leads = kept.map((r, i) => onlyName[i]! && (hasLevel ? r.from === task && levelTexts[i] === '' && numbers[i + 1] === top : onlyName[i + 1] === false));
  const headings = leads.filter(Boolean).length;
  const headingFirst = headings > 0 && (hasLevel ? leads[0]! : onlyName[0]!);
  const grouped = headings > 0 && (majors ?? headingFirst);
  /** A row that names those below it: merged across the row, with a section's letter, or with only a name and no number. */
  const isTitle = (i: number) => kept[i]!.from !== task || isSection(levelTexts[i]!) || (onlyName[i]! && numbers[i] === undefined && levelTexts[i] !== '') || (grouped && leads[i]!);
  const levels = hasLevel ? levelsOf(kept.map((_, i) => ({ number: numbers[i], title: isTitle(i) })), isOutline) : grouped ? onlyName.map((only) => (only ? 1 : 2)) : [];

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
    const person = (text: string) => cleanName(withoutUnits(text, ctx.people));
    /** Links as the plan reads them: MS Project's `3FS+2 days` as `3FS+2d`, a lag without a unit in the durations' own. */
    const links = (text: string) => {
      const short = text.replace(/(\d)\s*([dh])(ays?|rs?|ours?)\b/gi, '$1$2');
      return unit ? short.replace(/([+-]\s*[\d.]*[1-9][\d.]*)(?=\s*([,;\r\n]|$))/g, `$1${unit}`) : short;
    };
    value('level', (text) => (OUTLINE.test(text) || isSection(text) ? text : undefined));
    const row: PastedRow = {
      name: cleanName(cells[from]!),
      assigned: value('assigned', (text) => text.split(/[,;]/).map(person).filter((n) => hasValue(n) && !/^\d+$/.test(n))) ?? [],
      start: value('plannedStart', date),
      finish: value('plannedFinish', date),
      duration: value('plannedDuration', (text) => readDuration(text, ctx.hoursPerDay, unit)),
      unrounded: exactDuration(cells[columnOf('plannedDuration')] ?? '', ctx.hoursPerDay, unit),
      level: levels[i],
      no: rowNumber(cells[columnOf('id')]),
      predecessors: value('predecessors', links) ?? '',
      remarks: value('remarks', (text) => text) ?? '',
      extra: {},
      cells: from === task ? cells : cells.map((v, c) => (c === from ? '' : v)),
      unreadable,
    };
    for (const use of uses) {
      if (!use.startsWith('extra:')) continue;
      const key = use.slice('extra:'.length);
      const text = value(use, (v) => v);
      if (text !== undefined) row.extra[key] = ownValue(text, ctx.numberColumns?.has(key) ?? false);
    }
    return row;
  });
  return { rows: read, nameless: task < 0 ? 0 : data.length - kept.length, headings, headingFirst };
}
