// Writing the Tasks sheet (SPEC §4.8): one row per task in plan order, values only; unknown columns and formats travel with
// their task. Row heights, notes, links and the ranges over the rows follow when the file is put together (file/save.ts).
import type { ComputeResult, Task, TaskResult, TimeSettings } from '../engine/types';
import { cellText, excelDate, isBlank, isDateFormat, isFormula, isInvalidDate, isPercentFormat, isTimeFormat, isTimeOnly, isUncalculated, keepsHour, keepsMinute, keepsTime, nameLines, namesIn, plainValue, timeOf } from './cells';
import { mergesOf, openedSheet, tableOver, validationsOf, type CellRichTextValue, type CellValue, type Row, type Style, type Worksheet } from './exceljs';
import { othersThan } from './file/open';
import { setTaskRows, taskRowsOf } from './file/rows';
import { restyle } from './file/styles';
import { isInWay } from './file/sheet';
import { canWiden, isOverList, range, reachOf } from './file/tables';
import type { SourceRow } from './readRows';
import type { TasksLayout } from './readTasks';
import { COLUMN_OF, DATE_FORMAT, DATE_TIME_FORMAT, TASK_COLUMNS, defaultCellStyle, readTasksHeader, statusFill, type TaskField } from './schema';
import { addTaskColumn, durationRule, isDurationRule } from './template';
import { keepsUnparsed, writtenValue } from './writtenValues';

/** Excel column width that shows `dd-mmm-yy hh:mm` whole. */
const DATE_TIME_WIDTH = 16;

