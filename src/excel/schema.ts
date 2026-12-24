// Workbook schema (SPEC §4): sheet names, Tasks columns with aliases, Project fields, header styles.
// Hex colours are allowed here: they style the Excel file, not the app (CLAUDE.md).
import type { Cell, Row, Style, Workbook, Worksheet } from './exceljs';
import { cellText, isBlank, isFormula } from './cells';

export const SHEETS = {
  project: 'Project',
  tasks: 'Tasks',
  resources: 'Resources',
  holidays: 'Holidays',
  readMe: 'Read Me',
} as const;

/** Sheet names match case-insensitively (§4.1). */
export function findSheet(wb: Workbook, name: string): Worksheet | undefined {
  const key = name.toLowerCase();
  return wb.worksheets.find((ws) => ws.name.toLowerCase() === key);
}

/** Headers match case- and whitespace-insensitively (§4.3). */
export function headerKey(text: string): string {
  return text.toLowerCase().replace(/\s+/g, '');
}

export type TaskField =
  | 'id'
  | 'level'
  | 'name'
  | 'assigned'
  | 'predecessors'
  | 'plannedStart'
  | 'plannedDuration'
  | 'plannedFinish'
  | 'progress'
  | 'actualStart'
  | 'actualFinish'
  | 'actualDuration'
  | 'successors'
  | 'status'
  | 'forecastStart'
  | 'forecastFinish'
  | 'variance'
  | 'critical'
  | 'remarks'
  | 'scope';

export interface TaskColumn {
  field: TaskField;
  header: string;
  aliases: string[];
  /** Grey header: calculated by the app and overwritten on save. */
  calc: boolean;
  kind: 'id' | 'text' | 'date' | 'number';
  width: number;
}

const col = (field: TaskField, header: string, kind: TaskColumn['kind'], width: number, calc = false, aliases: string[] = []) =>
  ({ field, header, aliases, calc, kind, width }) satisfies TaskColumn;

/** §4.3, in template order. */
export const TASK_COLUMNS: readonly TaskColumn[] = [
  col('id', 'ID', 'id', 6, false, ['Step', 'Step No', 'Step Number', 'No', '#']),
  col('level', 'Level', 'number', 7, false, ['Outline Level']),
  col('name', 'Task', 'text', 40, false, ['Task Name', 'Name']),
  col('assigned', 'Assigned', 'text', 22, false, ['Assigned To', 'Resource', 'Resources', 'PIC']),
  col('predecessors', 'Predecessors', 'text', 14, false, ['Predecessor', 'Pred']),
  col('plannedStart', 'Planned Start', 'date', 12, false, ['Start', 'Plan Start']),
  col('plannedDuration', 'Planned Duration', 'number', 10, false, ['Duration', 'Plan Duration']),
  col('plannedFinish', 'Planned Finish', 'date', 12, true, ['Finish', 'Plan Finish']),
  col('progress', 'Progress (%)', 'number', 10, false, ['Progress', '% Complete', '%Complete']),
  col('actualStart', 'Actual Start', 'date', 12),
  col('actualFinish', 'Actual Finish', 'date', 12),
  col('actualDuration', 'Actual Duration', 'number', 10, true),
  col('successors', 'Successors', 'text', 14, true, ['Successor']),
  col('status', 'Status', 'text', 13, true),
  col('forecastStart', 'Forecast Start', 'date', 12, true),
  col('forecastFinish', 'Forecast Finish', 'date', 12, true),
  col('variance', 'Variance (d)', 'number', 10, true, ['Variance', 'Variance (h)']),
  col('critical', 'Critical', 'text', 10, true),
  col('remarks', 'Remarks', 'text', 40, false, ['Remark', 'Notes', 'Comment', 'Comments']),
  col('scope', 'Scope', 'text', 12, false, ['Scope Change']),
];

export const COLUMN_OF = Object.fromEntries(TASK_COLUMNS.map((c) => [c.field, c])) as Record<TaskField, TaskColumn>;

/** Columns that are read on a task's row and calculated on a major task's (§5.12). */
export const CALCULATED_ON_SUMMARY = ['plannedStart', 'plannedDuration', 'plannedFinish', 'progress', 'actualStart', 'actualFinish', 'scope'] as const satisfies readonly TaskField[];

