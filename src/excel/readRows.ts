// The rows of the Tasks sheet: which of them are tasks (SPEC §4.3), and each one's cells as the reader and Save use them
// (§4.7, §4.8).
import { withTime } from '../engine/schedule';
import { cellText, isBlank, isFormula, isSpilled, isUncalculated, parseDate, plainValue, timeOf } from './cells';
import { isExcelError } from './clipboardText';
import { valueWithResult, type CellFormulaValue, type CellValue, type Row, type Style, type Worksheet } from './exceljs';
import { TASK_COLUMNS, underHeader, type TaskField, type TasksHeader } from './schema';

/** The Excel row a task was read from (kept in `task.source`). Save uses it to keep what else is in the row and unparsed
 * text (§4.8); it travels with the task through moves, renumbering and undo. */
export interface SourceRow {
  row: number;
  values: CellValue[]; // by column number
  styles: Partial<Style>[]; // by column number
  /** The row's own format, which Excel shows where the row has no cell (a row coloured by its number). */
  rowStyle?: Partial<Style>;
  hidden: boolean;
  outlineLevel: number; // row grouping
}

/** Input columns that make a row a task (§4.3); ID and Level alone don't. */
const DATA_FIELDS = TASK_COLUMNS.filter((c) => !c.calc && c.field !== 'id' && c.field !== 'level').map((c) => c.field);

function valueIn(row: Row, c: number | undefined): CellValue {
  const cell = c === undefined ? undefined : row.findCell(c);
  return cell && !underHeader(cell) ? (cell.value ?? null) : null;
}

/** A short code with a number and no blank in it: `T-01` numbers a task, `P-201` is the tag of a pump. */
const CODE = /^\p{L}{1,3}[.\-_/]*\d[\d.\-/]*$/u;

/** The form of a code, whatever its numbers: `P-#` for P-201, `P-#-#` for P-201-01. */
function codeForm(value: CellValue): string | undefined {
  const text = cellText(value).trim();
  return CODE.test(text) ? text.toUpperCase().replace(/\d+/g, '#') : undefined;
}

/** Whether something is written in a cell: text, a date (`05.11.2026`, `7/11`) or a time; not a number (`7`, `1.1`) or an Excel error (`#REF!`). */
function isText(value: CellValue): boolean {
  const text = cellText(value).trim();
  if (['number', 'boolean'].includes(typeof plainValue(value)) || isExcelError(text)) return false;
  return /\p{L}|\d[:/]\d|[.-]\d{4}$|^\d{4}[.-]/u.test(text);
}

interface TaskRow {
  row: Row;
  /** The column of the text that is the task's name when Task has none (§4.3): ID, or Level. */
  title?: number;
  /** The form of that text when it is a code alone in its row. */
  form?: string;
}

/** The rows that are tasks (§4.3): those with data, and those with a heading or a remark in ID, or alone in Level. */
function taskRows(ws: Worksheet, header: TasksHeader, totalsRow: number | undefined, saved: boolean): TaskRow[] {
  const column = (field: TaskField) => header.known.get(field);
  const [id, level, name] = [column('id'), column('level'), column('name')];
  // What an array formula shows in one of the user's columns is no data: it may reach further down than the tasks.
  const isEmpty = (value: CellValue) => isBlank(value) || isSpilled(value);
  const rows: { row: Row; blank: boolean; named: boolean }[] = [];
  for (let n = 2; n <= ws.rowCount; n++) {
    const row = ws.findRow(n);
    if (!row || n === totalsRow) continue;
    const task = name === undefined ? undefined : row.findCell(name);
    const named = !isBlank(valueIn(row, name)) || (task !== undefined && isUncalculated(valueWithResult(task)));
    const blank = DATA_FIELDS.every((f) => isBlank(valueIn(row, column(f)))) && header.extras.every((e) => isEmpty(valueIn(row, e.col)));
    rows.push({ row, blank, named });
  }
  // Where most tasks have a code for their ID (or Level), one of the same form is an ID too: T-31 after T-01 to T-30, but not
  // the tag P-201 above P-201-01. (Without a Task column every row with data is a task.)
  const tasks = rows.filter((r) => (name === undefined ? !r.blank : r.named));
  const own = new Set(
    [id, level].flatMap((c) => {
      const forms = tasks.flatMap((r) => codeForm(valueIn(r.row, c)) ?? []);
      return forms.length * 2 > tasks.length ? forms : [];
    }),
  );
  const titleOf = ({ row, blank, named }: (typeof rows)[number]) => {
    const written = (c: number | undefined) => {
      if (c === undefined || Number(row.findCell(c)?.master.row) !== row.number) return false; // merged down: the first row's
      const value = valueIn(row, c);
      return isText(value) && !own.has(codeForm(value) ?? '');
    };
    return named ? undefined : written(id) ? id : blank && written(level) ? level : undefined;
  };
  const found = rows.flatMap((r): TaskRow[] => {
    const title = titleOf(r);
    return title === undefined && r.blank ? [] : [{ row: r.row, title, form: r.blank ? codeForm(valueIn(r.row, title)) : undefined }];
  });
  // Save gives the tasks numbers for IDs and leaves the rows numbered ahead below them as they are (§4.8). So in a file it has
  // written, codes of one form alone in the last rows still number rows ahead: two or more (T-31, T-32), or one with the next number:
  // that of its row, or less where headings stand above it, which have no number of their own (a row without an assignee or a link may be
  // one). Its row, as the tasks deleted since have left theirs blank.
  const last = saved ? found.at(-1) : undefined;
  if (!last?.form) return found;
  const start = found.findLastIndex((r) => r.form !== last.form) + 1;
  const number = Number(/\d+$/.exec(cellText(valueIn(last.row, last.title)).trim())?.[0]);
  const headings = found.slice(0, -1).filter((r) => isBlank(valueIn(r.row, column('assigned'))) && isBlank(valueIn(r.row, column('predecessors')))).length;
  const isNext = number >= found.length - headings && number <= last.row.number - 1;
  return found.length - start > 1 || isNext ? found.slice(0, start) : found;
}