/** `time`: the plan's unit and hours; an hours plan writes its dates with their times (§4.8, §5.14). */
export function writeTasks(ws: Worksheet, tasks: readonly Task[], result: ComputeResult, layout: TasksLayout, time?: TimeSettings) {
  const hours = time?.unit === 'Hours' ? time : undefined;
  const lastRow = tasks.length + 1;
  const rowsBefore = Math.max(layout.lastRow, layout.totalsRow ?? 0, (taskRowsOf(ws)?.from.size ?? 0) + 1); // as opened, or since the last Save
  // A write into a merged cell lands in the merge's first cell, so tasks would overwrite each other: split the merges over
  // rows of tasks first (§4.8). Each row then gets its own value back.
  for (const m of mergesOf(ws)) if (m.bottom >= 2 && m.top <= Math.max(rowsBefore, lastRow)) ws.unMergeCells(m.top, m.left, m.bottom, m.right);
  const header = readTasksHeader(ws);
  // The plan has major tasks (§5.12): the Level column is needed, and Save shows the outline in Excel (§4.8). Scope
  // joins a file once a task has one (§5.13).
  const outline = result.tasks.some((r) => r.level > 1);
  const scoped = result.tasks.some((r) => r.scope !== undefined);
  // The user's columns as read, then the ones an earlier Save added: a column without a heading is known by its texts only,
  // and that Save may have taken them away with their task.
  const extras = new Map([...(layout.extras ?? []), ...header.extras.map((e) => [e.key, e.col] as const)]);
  let last = Math.max(header.lastCol, ...extras.values());
  const read = last;
  for (const column of TASK_COLUMNS) {
    if (header.known.has(column.field) || (column.field === 'level' && !outline) || (column.field === 'scope' && !scoped)) continue;
    addTaskColumn(ws, ++last, column);
    header.known.set(column.field, last);
  }
  // The Variance header says its unit (§4.8): only the app's own two headers are rewritten, and not in an Excel table,
  // where a formula elsewhere may name the column.
  const varianceCol = header.known.get('variance')!;
  const variance = cellText(ws.getCell(1, varianceCol).value).trim();
  const inTable = openedSheet(ws)?.tables.some((t) => t.top === 1 && t.left <= varianceCol && varianceCol <= t.right);
  const unitHeader = hours ? 'Variance (h)' : 'Variance (d)';
  if ((variance === 'Variance (d)' || variance === 'Variance (h)') && variance !== unitHeader && !inTable) ws.getCell(1, varianceCol).value = unitHeader;
  // An hours plan's dates show their time: a date column narrower than "28-Sep-26 13:00" would show ##### in Excel,
  // so it is widened (never narrowed, §4.8).
  if (hours) {
    for (const column of TASK_COLUMNS) {
      const c = column.kind === 'date' ? header.known.get(column.field) : undefined;
      if (c !== undefined && (ws.getColumn(c).width ?? 8.43) < DATE_TIME_WIDTH) ws.getColumn(c).width = DATE_TIME_WIDTH;
    }
  }
  for (const key of new Set(tasks.flatMap((t) => Object.keys(t.extra)))) {
    if (extras.has(key)) continue;
    const cell = ws.getCell(1, ++last);
    cell.value = key;
    cell.style = restyle(cell.style, { font: { bold: true } });
    ws.getColumn(last).width = 16;
    extras.set(key, last);
  }
  // The template's own rule and filter; those of an opened file are in its XML (file/follow.ts).
  const rules = validationsOf(ws).model;
  for (const [address, rule] of Object.entries(rules)) if (isDurationRule(rule)) rules[address] = durationRule(hours !== undefined);
  if (ws.autoFilter) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: last } };

  // Predecessors typed in Excel stay text: in a General cell Excel turns "5,120" into 5120 and "3-1" into a date.
  const predecessors = ws.getColumn(header.known.get('predecessors')!);
  if (!predecessors.style.numFmt) predecessors.style = restyle(predecessors.style, { numFmt: '@' });

  const results = new Map(result.tasks.map((r) => [r.id, r]));
  // The last major task was ungrouped: the grouping, bold and indents the app gave the file go with it.
  const outlined = outline || layout.outlined === true;
  let level = 0; // a new task joins the row group of the task above it
  tasks.forEach((task, i) => {
    const r = results.get(task.id)!;
    const row = ws.getRow(i + 2);
    writeTaskRow(ws, row, task, r, header.known, extras, layout, outlined, hours);
    // With major tasks the row grouping is the outline, so Excel's +/− collapses each one (Excel goes 7 deep).
    level = outlined ? Math.min(r.level - 1, 7) : ((task.source as SourceRow | undefined)?.outlineLevel ?? level);
    row.outlineLevel = level;
  });
  // For a plan without an opened file, whose workbook is written as it is; the opened file's own setting is in its XML (file/save.ts).
  Object.assign(ws.properties, { outlineProperties: outline ? { summaryBelow: false } : undefined });

  nameGaps(ws, layout, [...header.known.values()], extras, last > read ? last : 0, lastRow);

  // Clear the rows of tasks that are gone. (ExcelJS's spliceRows() can't remove the last rows of a sheet.)
  for (let n = lastRow + 1; n <= rowsBefore; n++) {
    const row = ws.getRow(n);
    row.eachCell({ includeEmpty: true }, (cell) => {
      cell.value = null;
      cell.style = {};
    });
    row.hidden = false;
    row.outlineLevel = 0;
  }
  const from = new Map(tasks.map((task, i) => [i + 2, (task.source as SourceRow | undefined)?.row]));
  // An Excel table has at least one row between its headings and its totals.
  const totals = layout.totalsRow === undefined ? undefined : { from: layout.totalsRow, to: Math.max(tasks.length, 1) + 2 };
  setTaskRows(ws, { from, last: layout.lastRow, totals, lastColumn: last, hours: hours !== undefined, outline: outlined ? outline : undefined });
}

/**
 * Something may stand right of the list (a legend, a note), and behind it the columns the app adds: `added` is the last of them now
 * (0 = none), others came with an earlier Save. Excel sorts a table, or the block of cells around the one selected: with a gap
 * before those columns, progress and dates would go to other tasks. A table takes in no column without a heading, and an empty
 * column ends a block, so these get the name the app shows for them. Filter buttons reach over them (file/follow.ts), and past
 * another table no name helps (§4.8).
 */
