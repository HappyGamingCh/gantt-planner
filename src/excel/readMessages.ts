// Wording of the reader's issues and Changes (SPEC §4.7, §5.11) where it is built from the sheet: header hints,
// formula locations, Predecessors cells Excel already converted.
import { makeIssue } from '../engine/issues';
import type { Issue } from '../engine/types';
import { cellText, isFormula, isUncalculated, plainValue } from './cells';
import { valueWithResult, type CellValue, type Worksheet } from './exceljs';
import type { TasksLayout } from './readTasks';
import { CALCULATED_ON_SUMMARY, TASK_COLUMNS, columnLetter, fieldOfHeader, type TasksHeader } from './schema';

/** Change reason for a Buddhist-era year read as its Western year (§4.7). */
export const BUDDHIST_ERA = 'Buddhist-era year converted';

/** `"A", "B", "C" and 2 more`. */
export const quotedList = (items: readonly string[], max = 5) =>
  items.slice(0, max).map((s) => `"${s}"`).join(', ') + (items.length > max ? ` and ${items.length - max} more` : '');

/** Where the Task header may be: a row just below row 1 that has one, else what row 1 holds. */
export function taskHeaderHint(ws: Worksheet, header: TasksHeader): string {
  for (let n = 2; n <= Math.min(10, ws.rowCount); n++) {
    let found = false;
    ws.findRow(n)?.eachCell((cell) => {
      if (fieldOfHeader(cellText(cell.value)) === 'name') found = true;
    });
    if (found) return `; the headers seem to be in row ${n}. Delete the rows above them in Excel and open the file again`;
  }
  const texts: string[] = [];
  for (let c = 1; c <= header.lastCol; c++) {
    const text = cellText(ws.getRow(1).findCell(c)?.value).replace(/\s+/g, ' ').trim();
    if (text !== '') texts.push(text);
  }
  return texts.length > 0
    ? `; it has ${quotedList(texts)}. Rename the column with the task names to "Task" in Excel and open the file again`
    : '. Put the column headers in row 1 and open the file again';
}

/**
 * The formulas in Tasks (§4.7): those Save writes as values, and those that have no result yet and count as blank. In a
 * calculated column the result doesn't matter; in ID it does, for the links name tasks by it. Below the last task Save writes
 * nothing.
 */
export function taskFormulaIssues(ws: Worksheet, header: TasksHeader, layout: TasksLayout, idByRow: ReadonlyMap<number, number>, summaries: ReadonlySet<number>): Issue[] {
  const calculated = new Set(TASK_COLUMNS.filter((c) => c.calc).map((c) => header.known.get(c.field)));
  const calculatedOnSummary = new Set(CALCULATED_ON_SUMMARY.map((f) => header.known.get(f)));
  const [values, waiting] = [new Map<number, number[]>(), new Map<number, number[]>()];
  for (let n = 2; n <= ws.rowCount; n++) {
    if (n === layout.totalsRow) continue;
    const summary = summaries.has(idByRow.get(n) ?? 0);
    ws.findRow(n)?.eachCell((cell, c) => {
      const value = valueWithResult(cell);
      if (!isFormula(value)) return;
      const list = isUncalculated(value) && !calculated.has(c) && !(summary && calculatedOnSummary.has(c)) ? waiting : n <= layout.lastRow ? values : undefined;
      list?.set(c, [...(list.get(c) ?? []), n]);
    });
  }
  return [
    ...(values.size > 0 ? [ofOneTask(makeIssue('W_FORMULA', { where: cellsOf(ws, values) }), values, idByRow)] : []),
    ...(waiting.size > 0 ? [ofOneTask(noResultIssue(ws, waiting), waiting, idByRow)] : []),
  ];
}

/** W_FORMULA_NO_RESULT for formulas of a sheet, by column. */
export const noResultIssue = (ws: Worksheet, rows: ReadonlyMap<number, readonly number[]>): Issue => makeIssue('W_FORMULA_NO_RESULT', { sheet: ws.name, where: cellsOf(ws, rows) });

/** An issue about cells that are all in one task's row points to the task, e.g. a "Total" row: the Problems list jumps to it. */
function ofOneTask(issue: Issue, rows: ReadonlyMap<number, readonly number[]>, idByRow: ReadonlyMap<number, number>): Issue {
  const ids = new Set([...rows.values()].flatMap((list) => list.map((n) => idByRow.get(n))));
  const [only] = ids;
  if (ids.size === 1 && only !== undefined) issue.taskId = only;
  return issue;
}

/** Cells by column, each with its header: `Planned Duration F2:F4, F151`. */
function cellsOf(ws: Worksheet, rows: ReadonlyMap<number, readonly number[]>): string {
  const header = ws.getRow(1);
  const cols = [...rows].sort(([a], [b]) => a - b);
  const parts = cols.slice(0, 3).map(([c, list]) => {
    const name = cellText(header.findCell(c)?.value).replace(/\s+/g, ' ').trim() || `Column ${columnLetter(c)}`;
    return `${name} ${cellRanges(columnLetter(c), list)}`;
  });
  if (cols.length > 3) parts.push(`and ${cols.length - 3} more column${cols.length === 4 ? '' : 's'}`);
  return parts.join(', ');
}

/** Ascending row numbers → Excel ranges: [2, 3, 4, 151] → `F2:F4, F151`; after 3 ranges, `…`. */
function cellRanges(letter: string, rows: readonly number[]): string {
  const runs: [number, number][] = [];
  for (const n of rows) {
    const last = runs.at(-1);
    if (last && n === last[1] + 1) last[1] = n;
    else runs.push([n, n]);
  }
  const text = runs.slice(0, 3).map(([a, b]) => (a === b ? `${letter}${a}` : `${letter}${a}:${letter}${b}`));
  return text.join(', ') + (runs.length > 3 ? ', …' : '');
}

/**
 * W_PRED_NOT_TEXT: in a General cell Excel turns `5,120` into the number 5120 (shown 5,120) and `3-1` into a date.
 * The cell is still written back as it is; only the user can say which links they meant.
 */
export function predecessorsNotText(id: number, value: CellValue, numFmt: string | undefined, issues: Issue[]) {
  const v = plainValue(value);
  if (v instanceof Date) issues.push(makeIssue('W_PRED_NOT_TEXT', { id, text: `the date ${cellText(v)}` }));
  else if (typeof v === 'number' && v >= 1000 && !!numFmt?.includes(',')) {
    issues.push(makeIssue('W_PRED_NOT_TEXT', { id, text: `the number ${v.toLocaleString('en-US')}` }));
  }
}