/** The tasks' rows as captured. `saved`: the app has saved the file before. `name`: the task's name where it comes from another column than Task. */
export function readRows(ws: Worksheet, header: TasksHeader, totalsRow: number | undefined, saved: boolean): { source: SourceRow; name?: string }[] {
  const nameCol = header.known.get('name');
  // A formula's 0 is a number in a number column or one of the user's own; as text or a date it points at an empty cell.
  const zeros = new Set([...TASK_COLUMNS.filter((c) => c.kind === 'number').map((c) => header.known.get(c.field)), ...header.extras.map((e) => e.col)]);
  return taskRows(ws, header, totalsRow, saved).map(({ row, title }) => {
    const source = captureRow(row, header.lastCol, nameCol, zeros);
    if (title === undefined) return { source };
    // The text is read as a heading merged across the row is. A date goes there as text: the Task column would show a number.
    const value = source.values[title]!;
    const isDate = plainValue(value) instanceof Date;
    const date = isDate ? parseDate(value).value : undefined;
    const name = date === undefined ? cellText(value) : withTime(date, timeOf(value));
    if (nameCol !== undefined) source.values[nameCol] = isDate ? name : value;
    source.values[title] = null;
    return { source, name };
  });
}

/**
 * A merged cell other than the merge's first cell reads that cell's value only within its column: a value merged down
 * (an Assigned cell shared by several steps) belongs to every row, a heading merged across a row stays in its own cell.
 * A merge that starts left of the Task cell and covers it (Merge & Center over the whole row, typed in ID) is a heading
 * too: its value is read as the Task and its first cell as blank, so the heading becomes a task with the next free ID.
 */
function captureRow(row: Row, lastCol: number, nameCol: number | undefined, zeros: ReadonlySet<number | undefined>): SourceRow {
  const values: CellValue[] = [];
  const styles: Partial<Style>[] = [];
  const nameCell = nameCol === undefined ? undefined : row.findCell(nameCol);
  const heading = nameCell?.isMerged && nameCell.master.col < nameCell.col ? nameCell.master : undefined;
  for (let c = 1; c <= lastCol; c++) {
    const cell = row.findCell(c);
    if (!cell || underHeader(cell)) continue;
    const value = zeros.has(c) ? valueWithResult(cell) : withoutZero(valueWithResult(cell));
    values[c] =
      heading && (cell === heading || cell.master === heading)
        ? c === nameCol
          ? value
          : null
        : cell.isMerged && cell.master !== cell && cell.master.col !== cell.col
          ? null
          : value;
    styles[c] = cell.style;
  }
  const { style: rowStyle } = row as unknown as { style?: Partial<Style> }; // missing from ExcelJS's typings
  return { row: row.number, values, styles, rowStyle, hidden: row.hidden, outlineLevel: row.outlineLevel ?? 0 };
}

/** A formula whose result is 0 or FALSE as one that shows nothing. */
const withoutZero = (value: CellValue): CellValue =>
  isFormula(value) && ((value as CellFormulaValue).result === 0 || (value as CellFormulaValue).result === false) ? ({ ...(value as CellFormulaValue), result: '' } as CellFormulaValue) : value;
