// The rows of a plan sheet as Save writes them (SPEC §4.8). A cell the app didn't change goes back as it was written; a
// changed one gets the value ExcelJS wrote for it, and its own format with the parts that changed.
import type { CellValue, Worksheet } from '../exceljs';
import { columnLetter } from '../schema';
import { ownValue } from './open';
import type { Sheet, SheetCell, SheetRow } from './sheet';
import type { StringTable } from './strings';
import type { Formats, StyleSheet } from './styles';
import { attributes, isOn, withAttributes } from './xml';

/** Where writeTasks put the tasks. The other sheets' rows stay where they are. */
export interface TaskRows {
  /** By row number from 2 on: the row of the opened file the task there was read from (undefined: a new task). */
  from: ReadonlyMap<number, number | undefined>;
  /** The last row of the opened file that held a task. The rows below it stay as they are, unless a task is there now. */
  last: number;
  /** The totals row of an Excel table over the tasks, in the opened file and now: right below the last task, as it was. */
  totals?: { from: number; to: number };
  /** The last column the app writes. Cells right of it have no heading and no value; they travel with their row. */
  lastColumn: number;
  /** The plan counts in hours (§5.14). */
  hours: boolean;
  /** The groups of rows are the app's (§4.8 Outline in Excel): true = major tasks with theirs below, false = the last one is ungrouped. */
  outline?: boolean;
}

const taskRows = new WeakMap<Worksheet, TaskRows>();

export const setTaskRows = (ws: Worksheet, rows: TaskRows): void => void taskRows.set(ws, rows);
export const taskRowsOf = (ws: Worksheet): TaskRows | undefined => taskRows.get(ws);

/** The formats and texts of the saved file, and of the small workbook ExcelJS wrote. */
export interface Tables {
  formats: Formats;
  styles: StyleSheet;
  strings: StringTable;
  madeStyles: StyleSheet;
  madeStrings: StringTable;
}

interface PlacedCell {
  column: number;
  empty: boolean;
  /** The cell of the opened file that goes on here. */
  old?: SheetCell;
  /** Its value is the old one. */
  same: boolean;
  /** Where its format comes from, and what ExcelJS wrote here. */
  format: ReturnType<Formats['origin']>;
  made?: SheetCell;
}

export interface PlacedRow {
  n: number;
  tag: string;
  cells: PlacedCell[];
}

const columnsOf = (row: SheetRow | undefined) => [...(row?.cells.keys() ?? [])];

/** Where a row of the opened sheet is now; undefined when it is gone. Below the tasks everything stays in its row, unless a task has come there. */
export function rowTo(tasks: TaskRows | undefined): (row: number) => number | undefined {
  if (!tasks) return (row) => row;
  const { from, last, totals } = tasks;
  const now = new Map([...from].flatMap(([n, source]) => (source === undefined ? [] : [[source, n] as const])));
  if (totals) now.set(totals.from, totals.to);
  const end = Math.max(last, totals?.from ?? 0);
  return (row) => now.get(row) ?? (row === 1 || (row > end && !from.has(row) && row !== totals?.to) ? row : undefined);
}

const isHidden = (row: SheetRow | undefined) => isOn(attributes(row?.tag ?? '').hidden);

/** For each row the ones above it whose group it is in, the nearest last: those with a lower level, as a major task's row is. */
function groupsOf(rows: readonly (readonly [n: number, level: number])[]): Map<number, number[]> {
  let open: (readonly [n: number, level: number])[] = [];
  return new Map(
    rows.map((row) => {
      const above = open.filter(([, level]) => level < row[1]);
      open = [...above, row];
      return [row[0], above.map(([n]) => n)];
    }),
  );
}

/**
 * The tasks' rows that are hidden, and the ones they are under. While the groups are the app's (§4.8 Outline in Excel), a row that
 * Excel hid with a collapsed group shows again once the major task it was collapsed at isn't above it any more: there is no + that
 * would bring it back.
 */
