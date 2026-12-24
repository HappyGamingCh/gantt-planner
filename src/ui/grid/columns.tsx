// Grid columns (SPEC §6, §7.6, §7.7): ID and Task always, then the columns chosen per mode (Columns popover),
// in this order. `field` + `editor` make a column editable, subject to the mode rules of edit.ts.
import { Flag, GripVertical, Link2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { GRID_WIDTH, TASK_WIDTH, type ColumnKey } from '../../config';
import type { Project } from '../../engine/types';
import { finishSetByLink, type EditField } from '../../store/edit';
import type { AssigneeInfo, Row } from '../../store/selectors';
import { dayEnd, formatTime as clock } from '../../engine/hours';
import { actualFinishOf, dateText } from '../common/cellText';
import { formatDays, formatVariance, plural, unitOf } from '../common/format';
import { AssigneeChips, ProgressCell, ScopeChip, StatusChip } from './cells';
import { OutlineSlot } from './outlineCells';

/** `multiline`: a text that keeps its line breaks (Remarks; Alt+Enter adds one, as in Excel). */
export type Editor = 'text' | 'multiline' | 'number' | 'date' | 'assigned' | 'predecessors' | 'progress';

export interface Column {
  key: 'id' | 'task' | ColumnKey;
  /** Header and Columns-popover label; some differ by mode. */
  header: (mode: Project['mode']) => string;
  /** px; for Task the minimum, as it takes any spare grid width. */
  width: number;
  align?: 'right';
  /** Extra class on the column's header and body cells (Grid.css). */
  className?: string;
  field?: EditField;
  editor?: Editor;
  /** What the editor starts with. */
  editValue?: (row: Row) => string;
  /** Calculated here: grey text, tooltip "Calculated", never editable. */
  calc?: (row: Row) => boolean;
  /** A date column: in an hours plan it shows times too, and is wider (§7.7). */
  dateTime?: true;
  render: (row: Row, info: Map<string, AssigneeInfo>) => ReactNode;
}

const label = (text: string) => () => text;
const always = () => true;
/** A date editor's value: `2026-11-02`, or an hours plan's `2026-11-02T13:00` (the end of a day at midnight: 23:59). */
const dateValue = (row: Row, d: string | undefined, minutes: number | undefined, kind: 'start' | 'finish') =>
  !d ? '' : row.time ? `${d}T${clock(Math.min(23 * 60 + 59, minutes ?? (kind === 'start' ? row.time.workStart : dayEnd(row.time))))}` : d;

const ASSIGNED_W = 116;
/** The Assigned cell's padding, left + right (Grid.css `.cell-chips`: 6 px a side, so two tags such as ACME + NDT fit). */
const CHIPS_PADDING = 12;

/** A list of links: "…" where it is longer than its column, all of it in the tooltip. */
const LinksText = ({ text }: { text: string }) =>
  text === '' ? null : (
    <span className="links-text" title={text}>
      {text}
    </span>
  );

// Widths fit each column's values; long headers wrap onto two lines (Grid.css), so the default columns of each
// mode fit a 1280–1440 px window (SPEC §6, §7.3).
const CATALOG: Column[] = [
  {
    key: 'id',
    header: label('ID'),
    width: 40,
    align: 'right',
    // The grip shows on hover: dragging it moves the row at once (a hold anywhere on the row does too, §7.7).
    render: ({ task }) => (
      <>
        <span className="row-grip" data-grip="" aria-hidden="true" title="Drag to move the row">
          <GripVertical size={12} />
        </span>
        {task.id}
      </>
    ),
  },
  {
    key: 'task',
    header: label('Task'),
    width: TASK_WIDTH.min,
    field: 'name',
    editor: 'text',
    editValue: ({ task }) => task.name,
    // Separate flex items, so only the name ends with "…" and the New tag stays visible. The outline slot indents the
    // row by its Level and holds a major task's chevron (§7.7).
    render: (row) => (
      <>
        <OutlineSlot row={row} />
        {row.r.status === 'Late' && <span className="late-dot" aria-label="Late" />}
        <span className={row.r.summary ? 'task-name task-summary' : 'task-name'} title={row.task.name}>
          {row.task.name}
        </span>
        {row.r.summary && (
          <span className="task-count" title={plural(row.r.summary.tasks, 'task')}>
            {row.r.summary.tasks}
          </span>
        )}
        {row.task.isNewThisSession && (
          <span className="new-tag" title="Added in Track mode this session: planned dates, duration and predecessors stay editable">
            New
          </span>
        )}
      </>
    ),
  },
  {
    key: 'assigned',
    header: label('Assigned'),
    width: ASSIGNED_W,
    className: 'cell-chips',
    field: 'assigned',
    editor: 'assigned',
    render: ({ task }, info) => <AssigneeChips names={task.assigned} info={info} budget={ASSIGNED_W - CHIPS_PADDING} />,
  },
  {
    key: 'duration',
    header: label('Duration'),
    width: 68,
    align: 'right',
    field: 'plannedDuration',
    editor: 'number',
    editValue: ({ r }) => String(r.plannedDuration),
    render: ({ r }) => formatDays(r.plannedDuration, unitOf(r)),
  },
  {
    key: 'start',
    header: (mode) => (mode === 'Plan' ? 'Start' : 'Planned Start'),
    width: 96,
    field: 'plannedStart',
    editor: 'date',
    editValue: (row) => dateValue(row, row.r.plannedStart, row.r.plannedStartTime, 'start'),
    calc: ({ r }) => r.links.length > 0,
    dateTime: true,
    // The cell's tooltip says why it can't be edited in this mode (Grid.tsx, readOnlyReason).
    render: (row) =>
      row.r.links.length > 0 ? (
        <span className="linked">
          <Link2 size={12} aria-hidden="true" />
          {dateText(row, row.r.plannedStart, row.r.plannedStartTime, 'start')}
        </span>
      ) : (
        dateText(row, row.r.plannedStart, row.r.plannedStartTime, 'start')
      ),
  },
  {
    key: 'finish',
    header: (mode) => (mode === 'Plan' ? 'Finish' : 'Planned Finish'),
    width: 84,
    field: 'plannedFinish',
    editor: 'date',
    editValue: (row) => dateValue(row, row.r.plannedFinish, row.r.plannedFinishTime, 'finish'),
    calc: ({ r }) => finishSetByLink(r),
    dateTime: true,
    // A finish an FF link sets shows the link icon, like a linked start (§7.7).
    render: (row) =>
      finishSetByLink(row.r) ? (
        <span className="linked">
          <Link2 size={12} aria-hidden="true" />
          {dateText(row, row.r.plannedFinish, row.r.plannedFinishTime, 'finish')}
        </span>
      ) : (
        dateText(row, row.r.plannedFinish, row.r.plannedFinishTime, 'finish')
      ),
  },
  {
    key: 'predecessors',
    header: label('Predecessors'),
    width: 96,
    field: 'predecessorsText',
    editor: 'predecessors',
    editValue: ({ r }) => r.predecessorsText,
    render: ({ r }) => <LinksText text={r.predecessorsText} />,
  },
  { key: 'successors', header: label('Successors'), width: 96, calc: always, render: ({ r }) => <LinksText text={r.successorsText} /> },
  { key: 'progress', header: label('Progress'), width: 88, field: 'progress', editor: 'progress', render: ({ r }) => <ProgressCell progress={r.progress} status={r.status} /> },
  {
    key: 'actualStart',
    header: label('Actual Start'),
    width: 84,
    field: 'actualStart',
    editor: 'date',
    editValue: (row) => dateValue(row, row.r.actualStart, row.r.actualStartTime, 'start'),
    dateTime: true,
    render: (row) => dateText(row, row.r.actualStart, row.r.actualStartTime, 'start'),
  },
  {
    key: 'actualFinish',
    header: label('Actual Finish'),
    width: 84,
    field: 'actualFinish',
    editor: 'date',
    editValue: (row) => dateValue(row, actualFinishOf(row), row.r.actualFinishTime, 'finish'),
    dateTime: true,
    render: (row) => dateText(row, actualFinishOf(row), row.r.actualFinishTime, 'finish'),
  },
  {
    key: 'actualDuration',
    header: label('Actual Duration'),
    width: 72,
    align: 'right',
    calc: always,
    render: ({ r }) => (r.actualDuration === undefined ? '' : formatDays(r.actualDuration, unitOf(r))),
  },
  // A cancelled task has no forecast (§5.13): blank, as in the file.
  { key: 'forecastStart', header: label('Forecast Start'), width: 84, calc: always, dateTime: true, render: (row) => (row.r.status === 'Cancelled' ? '' : dateText(row, row.r.forecastStart, row.r.forecastStartTime, 'start')) },
  {
    key: 'forecastFinish',
    header: label('Forecast Finish'),
    width: 84,
    calc: always,
    dateTime: true,
    render: (row) => (row.r.status === 'Cancelled' ? '' : <span className={row.r.variance > 0 ? 'text-late' : undefined}>{dateText(row, row.r.forecastFinish, row.r.forecastFinishTime, 'finish')}</span>),
  },
  {
    key: 'variance',
    header: label('Variance'),
    width: 68,
    align: 'right',
    calc: always,
    render: ({ r }) => <span className={r.variance > 0 ? 'text-late' : r.variance < 0 ? 'text-early' : 'text-muted'}>{formatVariance(r.variance, unitOf(r))}</span>,
  },
  { key: 'status', header: label('Status'), width: 100, calc: always, render: ({ r }) => <StatusChip status={r.status} /> },
  {
    key: 'critical',
    header: label('Critical'),
    width: 72,
    calc: always,
    render: ({ r }) =>
      r.critical && (
        <span className="flagged text-late">
          <Flag size={12} aria-hidden="true" />
          Yes
        </span>
      ),
  },
  {
    key: 'remarks',
    header: label('Remarks'),
    width: 200,
    field: 'remarks',
    editor: 'multiline',
    editValue: ({ task }) => task.remarks,
    render: ({ task }) => (
      <span className="task-name" title={task.remarks}>
        {task.remarks}
      </span>
    ),
  },
  // §5.13: set in the drawer (double-click opens it).
  { key: 'scope', header: label('Scope'), width: 88, render: ({ r }) => r.scope && <ScopeChip scope={r.scope} /> },
];

/** A major task's cells other than ID, Task and Remarks are calculated from its tasks (§5.12). */
const SUMMARY_OWN: readonly Column['key'][] = ['id', 'task', 'remarks'];
export const isCalcCell = (row: Row, c: Column): boolean => (row.r.summary !== undefined && !SUMMARY_OWN.includes(c.key)) || (c.calc?.(row) ?? false);

/** Optional columns, for the Columns popover. */
export const OPTIONAL = CATALOG.filter((c) => c.key !== 'id' && c.key !== 'task');

/**
 * ID, Task and the chosen columns, in catalog order. `hours`: an hours plan's date columns are wider, for the time;
 * `taskWidth`: the Task column's least width (§7.7); `maxId`: the plan's largest ID, which its column shows whole.
 */
export function visibleColumns(shown: readonly ColumnKey[], hours = false, taskWidth: number = TASK_WIDTH.min, maxId = 0): Column[] {
  const columns = CATALOG.filter((c) => c.key === 'id' || c.key === 'task' || shown.includes(c.key));
  const digits = String(maxId).length;
  const width = (c: Column) => {
    if (c.key === 'task') return taskWidth;
    if (c.key === 'id' && digits > 3) return Math.ceil(digits * ID_DIGIT) + ID_ROOM;
    return hours && c.dateTime ? c.width + DATE_TIME_EXTRA : c.width;
  };
  return columns.map((c) => ({ ...c, width: width(c) }));
}

/** Width of an ID's digit (12 px, tabular), and the room beside an ID of four digits or more: its grip on hover, and the padding (Grid.css). */
const ID_DIGIT = 7.2;
const ID_ROOM = 14 + 10;

/** Width a time adds to a date column (` 13:00` at 13 px). */
export const DATE_TIME_EXTRA = 36;

/** ID and Task stay in view when the grid scrolls sideways. */
export const STICKY_COLUMNS = 2;

/** Grid tracks: fixed widths, except Task, which takes any spare width (no empty strip in a wide grid). */
export function gridTemplate(columns: readonly Column[]): string {
  return columns.map((c) => (c.key === 'task' ? `minmax(${c.width}px, 1fr)` : `${c.width}px`)).join(' ');
}

export function columnsWidth(columns: readonly Column[]): number {
  return columns.reduce((sum, c) => sum + c.width, 0);
}

/** §7.3 "fit the columns": the grid width that shows every visible column, up to 60 % of the workspace (320–900 px). */
export function autoGridWidth(columns: number, workspace: number): number {
  return Math.min(GRID_WIDTH.max, Math.max(GRID_WIDTH.min, Math.min(columns + 1, Math.round(workspace * GRID_WIDTH.share))));
}
