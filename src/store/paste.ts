// Ctrl+V on the grid (SPEC §7.15): what the clipboard's text becomes depends on its shape and on the active cell.
import { PASTE_ROWS, type ColumnKey } from '../config';
import { planCalendar } from '../engine/compute';
import { hoursPerDayOf } from '../engine/hours';
import type { Plan } from '../engine/types';
import { cleanName } from '../excel/cells';
import { hasValue, isBlankCell, parseTable } from '../excel/clipboardText';
import { dateOrder, readDate } from '../excel/pastedDates';
import { fits, namesOf, type PasteContext } from '../excel/pastedHeadings';
import { hasText, isTotal, type PastedRow } from '../excel/pastedTable';
import { findSheet, readTasksHeader, SHEETS, type TaskField } from '../excel/schema';
import { pasteCells } from './pasteCells';
import { pasteCopies, pasteRows } from './pasteTasks';
import { MAX_TEXT, TEXT_MESSAGE } from './rules';
import { assigneeNames, shownIds } from './selectors';
import { showToast, useStore, type FileSession } from './store';

const { getState: get, setState: set } = useStore;

/** The active cell: its column with the heading it shows, and its task; null without one. */
export interface PasteAt {
  id: number;
  column: ColumnKey | 'id' | 'task';
  label: string;
}

/** The headings of the plan's own columns: the file's, and those its tasks have values in. */
export function ownColumns(plan: Plan, file: FileSession | null): string[] {
  const ws = file && findSheet(file.workbook, SHEETS.tasks);
  return [...new Set([...(ws ? readTasksHeader(ws).extras.map((e) => e.key) : []), ...plan.tasks.flatMap((t) => Object.keys(t.extra))])];
}

/** Whether the plan's tasks have nothing but numbers in one of its own columns. */
function holdsNumbers({ tasks }: Plan, key: string): boolean {
  const values = tasks.flatMap((t) => (Object.hasOwn(t.extra, key) && t.extra[key] !== '' ? [t.extra[key]] : []));
  return values.length > 0 && values.every((v) => typeof v === 'number');
}

/** What the plan says about reading a table (§7.15); `order`: the paste's date order. */
export function pasteContext(plan: Plan, file: FileSession | null, order: PasteContext['order']): PasteContext {
  const own = ownColumns(plan, file);
  return {
    near: plan.project.projectStart,
    order,
    hoursPerDay: hoursPerDayOf(plan.project.time),
    calendar: planCalendar(plan),
    people: assigneeNames(plan),
    ownColumns: own,
    numberColumns: new Set(own.filter((key) => holdsNumbers(plan, key))),
  };
}

/** Line ends as the browser gave them don't matter: Windows' clipboard has CR LF. */
const sameText = (a: string, b: string) => a.replace(/\r\n?/g, '\n').trimEnd() === b.replace(/\r\n?/g, '\n').trimEnd();

/** One cell's text (or none), which a name box takes as it is; a list or a table goes into the plan. */
export function isOneValue(text: string): boolean {
  return parseTable(text).flat().filter((v) => !isBlankCell(v)).length <= 1;
}

/**
 * Whether a list is a table with one cell per line: it starts with the names of two columns, the first one Task or No., and
 * has a value that fits the second (under Activity, a first task can be called "Start").
 */
function startsAsTable([first = '', second = '', ...below]: readonly string[], ctx: PasteContext): boolean {
  const holds = (field: TaskField) => below.some((v) => fits(field, v, ctx));
  return below.length > 1 && namesOf(first).some((a) => (a.field === 'name' || a.field === 'id') && namesOf(second).some((b) => b.field !== a.field && holds(b.field)));
}

/** Pastes clipboard text at the active cell. */
export function pasteText(text: string, at: PasteAt | null): void {
  const { plan, file, copied, selection } = get();
  if (!plan) return;
  const rows = parseTable(text);
  const filled = rows.filter((r) => r.some((v) => !isBlankCell(v))).length;
  if (filled === 0) return showToast('Nothing to paste: copy the cells again');
  if (filled > PASTE_ROWS) return showToast(`${filled} rows: at most ${PASTE_ROWS} can be pasted at once`);
  if (rows.some((r) => r.some((v) => v.length > MAX_TEXT))) return showToast(TEXT_MESSAGE);
  if (copied && copied.unit === (plan.project.time?.unit ?? 'Days') && sameText(text, copied.text)) return pasteCopies(copied.tasks);

  const used = new Set(rows.flatMap((r) => r.flatMap((v, c) => (isBlankCell(v) ? [] : [c]))));
  const { order } = dateOrder(rows.flat(), plan.project.projectStart);
  if (used.size > 1) {
    // Without the blank rows and columns after the last value: whole rows or columns may have been copied.
    const width = Math.max(...used) + 1;
    const table = rows.slice(0, rows.findLastIndex((r) => r.some((v) => !isBlankCell(v))) + 1).map((r) => r.slice(0, width));
    if (!hasText(table, pasteContext(plan, file, order))) return showToast('No task names in the copied cells. To fill tasks already in the plan, copy one column at a time');
    return set({ dialog: { kind: 'paste', rows: table } });
  }

  const [column] = used;
  const cells = rows.map((r) => r[column!] ?? '');
  // One name renames the task, also when blank cells came along (a merged cell). In other columns a blank keeps its row.
  const values = at?.column === 'task' && filled === 1 ? cells.filter((v) => !isBlankCell(v)) : cells;
  if (at && at.column !== 'id' && (at.column !== 'task' || values.length === 1)) {
    const shown = shownIds(get());
    const chosen = at.column === 'task' ? [] : shown.filter((id) => selection.includes(id)); // a name is the active task's
    // Several selected rows take the values; else the active row and, for a list, the rows shown below it.
    const from = values.length > 1 ? shown.indexOf(at.id) : -1;
    return pasteCells(at.column, at.label, chosen.length > 1 ? chosen : from < 0 ? [at.id] : shown.slice(from), values, chosen.length > 1);
  }

  // A list of names. Dates and numbers alone are never tasks: they were meant for cells.
  const named = (values.length > 1 && namesOf(values[0]!).some((n) => n.field === 'name') ? values.slice(1) : values).filter((v) => !isBlankCell(v));
  const tasks = named.filter((v) => hasValue(v) && !isTotal(v));
  const isDate = (v: string) => readDate(v, order, plan.project.projectStart) !== undefined;
  const isAmount = (v: string) => /^\s*[\d.,]+\s*%?\s*$/.test(v) || isDate(v);
  if (!tasks.some((v) => !isAmount(v))) return showToast('Click the cell to paste into, then press Ctrl+V');
  // A table in a mail or on a web page can arrive with one cell per line: a date right before another one, or a number.
  if (startsAsTable(values.filter((v) => !isBlankCell(v)), pasteContext(plan, file, order)) || named.some((v, i) => isDate(v) && isAmount(named[i + 1] ?? ''))) return showToast('This looks like a table that lost its columns. Paste it into Excel, then copy it from there');
  pasteRows(
    tasks.map((v): PastedRow => ({ name: cleanName(v), assigned: [], predecessors: '', remarks: '', extra: {}, cells: [v], unreadable: [] })),
    { seen: false, leftOut: named.length - tasks.length },
  );
}