/** Name of a task read from a row without one (`W_UNTITLED`). */
export const UNTITLED = '(Untitled)';

const FIELD_BY_HEADER = new Map<string, TaskField>(
  TASK_COLUMNS.flatMap((c) => [c.header, ...c.aliases].map((h) => [headerKey(h), c.field] as const)),
);

/** The Tasks field a header names (header or alias), if any. */
export function fieldOfHeader(text: string): TaskField | undefined {
  return FIELD_BY_HEADER.get(headerKey(text));
}

export interface TasksHeader {
  /** Known field → column number: the leftmost with the field's own header, else with an alias. The others are user columns. */
  known: Map<TaskField, number>;
  /** User columns, keyed as in `task.extra`. */
  extras: { key: string; col: number }[];
  lastCol: number;
}

/** Reads row 1 of the Tasks sheet. Reader and writer both use it, so `extra` keys map back to the same columns. */
export function readTasksHeader(ws: Worksheet): TasksHeader {
  const known = new Map<TaskField, number>();
  const extras: TasksHeader['extras'] = [];
  const used = new Set<string>();
  const row = ws.getRow(1);
  const lastCol = lastUsedColumn(ws);
  const texts = Array.from({ length: lastCol }, (_, i) => cellText(row.findCell(i + 1)?.value).replace(/\s+/g, ' ').trim());
  // The app's own headers first, wherever they stand, then the other words for fields without one: a running number `No`
  // left of ID is the user's.
  for (const own of [true, false]) {
    texts.forEach((text, i) => {
      const field = FIELD_BY_HEADER.get(headerKey(text));
      if (field && !known.has(field) && (!own || headerKey(COLUMN_OF[field].header) === headerKey(text))) known.set(field, i + 1);
    });
  }
  const taken = new Set(known.values());
  for (const [i, text] of texts.entries()) {
    const c = i + 1;
    if (taken.has(c)) continue;
    let key = text === '' ? `Column ${columnLetter(c)}` : text;
    if (used.has(key.toLowerCase()) || FIELD_BY_HEADER.has(headerKey(key))) key = `${key} (${columnLetter(c)})`;
    used.add(key.toLowerCase());
    extras.push({ key, col: c });
  }
  return { known, extras, lastCol };
}

/**
 * The rightmost column with a header, a value or a formula in some row. A cell with only formatting doesn't count: one
 * styled cell in column XFD would otherwise make every empty column a user column, and each Save write them all. Searches
 * each row from its right end, without creating cells.
 */
export function lastUsedColumn(ws: Worksheet): number {
  let last = 0;
  for (let n = 1; n <= ws.rowCount; n++) {
    const row = ws.findRow(n);
    for (let c = row?.cellCount ?? 0; c > last; c--) {
      const cell = row?.findCell(c);
      if (cell && (!isBlank(cell.value) || isFormula(cell.value))) last = c;
    }
  }
  return last;
}

/** A cell the headings were merged over (headings two rows high): it has nothing of its own. */
export const underHeader = (cell: Cell | undefined): boolean => cell !== undefined && cell.isMerged && Number(cell.master.row) === 1 && Number(cell.row) > 1;

export function columnLetter(n: number): string {
  let s = '';
  for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) s = String.fromCharCode(65 + ((k - 1) % 26)) + s;
  return s;
}

/** Column number of each header (case/space-insensitive) in row 1 of a small sheet. */
export function headerColumns(ws: Worksheet, headers: readonly string[]): Map<string, number> {
  const result = new Map<string, number>();
  const row = ws.getRow(1);
  for (let c = 1; c <= row.cellCount; c++) {
    const key = headerKey(cellText(row.findCell(c)?.value));
    const header = headers.find((h) => headerKey(h) === key);
    if (header && !result.has(header)) result.set(header, c);
  }
  return result;
}

/** The column with the values of the Project sheet in this row (§4.2): B, or the first one right of a label merged over it. */
export function valueColumn(row: Row): number {
  const label = row.findCell(1)?.master;
  let c = 2;
  while (label && row.findCell(c)?.master === label) c++;
  return c;
}