function nameGaps(ws: Worksheet, layout: TasksLayout, known: readonly number[], extras: ReadonlyMap<string, number>, added: number, lastRow: number): void {
  const [names, sheet] = [layout.columns.get('name'), openedSheet(ws)];
  const table = tableOver(ws, names);
  if (!table && isOverList(sheet?.filter, names ?? 1)) return;
  const isEmpty = (c: number) => range(1, lastRow).every((n) => isBlank(ws.findRow(n)?.findCell(c)?.value ?? null));
  const right = table ? table.right : Math.min(...[...extras.values()].filter(isEmpty)) - 1;
  const reach = table ? reachOf(right, known, added) : Math.max(added, ...known);
  if (table ? !canWiden(ws, table, reach, othersThan(table.name, sheet)) : isInWay(sheet?.tables ?? [], right, reach)) return;
  /** Whether more than empty columns, which the user may want there, stand between this one and the app's next. */
  const isApart = (c: number) => {
    const next = Math.min(...known.filter((own) => own > c));
    return next < Infinity && range(c + 1, next - 1).some((other) => !isEmpty(other));
  };
  for (const [key, c] of extras) {
    const parts = table ? c > table.right && c <= reach : isEmpty(c) && (added > 0 || isApart(c));
    if (parts && isBlank(ws.getCell(1, c).value)) ws.getCell(1, c).value = key;
  }
}

const filled = (style: Partial<Style> | undefined) => (style && Object.keys(style).length > 0 ? style : undefined);

/** A cell as read, with a formula as the value it shows (§4.7): one that shows nothing is blank. */
const shown = (value: CellValue): CellValue => (isFormula(value) ? (cellText(value) === '' ? null : plainValue(value)) : value);

