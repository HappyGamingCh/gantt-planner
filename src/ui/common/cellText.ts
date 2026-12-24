// A grid cell's text (SPEC §7.7), for the grid, Print Gantt (§9.4) and the toast of Ctrl+C (§7.15).
import type { ColumnKey } from '../../config';
import { dayEnd } from '../../engine/hours';
import type { Row } from '../../store/selectors';
import { formatDate, formatDays, formatVariance, unitOf, withClock } from './format';
import { STATUS_LABEL } from './status';

/** A cell's date with an hours plan's time (§7.7): a start at its hour, a finish at the end of its last hour. */
export const dateText = (row: Row, d: string | undefined, minutes: number | undefined, kind: 'start' | 'finish') =>
  !d ? '' : row.time ? withClock(formatDate(d), minutes ?? (kind === 'start' ? row.time.workStart : dayEnd(row.time))) : formatDate(d);

/** Actual Finish as shown: the task's own, or a major task's roll-up (§5.12), whatever its row in the file said. */
export const actualFinishOf = ({ task, r }: Row): string | undefined => (r.summary ? r.summary.actualFinish : task.actualFinish);

/** A cell's text as the grid shows it, on one line. */
export function cellText(key: ColumnKey | 'id' | 'task', row: Row): string {
  const { task, r } = row;
  const unit = unitOf(r);
  switch (key) {
    case 'id':
      return String(task.id);
    case 'task':
      return task.name;
    case 'assigned':
      return task.assigned.join(', ');
    case 'duration':
      return formatDays(r.plannedDuration, unit);
    case 'start':
      return dateText(row, r.plannedStart, r.plannedStartTime, 'start');
    case 'finish':
      return dateText(row, r.plannedFinish, r.plannedFinishTime, 'finish');
    case 'predecessors':
      return r.predecessorsText;
    case 'successors':
      return r.successorsText;
    case 'progress':
      return `${r.progress}%`;
    case 'actualStart':
      return dateText(row, r.actualStart, r.actualStartTime, 'start');
    case 'actualFinish':
      return dateText(row, actualFinishOf(row), r.actualFinishTime, 'finish');
    case 'actualDuration':
      return r.actualDuration === undefined ? '' : formatDays(r.actualDuration, unit);
    case 'forecastStart':
      return r.status === 'Cancelled' ? '' : dateText(row, r.forecastStart, r.forecastStartTime, 'start'); // no forecast (§5.13)
    case 'forecastFinish':
      return r.status === 'Cancelled' ? '' : dateText(row, r.forecastFinish, r.forecastFinishTime, 'finish');
    case 'variance':
      return formatVariance(r.variance, unit);
    case 'status':
      return STATUS_LABEL[r.status];
    case 'critical':
      return r.critical ? 'Yes' : '';
    case 'remarks':
      return task.remarks.replace(/\s*\n\s*/g, ' ');
    case 'scope':
      return r.scope ?? '';
  }
}
