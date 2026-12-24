// Ctrl+C on the grid (SPEC §7.15): what the active cell and the selection copy, as text Excel reads the way Save writes
// it (§4.8), and what the toast says. Pure.
import type { ColumnKey } from '../../config';
import type { Task, TaskResult } from '../../engine/types';
import { cellText as valueText } from '../../excel/cells';
import { tableText } from '../../excel/clipboardText';
import type { CellValue } from '../../excel/exceljs';
import { COLUMN_OF, type TaskField } from '../../excel/schema';
import { writtenValue } from '../../excel/writtenValues';
import { rowsOf, shownRows, type Row } from '../../store/selectors';
import type { Copied, CopiedTask, State } from '../../store/store';
import { cellText } from '../common/cellText';
import { plural } from '../common/format';
import type { GridCell } from './gridKeys';

export interface Copy {
  text: string;
  message: string; // the toast
  /** The toast of Ctrl+X, which only copies. */
  cutMessage: string;
  /** The tasks behind the text, when whole tasks were copied. */
  copied: Copied | null;
}

/** The value of the Tasks sheet each grid column shows. */
const FIELD_OF: Record<ColumnKey | 'id' | 'task', TaskField> = {
  id: 'id',
  task: 'name',
  assigned: 'assigned',
  duration: 'plannedDuration',
  start: 'plannedStart',
  finish: 'plannedFinish',
  predecessors: 'predecessors',
  successors: 'successors',
  progress: 'progress',
  actualStart: 'actualStart',
  actualFinish: 'actualFinish',
  actualDuration: 'actualDuration',
  forecastStart: 'forecastStart',
  forecastFinish: 'forecastFinish',
  variance: 'variance',
  status: 'status',
  critical: 'critical',
  remarks: 'remarks',
  scope: 'scope',
};

/** A cell as Save writes it, in words Excel reads as the same value: a half day is 12:00, a day's end at 24:00 is 23:59. */
function fieldText(task: Task, r: TaskResult, field: TaskField): string {
  const value = writtenValue(task, r, field);
  if (value === undefined) return '';
  if (field === 'progress') return `${value}%`;
  return COLUMN_OF[field].kind === 'date' ? String(value).replace(/ (afternoon|midday)$/, ' 12:00').replace(/24:00$/, '23:59') : String(value);
}

/** Columns of copied tasks, in the Tasks sheet's order. */
const TASK_FIELDS: readonly TaskField[] = ['id', 'level', 'name', 'assigned', 'predecessors', 'plannedStart', 'plannedDuration', 'plannedFinish', 'progress', 'actualStart', 'actualFinish', 'remarks'];

function tasksText(rows: readonly Row[]): string {
  const { time } = rows[0]!;
  const fields = TASK_FIELDS.filter((f) => f !== 'level' || rows.some(({ r }) => r.level > 1));
  const own = [...new Set(rows.flatMap(({ task }) => Object.keys(task.extra)))];
  // The unit goes along: hours pasted into a days plan must not be read as days.
  const heading = fields.map((f) => (f === 'plannedDuration' ? `${COLUMN_OF[f].header} (${time ? 'h' : 'd'})` : COLUMN_OF[f].header));
  return tableText([[...heading, ...own], ...rows.map(({ task, r }) => [...fields.map((f) => fieldText(task, r, f)), ...own.map((key) => valueText((task.extra[key] ?? null) as CellValue))])]);
}

/** What a copy of the task starts with (§7.15): its plan as calculated, never its progress. */
function copiedTask({ task, r }: Row): CopiedTask {
  return {
    id: task.id,
    level: r.level,
    tracked: !r.summary && (task.progress > 0 || task.actualStart !== undefined || task.actualFinish !== undefined),
    name: task.name,
    assigned: task.assigned,
    predecessorsText: r.summary ? '' : r.predecessorsText,
    plannedStart: r.plannedStart,
    ...(r.plannedStartPM ? { plannedStartPM: true } : {}),
    ...(r.plannedStartTime !== undefined ? { plannedStartTime: r.plannedStartTime } : {}),
    plannedDuration: r.plannedDuration,
    remarks: task.remarks,
    extra: task.extra,
  };
}

const LONGEST = 60; // characters of a cell in the toast
const HOW_TO_MOVE = 'To move tasks, hold and drag them, or press Alt+↑ or Alt+↓: they keep their progress and links';

/**
 * What Ctrl+C copies: the cell, that column of the selected rows, or, on the ID (and on Task with several rows
 * selected), the selected tasks. Null with nothing active and nothing selected. `label`: the active column's heading.
 */
export function copyOf(s: Pick<State, 'plan' | 'result' | 'filters' | 'pinned' | 'collapsed' | 'selection'>, active: GridCell | null, label: string): Copy | null {
  if (!s.plan || !s.result) return null;
  const all = rowsOf(s.plan, s.result);
  const shown = shownRows(all, s.filters, s.pinned, s.collapsed);
  const chosen = shown.filter((row) => s.selection.includes(row.task.id));
  const row = shown.find((x) => x.task.id === active?.id);

  if (!active || active.col === 'id' || (active.col === 'task' && chosen.length > 1)) {
    const rows = chosen.length > 0 ? withHidden(chosen, shownRows(all, s.filters, s.pinned), s.collapsed) : row ? [row] : [];
    if (rows.length === 0) return null;
    const text = tasksText(rows);
    const message = `${plural(rows.length, 'task')} copied`;
    return { text, message, cutMessage: `${message}, not moved. ${HOW_TO_MOVE}`, copied: { text, unit: rows[0]!.time ? 'Hours' : 'Days', tasks: rows.map(copiedTask) } };
  }

  const { col } = active;
  const field = FIELD_OF[col];
  const rows = chosen.length > 1 ? chosen : row ? [row] : [];
  const values = rows.map(({ task, r }) => fieldText(task, r, field));
  if (rows.length === 0) return null;
  const cells = (text: string, message: string, cutMessage = message): Copy => ({ text, message, cutMessage, copied: null });
  if (values.every((v) => v === '')) return cells('', rows.length > 1 ? 'These cells are empty' : 'The cell is empty');
  const text = tableText(values.map((v) => [v]));
  if (rows.length > 1) {
    const message = `${label} of ${plural(rows.length, 'task')} copied`;
    return cells(text, message, `${message}, not cut: the cells keep their values`);
  }
  const says = cellText(col, rows[0]!);
  const short = says.length > LONGEST ? `${says.slice(0, LONGEST).trimEnd()}…` : says;
  return cells(text, `Copied: ${short}${col === 'task' ? '. To copy the whole task, click its ID' : ''}`, `Copied: ${short}, not cut${col === 'task' ? `. ${HOW_TO_MOVE}` : ': the cell keeps its value'}`);
}

/** The chosen rows, each collapsed major task with its tasks. `matching`: the rows shown if nothing were collapsed. */
function withHidden(chosen: readonly Row[], matching: readonly Row[], collapsed: readonly number[]): Row[] {
  const out: Row[] = [];
  let inside = Infinity; // Level of the collapsed major task the rows after it are in
  for (const row of matching) {
    if (row.r.level <= inside) inside = Infinity;
    if (inside === Infinity && !chosen.some((c) => c.task.id === row.task.id)) continue;
    out.push(row);
    if (inside === Infinity && row.r.summary && collapsed.includes(row.task.id)) inside = row.r.level;
  }
  return out;
}