function writeTaskRow(
  ws: Worksheet,
  row: Row,
  task: Task,
  r: TaskResult,
  known: Map<TaskField, number>,
  extras: Map<string, number>,
  layout: TasksLayout,
  outline: boolean,
  hours?: TimeSettings,
) {
  const source = task.source as SourceRow | undefined;
  const model = source ?? layout.firstRow; // a new task looks like the first one (§4.8)
  /** A cell's format: its own, or what Excel shows where there is none, the row's or the column's. */
  const styleAt = (c: number) => model?.styles[c] ?? filled(model?.rowStyle) ?? filled(ws.getColumn(c).style);
  /** A formula nobody has worked out yet stays while its task is in its row: in another one it would read other cells (§4.8). */
  const waitingIn = (c: number): CellValue => {
    const value = source?.values[c] ?? null;
    return isUncalculated(value) && source?.row === row.number ? value : null;
  };

  for (const [field, c] of known) {
    const column = COLUMN_OF[field];
    const typed = source?.values[c] ?? null;
    const original = shown(typed);
    const style = styleAt(c) ?? defaultCellStyle(column);
    const change: Partial<Style> = {};
    const value = writtenValue(task, r, field);
    let out: CellValue;
    if (field === 'status') change.fill = statusFill(String(value));
    // §4.8 Outline in Excel: major tasks in bold, every name indented by its Level.
    if (field === 'name' && outline) {
      const [bold, indent] = [r.summary !== undefined, r.level - 1];
      if (bold !== (style.font?.bold ?? false)) change.font = { ...style.font, bold };
      if (indent !== (style.alignment?.indent ?? 0)) change.alignment = { ...style.alignment, indent };
    }
    if (field === 'predecessors' && (!style.numFmt || style.numFmt === 'General')) change.numFmt = '@'; // stays text in Excel
    // A Task cell with line breaks (Alt+Enter) keeps them while the name is unchanged: as it is if tidy, else tidied.
    const lines = field === 'name' ? nameLines(cellText(original), task.name) : undefined;
    // A major task's Assigned isn't used and stays as typed (§4.7), while it has the names the app has.
    const asTyped = field === 'assigned' && r.summary !== undefined && namesIn(cellText(original)).join(', ') === value;
    const sameText = asTyped || cellText(original) === value || (lines !== undefined && lines === cellText(original));
    if (keepsUnparsed(column, task, typed, r.summary !== undefined)) {
      out = isUncalculated(typed) ? waitingIn(c) : original;
    } else if (column.kind === 'text' && !column.calc && sameText) {
      out = original;
    } else if (value === undefined || value === '') {
      out = null;
    } else if (column.kind === 'date') {
      // An input date with a time of day (a 19:00 night-shift start) stays while its day (and its half) is unchanged. An
      // hours plan's: a planned start while its hour is the same, an actual date while it is the same to the minute, and a
      // major task's never, as they are calculated (§4.8, §5.12, §5.14).
      const text = value as string;
      const keep = !column.calc && (!hours ? keepsTime(original, text, field === 'plannedStart') : !r.summary && (field === 'plannedStart' ? keepsHour(original, text, hours) : keepsMinute(original, text)));
      out = keep ? original : excelDate(text);
      // A date with a time shows it in an hours plan; one without stays a plain date, so Excel never shows a 00:00 the app
      // doesn't use, and a days plan shows no times. Only the template's two formats are switched; the user's own stay.
      const own = style.numFmt === DATE_FORMAT || (style.numFmt === DATE_TIME_FORMAT && !(keep && !hours));
      const clock = isTimeOnly(original) && isTimeFormat(style.numFmt); // of a time typed alone: it would show the date as 0:00
      if (own || clock || !isDateFormat(style.numFmt)) change.numFmt = hours && timeOf(out) !== undefined ? DATE_TIME_FORMAT : DATE_FORMAT;
    } else if (field === 'progress' && isPercentFormat(style.numFmt)) {
      out = (value as number) / 100;
    } else {
      const text = lines ?? value;
      out = typeof text === 'string' ? (tidyRuns(original, text) ?? text) : text;
      // A number in a cell with a date or time format would show as one (a duration of 5 as 05-Jan-00): General shows it (§4.8).
      if (typeof out === 'number' && (isDateFormat(style.numFmt) || isTimeFormat(style.numFmt))) change.numFmt = 'General';
    }
    const cell = row.getCell(c);
    cell.value = out;
    // A blank cell the file doesn't have needs no format of the app's.
    cell.style = out === null && source && !source.styles[c] ? (styleAt(c) ?? {}) : Object.keys(change).length > 0 ? restyle(style, change) : style;
  }

  for (const [key, c] of extras) {
    const cell = row.getCell(c);
    const value = Object.hasOwn(task.extra, key) ? (task.extra[key] as CellValue) : waitingIn(c); // a heading may be a word of every object
    cell.value = !source && isInvalidDate(value) ? null : value;
    cell.style = styleAt(c) ?? {};
  }
  row.hidden = !layout.filtered && (source?.hidden ?? false); // rows an Excel filter hid come back with the filter gone
}

/** Formatted text of which only spaces, or the signs between names (§4.7), were tidied keeps its fonts and colours; undefined for any other. */
function tidyRuns(original: CellValue, text: string): CellRichTextValue | undefined {
  if (typeof original !== 'object' || original === null || !('richText' in original)) return undefined;
  let at = 0;
  const richText = original.richText.flatMap((run) => {
    const from = at;
    for (const ch of run.text) {
      if (text.startsWith(ch, at) || (text[at] === ' ' && /\s/.test(ch)) || (text[at] === ',' && ch === ';')) at += ch.length;
      if (text[at - 1] === ',' && text[at] === ' ') at++; // the space after a comma, which may be the app's, goes with it
    }
    return at > from ? [{ ...run, text: text.slice(from, at) }] : [];
  });
  const bare = (s: string) => s.replace(/\s/g, '').replace(/;/g, ',');
  return at === text.length && bare(cellText(original)) === bare(text) ? { richText } : undefined;
}
