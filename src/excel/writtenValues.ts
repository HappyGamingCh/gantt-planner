// What Save writes in each known Tasks column (SPEC §4.8), and which text it keeps as the file has it. Shared by the
// writer, the load report (calculated Changes) and the Problems list.
import { addDays } from '../engine/dates';
import { withHalf, withTime } from '../engine/schedule';
import type { Change, ComputeResult, ISODate, Task, TaskResult } from '../engine/types';
import { cellText, excelDate, isNoon, isUncalculated, parseDate, parseDuration, parseNumber, parseProgress, timeOf } from './cells';
import type { CellValue } from './exceljs';
import type { SourceRow } from './readRows';
import type { TasksLayout } from './readTasks';
import { CALCULATED_ON_SUMMARY, COLUMN_OF, UNTITLED, type TaskColumn, type TaskField } from './schema';
import { parseScope } from './scope';

/**
 * A finish or a status date with its time. 00:00 is the end of the day before and written so: Excel's date cell at 00:00
 * is a date without a time, which reads as the end of its own day (§4.7).
 */
export const endText = (d: ISODate, minutes: number | undefined): string => (minutes === 0 ? withTime(addDays(d, -1), 24 * 60) : withTime(d, minutes));

/**
 * The value the app writes for a known column; ISO strings for date columns (with ` afternoon` / ` midday` for a half
 * day, written as 12:00, §4.8; an hours plan's with their time, `2026-11-02 15:00`, §5.14), undefined for blank.
 */
export function writtenValue(task: Task, r: TaskResult, field: TaskField): string | number | undefined {
  switch (field) {
    case 'actualStart':
      if (r.actualStart === undefined) return undefined;
      if (r.summary) return withTime(r.actualStart, r.actualStartTime); // rolled up (§5.12)
      // A milestone's is its moment, written as a finish; filled from its Actual Finish, it takes that time too (§5.5).
      if (r.plannedDuration === 0) return endText(r.actualStart, r.actualStart === task.actualStart ? task.actualStartTime : task.actualFinishTime);
      return withTime(r.actualStart, task.actualStartTime);
    case 'id':
      return task.id;
    case 'level':
      return r.level;
    case 'name':
      return task.name;
    case 'assigned':
      return task.assigned.join(', ');
    case 'actualFinish':
      if (r.summary) return r.summary.actualFinish === undefined ? undefined : endText(r.summary.actualFinish, r.actualFinishTime);
      return task.actualFinish === undefined ? undefined : endText(task.actualFinish, task.actualFinishTime);
    case 'remarks':
      return task.remarks;
    case 'scope':
      return r.scope; // a major task's is its roll-up (§5.12)
    default:
      return resultValue(r, field);
  }
}

/** A cell as a copy gives it (§7.15), in words Excel reads as the same value: a half day is 12:00, a day's end at 24:00 is 23:59. */
export function copiedText(task: Task, r: TaskResult, field: TaskField): string {
  const value = writtenValue(task, r, field);
  if (value === undefined) return '';
  if (field === 'progress') return `${value}%`;
  return COLUMN_OF[field].kind === 'date' ? String(value).replace(/ (afternoon|midday)$/, ' 12:00').replace(/24:00$/, '23:59') : String(value);
}

function resultValue(r: TaskResult, field: Exclude<TaskField, 'id' | 'level' | 'name' | 'assigned' | 'actualStart' | 'actualFinish' | 'remarks' | 'scope'>) {
  // A cancelled task has no forecast, variance or critical flag in the file (§4.8, §5.13).
  const cancelled = r.status === 'Cancelled';
  // An hours plan's start milestone still to come is at a start, its finish too; one reached is a finish, as its actual dates.
  const milestone = r.plannedDuration === 0 && !r.summary;
  const reached = milestone && r.status === 'Completed';
  switch (field) {
    case 'predecessors':
      return r.predecessorsText;
    case 'plannedStart':
      return r.plannedStartTime !== undefined ? withTime(r.plannedStart, r.plannedStartTime) : withHalf(r.plannedStart, r.plannedStartPM, 'afternoon');
    case 'plannedDuration':
      return r.plannedDuration;
    case 'plannedFinish':
      return r.plannedFinishTime !== undefined ? withTime(r.plannedFinish, r.plannedFinishTime) : withHalf(r.plannedFinish, r.plannedFinishMidday, 'midday');
    case 'progress':
      return r.progress;
    case 'actualDuration':
      return r.actualDuration;
    case 'successors':
      return r.successorsText;
    case 'status':
      return r.status;
    case 'forecastStart':
      if (cancelled) return undefined;
      if (r.forecastStartTime === undefined) return withHalf(r.forecastStart, r.forecastStartPM, 'afternoon');
      return (reached ? endText : withTime)(r.forecastStart, r.forecastStartTime);
    case 'forecastFinish':
      if (cancelled) return undefined;
      if (r.forecastFinishTime === undefined) return withHalf(r.forecastFinish, r.forecastFinishMidday, 'midday');
      return (milestone && !reached ? withTime : endText)(r.forecastFinish, r.forecastFinishTime);
    case 'variance':
      return cancelled ? undefined : r.variance;
    case 'critical':
      return r.critical ? 'Yes' : undefined;
  }
}

/** Calculated-only columns; the engine records Changes for the other calculated values (§5.3). */
const CALCULATED_ONLY = ['actualDuration', 'successors', 'status', 'forecastStart', 'forecastFinish', 'variance', 'critical'] as const;

