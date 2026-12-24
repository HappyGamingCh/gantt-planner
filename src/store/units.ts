// Switching a plan's Duration Unit (SPEC §5.14, §8, Plan mode): every duration, lag and planned time is converted,
// and each converted value is listed in Changes. Pure.
import { endMoment, finishIndexAt, hourEnd, hourStart, startIndexAt, statusMoment } from '../engine/hours';
import { formatLinks, parsePredecessors } from '../engine/links';
import { withTime } from '../engine/schedule';
import type { Change, Plan, Task, TimeSettings } from '../engine/types';
import { cellText, parseDuration } from '../excel/cells';
import type { CellValue } from '../excel/exceljs';
import { setByUser } from './rules';

const hoursOf = (t: TimeSettings | undefined) => (t?.unit === 'Hours' ? t.hoursPerDay : undefined);

/** Whether going from `from` to `to` changes the unit (Days ↔ Hours), which converts the plan. */
export const unitChanges = (from: TimeSettings | undefined, to: TimeSettings | undefined): boolean => (from?.unit ?? 'Days') !== (to?.unit ?? 'Days');

/**
 * The plan in the new unit: Days → Hours multiplies durations by H (half a day is H ÷ 2 hours, rounded up when H is
 * odd), keeps a lag's days as `d` when they come to whole hours (else whole hours, rounded up), and starts an afternoon
 * start at the first hour of the day's second half (a midday finish ends just before it). Hours → Days divides by H and
 * rounds up to half days; times become half days and actual times go (a days plan's actual dates are whole days: a finish,
 * a reached milestone or a status at 00:00 is the day before).
 *
 * `durationCell`: a task's Planned Duration cell. Text in it that the old unit couldn't read (`4h` in a days plan) is the
 * duration when the new one can, as it would be at the next open (§4.7).
 */
export function convertPlan(plan: Plan, to: TimeSettings, durationCell: (task: Task) => CellValue = () => null): { plan: Plan; changes: Change[] } {
  const changes: Change[] = [];
  const fromHours = hoursOf(plan.project.time);
  const toHours = hoursOf(to);
  if ((fromHours === undefined) === (toHours === undefined)) return { plan: { ...plan, project: { ...plan.project, time: to } }, changes };
  const reason = toHours !== undefined ? 'Converted to hours' : 'Converted to days';
  const change = (taskId: number, field: string, from: unknown, value: unknown, why = reason) => from !== value && changes.push({ taskId, field, from, to: value, kind: 'corrected', reason: why });

  const tasks = plan.tasks.map((task): Task => {
    const next: Task = { ...task };
    // Durations (a milestone stays 0).
    const text = task.unparsed?.includes('plannedDuration') ? durationCell(task) : null;
    const typed = parseDuration(text, false, toHours).value;
    if (typed !== undefined) {
      next.plannedDuration = toHours !== undefined ? Math.round(typed) : Math.round(typed * 2) / 2;
      Object.assign(next, setByUser(task, { plannedDuration: next.plannedDuration }));
      change(task.id, 'Planned Duration', cellText(text).trim(), next.plannedDuration, toHours !== undefined ? 'Read as hours' : 'Read as days');
    } else if (task.plannedDuration !== undefined) {
      next.plannedDuration = toHours !== undefined ? Math.ceil(task.plannedDuration * toHours) : Math.ceil((task.plannedDuration / fromHours!) * 2) / 2;
      change(task.id, 'Planned Duration', task.plannedDuration, next.plannedDuration);
    }
    // Lags, in the notation (unreadable tokens stay as typed).
    const tokens = parsePredecessors(task.predecessorsText, fromHours);
    if (tokens.some((t) => t.link && t.link.lag !== 0)) {
      const links = tokens.map((t) => {
        if (!t.link || t.link.lag === 0) return t;
        const l = t.link;
        if (toHours !== undefined) {
          const exact = Number.isInteger(Math.round(l.lag * toHours * 1e6) / 1e6);
          return { ...t, link: exact ? { ...l, unit: 'd' as const } : { predId: l.predId, type: l.type, lag: Math.sign(l.lag) * Math.ceil(Math.abs(l.lag) * toHours) } };
        }
        // Half days, rounded up (a `d` lag of an hours plan can be a quarter day).
        const days = Math.sign(l.lag) * (Math.ceil((Math.abs(l.unit === 'd' ? l.lag : l.lag / fromHours!) * 2) - 1e-9) / 2);
        return { ...t, link: { predId: l.predId, type: l.type, lag: days } };
      });
      const text = links.every((t) => t.link) ? formatLinks(links.map((t) => t.link!)) : links.map((t) => (t.link ? formatLinks([t.link]) : t.raw)).join(', ');
      next.predecessorsText = text;
      change(task.id, 'Predecessors', task.predecessorsText, text);
    }
    // Times of day: half days ↔ hours.
    delete next.plannedStartPM;
    delete next.plannedFinishMidday;
    delete next.plannedStartTime;
    delete next.plannedFinishTime;
    delete next.actualStartTime;
    delete next.actualFinishTime;
    if (toHours !== undefined) {
      const half = Math.ceil(toHours / 2); // the first hour of the day's second half
      if (task.plannedStartPM) next.plannedStartTime = hourStart(half, to);
      if (task.plannedFinishMidday) next.plannedFinishTime = hourEnd(half - 1, to);
    } else {
      // The reverse of the above: a start in the day's second half is an afternoon, a finish in its first half a midday.
      // A time outside the working day keeps its date's morning or end; a one-hour day has no halves.
      const from = plan.project.time!;
      const half = Math.ceil(fromHours! / 2);
      const startAt = task.plannedStartTime === undefined ? -1 : startIndexAt(task.plannedStartTime, from);
      const finishAt = task.plannedFinishTime === undefined ? -1 : finishIndexAt(task.plannedFinishTime, from);
      if (half < fromHours! && startAt >= half && startAt < fromHours!) next.plannedStartPM = true;
      if (half < fromHours! && finishAt >= 0 && finishAt < half) next.plannedFinishMidday = true;
      if (task.actualFinish !== undefined) next.actualFinish = endMoment(task.actualFinish, task.actualFinishTime).date;
      if (task.plannedDuration === 0 && task.actualStart !== undefined) next.actualStart = endMoment(task.actualStart, task.actualStartTime).date;
      // Listed with the 00:00 that explains the other date.
      if (next.actualStart !== task.actualStart) change(task.id, 'Actual Start', withTime(task.actualStart!, task.actualStartTime), next.actualStart);
      if (next.actualFinish !== task.actualFinish) change(task.id, 'Actual Finish', withTime(task.actualFinish!, task.actualFinishTime), next.actualFinish);
    }
    return next;
  });
  const project = { ...plan.project, time: to };
  if (toHours === undefined) {
    project.statusDate = statusMoment(plan.project).date;
    delete project.statusTime;
  }
  return { plan: { ...plan, project, tasks }, changes };
}