function hiddenRows(ws: Worksheet, old: Sheet, { from, outline }: TaskRows): { hidden: ReadonlySet<number>; over?: ReadonlySet<number> } {
  const hidden = [...from.keys()].filter((n) => ws.findRow(n)?.hidden);
  if (outline === undefined) return { hidden: new Set(hidden) };
  const was = groupsOf([...old.rows].map(([n, { tag }]) => [n, Number(attributes(tag).outlineLevel ?? 0)]));
  const now = groupsOf([...from.keys()].map((n) => [n, ws.findRow(n)?.outlineLevel ?? 0]));
  const still = hidden.filter((n) => {
    const at = was.get(from.get(n)!)?.findLast((above) => !isHidden(old.rows.get(above)));
    return at === undefined || now.get(n)!.some((above) => from.get(above) === at); // undefined: hidden by hand, in no group
  });
  return { hidden: new Set(still), over: new Set(still.flatMap((n) => now.get(n)!)) };
}

/** Every row the sheet has now, each cell tied to the one of the opened file it continues. */
export function placeRows(ws: Worksheet, old: Sheet, made: Sheet, formats: Formats, tasks?: TaskRows): PlacedRow[] {
  const placed: PlacedRow[] = [];
  const to = rowTo(tasks);
  const shown = tasks && hiddenRows(ws, old, tasks);
  /** Whether an array formula in a row of tasks has filled a cell below them: it is a value from now on, or gone, so this goes. */
  const isFilled = ({ array }: SheetCell) => array !== undefined && array.row > 1 && (array.row <= tasks!.last || tasks!.from.has(array.row));
  const rows = new Map<number | undefined, number>([...old.rows.keys()].map((n) => [to(n), n]));
  rows.delete(undefined);
  for (const n of [...new Set([...(rows.keys() as Iterable<number>), ...made.rows.keys()])].sort((a, b) => a - b)) {
    const isTask = tasks?.from.has(n) ?? false;
    const kept = tasks !== undefined && n > 1 && !isTask; // a row that isn't the app's
    if (kept && !rows.has(n)) continue; // a task was here
    const from = isTask ? tasks!.from.get(n) : (rows.get(n) ?? n);
    const before = from === undefined ? undefined : old.rows.get(from);
    const row = ws.findRow(n);
    const now = made.rows.get(n);
    const cells: PlacedCell[] = [];
    for (const column of [...new Set([...columnsOf(before), ...columnsOf(now)])].sort((a, b) => a - b)) {
      const was = before?.cells.get(column);
      const cell = kept || column > (tasks?.lastColumn ?? Infinity) ? undefined : row?.findCell(column);
      if (!was && !cell) continue;
      const emptied = kept && was !== undefined && isFilled(was);
      const value = cell ? ownValue(cell) : emptied ? null : was!.value;
      const same = sameValue(was?.value ?? null, value);
      let format = cell ? formats.origin(cell.style) : { format: was!.format, changed: [] };
      // What the app left alone keeps its format. ExcelJS passes over a blank cell without one, which would take its row's.
      if (was && same && format.changed.length === 0) format = { format: was.format, changed: [] };
      const empty = isEmpty(value);
      // Excel shows the row's or the column's format where there is no cell.
      if (!was && empty && format.changed.length === 0 && format.format === old.formatAt(before, column)) continue;
      // Save splits the merges over rows of tasks: a text that one of them hid isn't the row's (§4.7).
      cells.push({ column, empty, old: was, same: same && !(isTask && was?.covered), format, made: emptied ? undefined : now?.cells.get(column) });
    }
    if (!before && cells.length === 0) continue;
    // A task's row is hidden or grouped as the app says; its height and colour travel with it. So does Excel's mark for a + (collapsed)
    // while something under it is hidden: a group in it that is open itself has none, and is open again with it.
    const own = isTask ? { hidden: shown!.hidden.has(n) ? 1 : undefined, outlineLevel: row?.outlineLevel || undefined } : {};
    const plus = isTask && shown!.over?.has(n) === false ? { collapsed: undefined } : {};
    // The row of totals is in none of the app's groups: in the one above it, Excel would sort it in among the tasks.
    const inGroup = n === tasks?.totals?.to && shown!.over !== undefined && Number(attributes(before?.tag ?? '').outlineLevel ?? 0) > 0;
    const out = inGroup ? { hidden: undefined, outlineLevel: undefined } : {};
    placed.push({ n, tag: withAttributes(before?.tag ?? '<row>', { r: n, spans: undefined, ...own, ...plus, ...out }), cells });
  }
  return ownFormulas(placed);
}