/** Changes for calculated-only columns: what the file says now vs what Save will write. */
export function calculatedChanges(tasks: readonly Task[], layout: TasksLayout, result: ComputeResult): Change[] {
  const changes: Change[] = [];
  const hours = result.tasks.some((r) => r.plannedStartTime !== undefined); // an hours plan writes times (§5.14)
  const sources = new Map(tasks.map((t) => [t.id, t.source as SourceRow | undefined]));
  const tasksById = new Map(tasks.map((t) => [t.id, t]));
  for (const r of result.tasks) {
    const source = sources.get(r.id);
    const task = tasksById.get(r.id);
    // A major task's row also gets its roll-up in the planned columns, Progress and the actual dates (§5.12).
    const fields: readonly TaskField[] = r.summary ? [...CALCULATED_ONLY, ...CALCULATED_ON_SUMMARY] : CALCULATED_ONLY;
    for (const field of fields) {
      const column = COLUMN_OF[field];
      const c = layout.columns.get(field);
      const from = c === undefined ? undefined : comparable(source?.values[c] ?? null, column, hours, source?.styles[c]?.numFmt);
      const value = task ? writtenValue(task, r, field) : undefined;
      const to = value === '' ? undefined : value;
      // As the cell would hold it: 24:00 is written 23:59, and a start at 00:00 is a date without a time.
      if (from !== to && !(hours && column.kind === 'date' && from !== undefined && to !== undefined && sameCell(from, to))) {
        const name = field === 'variance' && hours ? 'Variance (h)' : column.header; // as its header says it (§4.8)
        changes.push({ taskId: r.id, field: name, from, to, kind: from === undefined ? 'filled' : 'corrected', reason: 'Calculated' });
      }
    }
  }
  return changes;
}

/** Whether two dates of an hours plan are the same date cell in Excel. */
const sameCell = (a: string | number, b: string | number) => /^\d{4}-/.test(String(a)) && excelDate(String(a)).getTime() === excelDate(String(b)).getTime();

/** The word a 12:00 time means in a date column (§4.7): a start in the afternoon, a finish at midday. */
const HALF_WORD: Partial<Record<TaskField, 'afternoon' | 'midday'>> = {
  plannedStart: 'afternoon',
  forecastStart: 'afternoon',
  plannedFinish: 'midday',
  forecastFinish: 'midday',
};

function comparable(value: CellValue, column: TaskColumn, hours: boolean, numFmt: string | undefined): string | number | undefined {
  const text = cellText(value).trim();
  if (text === '') return undefined;
  if (column.kind === 'date') {
    const date = parseDate(value).value;
    const word = HALF_WORD[column.field];
    if (date !== undefined && hours) return withTime(date, timeOf(value));
    return date === undefined ? text : word ? withHalf(date, isNoon(value), word) : date;
  }
  if (column.kind === 'number') return (column.field === 'progress' ? parseProgress(value, numFmt) : parseNumber(value)).value ?? text;
  return text;
}

/**
 * What an input column's cell keeps until the user gives the field a value (§4.8): text the app couldn't read, or a formula
 * nobody has worked out yet. On a major task (`summary`) the calculated cells (§5.12) never keep any.
 */
export function keepsUnparsed(column: TaskColumn, task: Task, original: CellValue, summary = false): boolean {
  if (summary && CALCULATED_ON_SUMMARY.some((f) => f === column.field)) return false;
  return isUnset(column.field, task) && (isUncalculated(original) || isUnreadable(column.field, original));
}

/**
 * Whether the user has given the field no value: Planned Start, Planned Duration and Level count as unset while
 * `task.unparsed` lists them, since the values the app derives after each edit don't count. Never true where the app
 * always writes its own value (ID, the calculated columns).
 */
function isUnset(field: TaskField, task: Task): boolean {
  switch (field) {
    case 'level':
    case 'plannedStart':
    case 'plannedDuration':
      return task[field] === undefined || !!task.unparsed?.includes(field);
    case 'scope':
      return !!task.unparsed?.includes('scope'); // Original, chosen, is blank too
    case 'actualStart':
    case 'actualFinish':
      return task[field] === undefined;
    case 'progress':
      return task.progress === 0;
    case 'name':
      return task.name === UNTITLED;
    case 'assigned':
      return task.assigned.length === 0;
    case 'predecessors':
      return task.predecessorsText === '';
    case 'remarks':
      return task.remarks === '';
    default:
      return false;
  }
}

/** Whether a cell has text that is no value of its column. */
function isUnreadable(field: TaskField, original: CellValue): boolean {
  switch (field) {
    case 'level':
      return parseNumber(original).bad;
    case 'plannedStart':
    case 'actualStart':
    case 'actualFinish':
      return parseDate(original).bad;
    case 'plannedDuration':
      return parseDuration(original).bad;
    case 'progress':
      return parseNumber(original, true).bad;
    case 'scope':
      return parseScope(cellText(original)) === 'bad';
    default:
      return false;
  }
}

/** Whether Save writes back the unparsed text this task's row has in `field`; the Problems list asks the same (§7.11). */
export const keepsUnparsedText = (task: Task, field: TaskField, layout: TasksLayout, summary = false): boolean => keepsUnparsed(COLUMN_OF[field], task, sourceValue(task, field, layout), summary);

/** What the row a task was read from had in `field`. */
export function sourceValue(task: Task, field: TaskField, layout: TasksLayout): CellValue {
  const c = layout.columns.get(field);
  return c === undefined ? null : ((task.source as SourceRow | undefined)?.values[c] ?? null);
}
