// Actual rules (SPEC §5.5). "For calculation" substitutes live in calcStart/calcFinish and are never written.
// Actual dates are whole days in a days plan; an hours plan's carry their hours (§5.14).
import type { Calendar, Slot } from './calendar';
import { isPlanDate } from './dates';
import { makeIssue } from './issues';
import { finishSlotOf, startSlotOf, type Planned } from './schedule';
import { dayEnd } from './hours';
import type { Change, ISODate, Issue, Task, TaskResult, TimeSettings } from './types';

export interface Actuals {
  progress: number; // written value
  actualStart?: ISODate; // written value
  calcStart?: ISODate;
  calcFinish?: ISODate; // set ⇔ completed (or treated as completed)
  actualDuration?: number;
  /**
   * calcStart and calcFinish as slots: the slot it started in (a days plan: the morning) and the slot it ended in (a days
   * plan: the end of the day). An hours plan's entered actual dates keep their hours; substitutes take the day's first
   * hour (a start), or the status time (the status date as a finish).
   */
  startSlot?: Slot;
  finishSlot?: Slot;
}

/**
 * An hours plan's milestone is a moment (§5.14): its Actual Finish's time, else its Actual Start's on the same day, else
 * its day's start (a start milestone sits at the start of the day's first hour) or end.
 */
export function milestoneMoment(task: Task, startMs: boolean, t: TimeSettings): number {
  const startTime = task.actualStart === task.actualFinish ? task.actualStartTime : undefined;
  return task.actualFinishTime ?? startTime ?? (startMs ? t.workStart : dayEnd(t));
}

/** The times of an hours plan's written Actual Start and Finish for its result (TaskResult.actualStartTime). */
export function actualTimes(task: Task, actualStart: ISODate | undefined, milestone: boolean, startMs: boolean, t: TimeSettings): Pick<TaskResult, 'actualStartTime' | 'actualFinishTime'> {
  const moment = milestone ? milestoneMoment({ ...task, actualStart }, startMs, t) : undefined;
  return {
    ...(actualStart !== undefined ? { actualStartTime: task.actualStartTime ?? moment ?? t.workStart } : {}),
    ...(task.actualFinish !== undefined ? { actualFinishTime: task.actualFinishTime ?? moment ?? dayEnd(t) } : {}),
  };
}

/** The last slot done as of the status date (§5.6, §5.14): its end of day, or an hours plan's status time. */
export function statusSlotOf(statusDate: ISODate, statusTime: number | undefined, cal: Calendar): Slot {
  if (cal.time.unit !== 'Hours' || statusTime === undefined) return cal.endOfDay(cal.slotOf(statusDate));
  return startSlotOf(cal, statusDate, false, statusTime) - 1; // the hours that end by the status time are done
}