/** The app's own columns on a sheet of the plan: the one with the names (Task, Name, Date, or the fields of Project), and all of them. */
export function listColumns(ws: Worksheet): { names?: number; all: number[] } {
  const isSheet = (name: string) => ws.name.toLowerCase() === name.toLowerCase();
  if (isSheet(SHEETS.project)) return { names: 1, all: [1, 2] };
  if (isSheet(SHEETS.tasks)) {
    const { known } = readTasksHeader(ws);
    return { names: known.get('name'), all: [...known.values()] };
  }
  const headers = isSheet(SHEETS.resources) ? RESOURCE_HEADERS : HOLIDAY_HEADERS;
  const columns = headerColumns(ws, headers);
  return { names: columns.get(headers[0]), all: [...columns.values()] };
}

export const PROJECT_FIELDS = ['Project Name', 'Owner', 'Project Start', 'Status Date', 'Mode', 'Working Days', 'Last Saved', 'App Version'] as const;
export type ProjectField = (typeof PROJECT_FIELDS)[number];
export const RESOURCE_HEADERS = ['Name', 'Type', 'Color'] as const;
export const HOLIDAY_HEADERS = ['Date', 'Description'] as const;

/**
 * A Resources sheet with content but no `Name` header in row 1 (a renamed header): the reader warns
 * (W_RESOURCES_NO_HEADER) and Save leaves the sheet as it is, so new rows never mix into the user's columns (§4.4).
 */
export function resourcesWithoutName(ws: Worksheet): boolean {
  return withoutHeader(ws, RESOURCE_HEADERS);
}

/**
 * A Holidays sheet with content but no `Date` header in row 1 (a renamed header, a title row above it): Save leaves
 * it as it is, and its holidays can't be edited in the app (§4.5).
 */
export function holidaysWithoutDate(ws: Worksheet): boolean {
  return withoutHeader(ws, HOLIDAY_HEADERS);
}

/** No first header (`Name`, `Date`) in row 1, while the sheet holds something other than these headers. */
function withoutHeader(ws: Worksheet, headers: readonly string[]): boolean {
  if (headerColumns(ws, headers).has(headers[0]!)) return false;
  let data = false;
  ws.eachRow((row, n) =>
    row.eachCell((cell) => {
      const text = cellText(cell.value).trim();
      if (text !== '' && (n > 1 || !headers.some((h) => headerKey(h) === headerKey(text)))) data = true;
    }),
  );
  return data;
}

export const DATE_FORMAT = 'dd-mmm-yy';
export const DATE_TIME_FORMAT = 'dd-mmm-yy hh:mm';
export const CALC_NOTE = 'Calculated by Gantt Planner — edits here are overwritten';
/**
 * What the template's rule on Planned Duration says when Excel refuses a value (§4.3). Save knows the app's own rule by
 * it. `old`: templates before half days had a rule for whole numbers (§4.8).
 */
export const DURATION_ERRORS = {
  days: 'Enter working days, in steps of 0.5 (0 = milestone).',
  hours: 'Enter whole hours (0 = milestone).',
  old: 'Enter a whole number of working days (0 = milestone).',
} as const;

const argb = (hex: string) => ({ argb: `FF${hex}` });
const solid = (hex: string) => ({ type: 'pattern' as const, pattern: 'solid' as const, fgColor: argb(hex) });

/** §4.3 header styling: dark for input columns, grey italic for calculated ones. */
export function headerStyle(calc: boolean): Partial<Style> {
  return {
    font: calc ? { italic: true, color: argb('475569') } : { bold: true, color: argb('FFFFFF') },
    fill: solid(calc ? 'E2E8F0' : '1E293B'),
    alignment: { vertical: 'middle', wrapText: true },
  };
}

/** Style of a data cell in a new row when the sheet has no data row to copy from. */
export function defaultCellStyle(column: TaskColumn | undefined): Partial<Style> {
  const style: Partial<Style> = {};
  if (column?.calc) style.font = { color: argb('64748B') };
  if (column?.kind === 'date') style.numFmt = DATE_FORMAT;
  return style;
}

/** §4.8 Status cell fill; Not Started has none. */
export function statusFill(status: string): Style['fill'] {
  switch (status) {
    case 'Completed':
      return solid('DCFCE7');
    case 'In Progress':
      return solid('DBEAFE');
    case 'Late':
      return solid('FEE2E2');
    case 'Cancelled':
      return solid('F1F5F9');
    default:
      return { type: 'pattern', pattern: 'none' };
  }
}