/** A formula that was filled down: its number, and its text, which only its first cell has. */
function sharedFormula(cell: SheetCell): { number: string; text: string }[] {
  const [, tag = '', text = ''] = /(<f\b[^>]*>)([^<]*)/.exec(cell.inner) ?? [];
  const { t, si } = attributes(tag);
  return t === 'shared' && si !== undefined ? [{ number: si, text }] : [];
}

/** A cell of such a formula takes the one ExcelJS wrote for it once the first cell has another value, or its value only. */
function ownFormulas(rows: PlacedRow[]): PlacedRow[] {
  const shared = rows.flatMap((row) => row.cells.flatMap((cell) => (cell.same && cell.old ? sharedFormula(cell.old).map((formula) => ({ cell, ...formula })) : [])));
  const held = new Set(shared.flatMap(({ number, text }) => (text ? [number] : [])));
  for (const { cell, number } of shared) {
    if (held.has(number)) continue;
    if (cell.made) cell.same = false;
    else cell.old = { ...cell.old!, inner: cell.old!.inner.replace(/<f\b[^>]*>(?:[^<]*<\/f>)?/, '') };
  }
  return rows;
}

/** Numbers of the texts the cells keep pointing at. */
export function keptTexts(rows: readonly PlacedRow[]): number[] {
  return rows.flatMap((row) => row.cells.flatMap((cell) => (cell.same && cell.old ? textNumber(cell.old) : [])));
}

/** The number of the text a cell shows, if it shows one of the table. */
export function textNumber(cell: SheetCell): number[] {
  const m = attributes(cell.tag).t === 's' ? /<v[^>]*>\s*(\d+)/.exec(cell.inner) : null;
  return m ? [Number(m[1])] : [];
}

export function rowsXml(rows: readonly PlacedRow[], tables: Tables): string {
  return rows.map((row) => `${row.tag}${row.cells.map((cell) => cellXml(row.n, cell, tables)).join('')}</row>`).join('');
}

function cellXml(n: number, { column, old, same, format, made }: PlacedCell, tables: Tables): string {
  const r = `${columnLetter(column)}${n}`;
  const s = tables.styles.format(format.format, format.changed, tables.madeStyles, made?.format ?? 0) || undefined;
  if (same) return `${withAttributes(old?.tag ?? '<c>', { r, s })}${old?.inner ?? ''}</c>`;
  const { t } = attributes(made?.tag ?? '');
  let inner = made?.inner ?? '';
  if (t === 's') inner = `<v>${tables.strings.add(tables.madeStrings.item(textNumber(made!)[0]!))}</v>`;
  if (inner === '<v>NaN</v>') inner = ''; // a copy of a number too large for a date, which ExcelJS couldn't read
  return `${withAttributes('<c>', { r, s, t: inner ? t : undefined })}${inner}</c>`;
}

/** A sheet the file didn't have: ExcelJS's own rows, with the numbers of the file's formats and texts. */
export function newRowsXml(rows: ReadonlyMap<number, SheetRow>, tables: Tables): string {
  const cell = (c: SheetCell) => {
    const [text] = textNumber(c);
    const inner = text === undefined ? c.inner : `<v>${tables.strings.add(tables.madeStrings.item(text))}</v>`;
    return `${withAttributes(c.tag, { s: tables.styles.take(tables.madeStyles, c.format) || undefined })}${inner}</c>`;
  };
  return [...rows.values()].map((row) => `${row.tag}${[...row.cells.values()].map(cell).join('')}</row>`).join('');
}

export const isEmpty = (value: CellValue) => value === null || value === undefined || value === '';

function sameValue(a: CellValue, b: CellValue): boolean {
  if (a === b || (isEmpty(a) && isEmpty(b))) return true;
  if (a instanceof Date && b instanceof Date) return Object.is(a.getTime(), b.getTime());
  return typeof a === 'object' && typeof b === 'object' && a !== null && b !== null && !(a instanceof Date) && !(b instanceof Date) && JSON.stringify(a) === JSON.stringify(b);
}