export function applyActualRules(
  tasks: readonly Task[],
  planned: Map<number, Planned>,
  statusDate: ISODate,
  cal: Calendar,
  issues: Issue[],
  changes: Change[],
  statusSlot: Slot = statusSlotOf(statusDate, undefined, cal),
): Map<number, Actuals> {
  const result = new Map<number, Actuals>();
  const hours = cal.time.unit === 'Hours';
  const first = (d: ISODate) => cal.slotOf(d); // a substitute start: the day's first slot
  const end = (d: ISODate) => (d === statusDate ? statusSlot : cal.endOfDay(cal.slotOf(d))); // a substitute finish

  for (const task of tasks) {
    const plan = planned.get(task.id)!;
    const isMilestone = plan.duration === 0;
    const { id } = task;
    const change = (field: string, from: unknown, to: unknown, kind: Change['kind'], reason: string) =>
      changes.push({ taskId: id, field, from, to, kind, reason });

    // An actual date outside 1950–2199 (e.g. a 2-digit year typed as 0026) is treated as blank (§4.7); it is still written back.
    const planDate = (value: ISODate | undefined, field: string) => {
      if (value === undefined || isPlanDate(value)) return value;
      issues.push(makeIssue('W_BAD_DATE', { id, text: value, field }));
      return undefined;
    };
    let actualStart = planDate(task.actualStart, 'Actual Start');
    const actualFinish = planDate(task.actualFinish, 'Actual Finish');
    // The entered dates as slots: an hours plan's with their hours. A milestone is a moment there (§5.14): an Actual
    // Finish without a time is at its moment (milestoneMoment).
    const enteredStart = actualStart === undefined ? undefined : startSlotOf(cal, actualStart, false, hours ? task.actualStartTime : undefined);
    const finishTime = !hours ? undefined : isMilestone ? milestoneMoment(task, plan.startMs, cal.time) : task.actualFinishTime;
    const enteredFinish = actualFinish === undefined ? undefined : finishSlotOf(cal, actualFinish, false, finishTime);
    // An hours plan's milestone starts and finishes at one moment: its finish slot is the one just before its start.
    const moment = hours && isMilestone ? 1 : 0;

    // Progress: round, clamp to 0–100; Actual Finish set → 100.
    let progress = Number.isFinite(task.progress) ? Math.min(100, Math.max(0, Math.round(task.progress))) : 0;
    if (progress !== task.progress) {
      const clamped = !(task.progress >= 0 && task.progress <= 100);
      change('Progress (%)', task.progress, progress, 'corrected', clamped ? 'Kept within 0–100' : 'Rounded to a whole number');
      if (clamped) issues.push(makeIssue('W_PROGRESS_CLAMPED', { id, v: String(task.progress), c: progress }));
    }
    if (actualFinish !== undefined && progress !== 100) {
      change('Progress (%)', progress, 100, 'corrected', 'Actual Finish is set');
      progress = 100;
    }

    let writtenStart = task.actualStart;
    let startSlot = enteredStart;
    if (isMilestone && actualFinish !== undefined && actualStart === undefined) {
      actualStart = writtenStart = actualFinish;
      startSlot = first(actualFinish);
      change('Actual Start', task.actualStart, actualStart, 'filled', 'Milestone: same as Actual Finish');
    }

    let calcStart = actualStart;
    let calcFinish = actualFinish;
    let finishSlot = enteredFinish;
    if (calcFinish !== undefined && calcStart === undefined) {
      issues.push(makeIssue('W_AF_NO_AS', { id }, { kind: 'setActualStart', taskId: id, value: calcFinish }));
      calcStart = calcFinish;
      startSlot = first(calcFinish);
    }
    if (startSlot !== undefined && finishSlot !== undefined && finishSlot < startSlot - moment) {
      issues.push(makeIssue('W_AF_BEFORE_AS', { id }));
      calcFinish = calcStart;
      finishSlot = hours ? startSlot : cal.endOfDay(startSlot); // the hour it started in; a days plan, that day
    }
    if (isMilestone && calcStart !== undefined && startSlot! <= statusSlot && calcFinish === undefined) {
      // A milestone with an entered Actual Start only, on or before SD: achieved that day (no substitute start reaches
      // here). A future one is more likely a forecast typed in the wrong column: W_FUTURE_ACTUAL only.
      issues.push(makeIssue('W_MS_NO_AF', { id }, { kind: 'setActualFinish', taskId: id, value: calcStart }));
      calcFinish = calcStart;
      // An hours plan's: at its Actual Start's moment, a start milestone's day start when it has no time.
      finishSlot = hours && (plan.startMs || task.actualStartTime !== undefined) ? startSlot! - 1 : cal.endOfDay(cal.slotOf(calcStart));
      if (progress !== 100) {
        change('Progress (%)', progress, 100, 'corrected', 'Milestone reached on its Actual Start');
        progress = 100;
      }
    }
    const assumed = plan.start < statusDate ? plan.start : statusDate; // start used when progress has none
    if (progress === 100 && calcFinish === undefined) {
      // With no start either, the fix also sets the start used for calculation, so applying it changes no number.
      const startToo = !isMilestone && calcStart === undefined;
      issues.push(
        makeIssue('W_100_NO_AF', { id }, { kind: 'setActualFinish', taskId: id, value: statusDate, ...(startToo ? { actualStart: assumed } : {}) }),
      );
      calcFinish = statusDate;
      finishSlot = end(statusDate);
      if (isMilestone && calcStart === undefined) {
        calcStart = statusDate;
        startSlot = first(statusDate);
      }
    }
    if (progress > 0 && calcStart === undefined) {
      issues.push(makeIssue('W_PROGRESS_NO_AS', { id }, { kind: 'setActualStart', taskId: id, value: assumed }));
      calcStart = assumed;
      startSlot = first(assumed);
    }
    if (startSlot !== undefined && finishSlot !== undefined && finishSlot < startSlot - moment) {
      // only when a substitute finish (status date) precedes a future start
      calcFinish = calcStart;
      finishSlot = cal.endOfDay(startSlot);
    }
    if ((enteredStart !== undefined && enteredStart > statusSlot) || (enteredFinish !== undefined && enteredFinish > statusSlot)) {
      issues.push(makeIssue('W_FUTURE_ACTUAL', { id }));
    }

    let actualDuration: number | undefined;
    if (calcStart !== undefined) {
      if (isMilestone) actualDuration = 0;
      else if (hours) {
        // Hours plan (§5.14): working hours from the hour it started to the hour it ended, or the status time.
        if (finishSlot !== undefined) actualDuration = Math.max(1, cal.countSlots(startSlot!, finishSlot));
        else if (startSlot! <= statusSlot) actualDuration = Math.max(1, cal.countSlots(startSlot!, statusSlot));
      } else if (calcFinish !== undefined) actualDuration = Math.max(1, cal.countWorkdays(calcStart, calcFinish));
      else if (calcStart <= statusDate) actualDuration = Math.max(1, cal.countWorkdays(calcStart, statusDate));
    }

    result.set(id, { progress, actualStart: writtenStart, calcStart, calcFinish, actualDuration, startSlot, finishSlot });
  }
  return result;
}
