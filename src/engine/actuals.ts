// Actual rules (SPEC §5.5). "For calculation" substitutes live in calcStart/calcFinish and are never written.
// Actual dates are whole days in a days plan; an hours plan's carry their hours (§5.14).
import type { Calendar, Slot } from './calendar';
import { addDays, isPlanDate, toDayNumber } from './dates';
import { makeIssue } from './issues';
import { finishSlotOf, slotEndTime, slotStartTime, startSlotOf, type Planned } from './schedule';
import { dayEnd, startIndexAt } from './hours';
import type { Change, ISODate, Issue, Task, TaskResult, TimeSettings } from './types';

/** A date and a time of day, in minutes after midnight. */
export interface Moment {
  date: ISODate;
  time: number;
}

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
  /**
   * An hours plan (§5.14): when it started and finished, where that isn't the working hour it counts as (its slots): a
   * milestone is shown at its moment, and work outside the working hours when it was done.
   */
  shownStart?: Moment;
  shownFinish?: Moment;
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
  return cal.slotOf(statusDate, startIndexAt(statusTime, cal.time)) - 1; // the hours that end by the status time are done
}

/**
 * The actual dates and progress of each task as the calculation uses them. A cancelled task's are a record of what was
 * done (§5.13): of these rules only Progress as a whole number from 0 to 100 applies to it.
 */
export function applyActualRules(
  tasks: readonly Task[],
  planned: Map<number, Planned>,
  statusDate: ISODate,
  cal: Calendar,
  issues: Issue[],
  changes: Change[],
  statusTime?: number,
  cancelled: ReadonlySet<number> = new Set(),
): Map<number, Actuals> {
  const result = new Map<number, Actuals>();
  const hours = cal.time.unit === 'Hours';
  const statusSlot = statusSlotOf(statusDate, statusTime, cal);
  const first = (d: ISODate) => cal.slotOf(d); // a substitute start: the day's first slot
  const clock = (d: ISODate, minutes: number) => toDayNumber(d) * 24 * 60 + minutes;
  /**
   * After the status date, or after its time when an hours plan's has one. Entered dates are compared by the clock (§5.5,
   * §5.14), not by the working hours they count as: work can go on after the last one.
   */
  const later = (d: ISODate, minutes: number) =>
    hours && statusTime !== undefined ? clock(d, minutes) > clock(statusDate, statusTime) : d > statusDate;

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
    // A date alone is its whole day: a start is then at its beginning, a finish at the end of its working day; a milestone
    // is a moment in an hours plan (§5.14, milestoneMoment).
    const startTime = task.actualStartTime ?? 0;
    const finishTime = hours && isMilestone ? milestoneMoment(task, plan.startMs, cal.time) : task.actualFinishTime;
    const futureStart = actualStart !== undefined && later(actualStart, startTime);
    const futureFinish = actualFinish !== undefined && later(actualFinish, finishTime ?? dayEnd(cal.time));

    let startSlot = actualStart === undefined ? undefined : startSlotOf(cal, actualStart, false, hours ? task.actualStartTime : undefined);
    let calcFinish: ISODate | undefined;
    let finishSlot: Slot | undefined;
    let finished: Moment | undefined; // when it finished on the clock (an hours plan)
    /** Finished on `d`, at `time` in an hours plan (none: at the end of its working day). */
    const finishAt = (d: ISODate, time: number | undefined) => {
      calcFinish = d;
      finishSlot = finishSlotOf(cal, d, false, time);
      if (hours) finished = { date: d, time: time ?? dayEnd(cal.time) };
    };
    /** A milestone's moment from its Actual Start alone (an hours plan's). */
    const startMoment = () => (hours ? milestoneMoment({ ...task, actualFinish: task.actualStart, actualFinishTime: undefined }, plan.startMs, cal.time) : undefined);
    if (actualFinish !== undefined) finishAt(actualFinish, finishTime);

    // Progress: round, clamp to 0–100; Actual Finish set → 100.
    let progress = Number.isFinite(task.progress) ? Math.min(100, Math.max(0, Math.round(task.progress))) : 0;
    if (progress !== task.progress) {
      const clamped = !(task.progress >= 0 && task.progress <= 100);
      change('Progress (%)', task.progress, progress, 'corrected', clamped ? 'Kept within 0–100' : 'Rounded to a whole number');
      if (clamped) issues.push(makeIssue('W_PROGRESS_CLAMPED', { id, v: String(task.progress), c: progress }));
    }
    let writtenStart = task.actualStart;
    let calcStart = actualStart;

    if (!cancelled.has(id)) {
      if (actualFinish !== undefined && progress !== 100) {
        change('Progress (%)', progress, 100, 'corrected', 'Actual Finish is set');
        progress = 100;
      }
      if (isMilestone && actualFinish !== undefined && actualStart === undefined) {
        calcStart = actualStart = writtenStart = actualFinish;
        startSlot = first(actualFinish);
        change('Actual Start', task.actualStart, actualStart, 'filled', 'Milestone: same as Actual Finish');
      }
      if (calcFinish !== undefined && calcStart === undefined) {
        calcStart = finishTime === 0 ? addDays(calcFinish, -1) : calcFinish; // 00:00 ends the day before (§4.8)
        issues.push(makeIssue('W_AF_NO_AS', { id }, { kind: 'setActualStart', taskId: id, value: calcStart }));
        startSlot = first(calcStart);
      }
      /** For a finish before the start: finished as soon as it started, the hour it started in or, in a days plan, that day. */
      const finishAtStart = () => {
        finishAt(calcStart!, startMoment());
        if (hours && !isMilestone) {
          finishSlot = startSlot;
          finished = undefined;
        }
      };
      // On one day only an hours plan's times can tell; a finish without one is its day's, however late the work started.
      const sameDay = actualFinish !== undefined && actualFinish === actualStart;
      const earlier = finishTime !== undefined && (finishTime < startTime || (finishTime === 0 && !isMilestone));
      if (actualFinish !== undefined && actualStart !== undefined && (sameDay ? hours && earlier : actualFinish < actualStart)) {
        issues.push(makeIssue('W_AF_BEFORE_AS', { id }));
        finishAtStart();
      }
      if (isMilestone && calcStart !== undefined && !futureStart && calcFinish === undefined) {
        // A milestone with an entered Actual Start only, on or before SD: achieved that day (no substitute start reaches
        // here). A future one is more likely a forecast typed in the wrong column: W_FUTURE_ACTUAL only.
        issues.push(makeIssue('W_MS_NO_AF', { id }, { kind: 'setActualFinish', taskId: id, value: calcStart, time: hours ? task.actualStartTime : undefined }));
        finishAt(calcStart, startMoment());
        if (progress !== 100) {
          change('Progress (%)', progress, 100, 'corrected', 'Milestone reached on its Actual Start');
          progress = 100;
        }
      }
      // The start used when progress has none, min(PS, SD): an hours plan's planned hour while that is not after the status.
      const asPlanned = hours && plan.s <= statusSlot;
      const assumed = plan.start < statusDate ? plan.start : statusDate;
      const assumedTime = asPlanned ? slotStartTime(cal, plan.s) : undefined;
      if (progress === 100 && calcFinish === undefined) {
        // With no start either, the fix also sets the start used for calculation, so applying it changes no number.
        const startToo = !isMilestone && calcStart === undefined;
        const time = hours ? statusTime : undefined;
        issues.push(
          makeIssue('W_100_NO_AF', { id }, { kind: 'setActualFinish', taskId: id, value: statusDate, time, ...(startToo ? { actualStart: assumed, actualStartTime: assumedTime } : {}) }),
        );
        finishAt(statusDate, time ?? (hours && isMilestone && plan.startMs ? cal.time.workStart : undefined));
        if (futureStart) finishAtStart(); // the status date is before it
        if (isMilestone && calcStart === undefined) {
          calcStart = statusDate;
          startSlot = first(statusDate);
        }
      }
      if (progress > 0 && calcStart === undefined) {
        // A milestone is reached or not (§8): 1–99% is not, so it gets no start, nor a fix, which would reach it.
        issues.push(makeIssue('W_PROGRESS_NO_AS', { id }, isMilestone ? undefined : { kind: 'setActualStart', taskId: id, value: assumed, time: assumedTime }));
        if (!isMilestone) {
          calcStart = assumed;
          startSlot = asPlanned ? plan.s : first(assumed);
        }
      }
      if (futureStart || futureFinish) issues.push(makeIssue('W_FUTURE_ACTUAL', { id }));
    }

    let shownStart: Moment | undefined;
    let shownFinish: Moment | undefined;
    if (hours && startSlot !== undefined && isMilestone) {
      // One moment (§5.14), also of a future Actual Start: it starts when it finishes; an end milestone's SS links count
      // from the start of that day.
      shownStart = shownFinish = finished ?? { date: calcStart!, time: startMoment()! };
      if (!plan.startMs) startSlot = cal.startOfDay(finishSlot ?? finishSlotOf(cal, shownFinish.date, false, shownFinish.time));
      else if (finishSlot !== undefined) startSlot = cal.snapSlot(finishSlot + 1);
    } else if (hours && startSlot !== undefined) {
      const startOf = (s: Slot): Moment => ({ date: cal.dayOf(s), time: slotStartTime(cal, s) });
      const endOf = (s: Slot): Moment => ({ date: cal.dayOf(s), time: slotEndTime(cal, s) });
      const before = (a: Moment, b: Moment) => clock(a.date, a.time) < clock(b.date, b.time);
      const typed = calcStart === actualStart ? task.actualStartTime : undefined;
      let started = typed === undefined ? startOf(startSlot) : { date: calcStart!, time: typed };
      // Started after the last hour and finished that day, or the other way round: the date without a time gives way.
      if (finished && before(finished, started)) started = finished = typed === undefined ? finished : started;
      if (finishSlot !== undefined && finishSlot < startSlot) startSlot = finishSlot; // all of it outside the working hours: the last one before it
      if (before(started, startOf(startSlot)) || !before(started, endOf(startSlot))) shownStart = started;
      if (finished && before(endOf(finishSlot!), finished)) shownFinish = finished;
    }

    let actualDuration: number | undefined;
    if (calcStart !== undefined) {
      if (isMilestone) actualDuration = 0;
      else if (hours) {
        // Hours plan (§5.14): working hours from the hour it started to the hour it ended, or the status time.
        if (finishSlot !== undefined) actualDuration = Math.max(1, cal.countSlots(startSlot!, finishSlot));
        else if (!futureStart) actualDuration = Math.max(1, cal.countSlots(startSlot!, statusSlot));
      } else if (calcFinish !== undefined) actualDuration = Math.max(1, cal.countWorkdays(calcStart, calcFinish));
      else if (calcStart <= statusDate) actualDuration = Math.max(1, cal.countWorkdays(calcStart, statusDate));
    }

    result.set(id, { progress, actualStart: writtenStart, calcStart, calcFinish, actualDuration, startSlot, finishSlot, shownStart, shownFinish });
  }
  return result;
}
