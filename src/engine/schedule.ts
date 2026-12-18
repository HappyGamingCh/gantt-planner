// Planned schedule / baseline (SPEC §5.4), counted in slots (§5.1): half days in a days plan, hours in an hours
// plan (§5.14).
import { MAX_DAYS } from '../config';
import type { Calendar, Slot } from './calendar';
import { dayEnd, finishIndexAt, formatTime, hourEnd, hourStart, startIndexAt } from './hours';
import { makeIssue } from './issues';
import type { Change, ISODate, Issue, Link, Project, Task } from './types';

export interface Planned {
  start: ISODate;
  duration: number;
  finish: ISODate;
  /** The slot it starts in and the slot it finishes in. A start milestone sits at the start of its slot: f = s. */
  s: Slot;
  f: Slot;
  /** A milestone at the start of its slot (startMilestones), so its f is a start rather than an end. */
  startMs: boolean;
}

/** A task's place for its successors' links: where it starts and finishes, in slots. */
export interface Placed {
  s: Slot;
  f: Slot;
  startMs: boolean;
}

/**
 * Start milestones sit at the start of their day: milestones with no predecessors, or only start-milestone
 * predecessors (e.g. "Shutdown"). Any other milestone sits at the end of its predecessor's finish day.
 */
export function startMilestones(order: readonly Task[], calcLinks: Map<number, Link[]>): Set<number> {
  const result = new Set<number>();
  for (const task of order) {
    if (task.plannedDuration === 0 && (calcLinks.get(task.id) ?? []).every((l) => result.has(l.predId))) result.add(task.id);
  }
  return result;
}

/** FS gap in slots: 0 into a milestone or out of a start milestone, else 1 (the next slot). */
export function fsGap(predIsStartMilestone: boolean, taskIsMilestone: boolean): number {
  return predIsStartMilestone || taskIsMilestone ? 0 : 1;
}

/** Halves a duration of `days` working days takes (a days plan; cal.slotsOf works for both units). */
export const halvesOf = (days: number): number => Math.round(days * 2);

/** Slots a link's lag takes (§5.2, §5.14): the plan's unit, or an hours plan's days of Hours per Day hours. */
export const lagSlots = (link: Link, cal: Calendar): number => (link.unit === 'd' ? Math.round(link.lag * cal.perDay) : cal.slotsOf(link.lag));

/** The slot a task of `duration` (the plan's unit) that starts in slot `s` finishes in (a milestone: s). */
export function finishFrom(s: Slot, duration: number, cal: Calendar): Slot {
  const n = cal.slotsOf(duration);
  return n >= 1 ? cal.addSlots(s, n - 1) : s;
}

/** Whether a finish half puts the date at midday rather than the end of the day (a start milestone: its half's start). */
export const finishesMidday = (f: Slot, startMs: boolean): boolean => (startMs ? (f & 1) === 1 : (f & 1) === 0);

/**
 * Where a link lets its task start (§5.4); into an end milestone (`endMilestone`), the slot the milestone may sit at
 * the end of: an FS link gives the predecessor's finish slot plus the lag, an SS link (or an FS link from a start
 * milestone) the end of that day, as whole days did. Into a milestone an FF link works as FS (a milestone has no
 * length); an FF link into a task places it from its finish instead (ffFinish).
 */
export function linkHalf(link: Link, pred: Placed, endMilestone: boolean, taskIsMilestone: boolean, cal: Calendar): Slot {
  const lag = lagSlots(link, cal);
  if (link.type === 'SS') {
    const h = cal.addSlots(pred.s, lag);
    return endMilestone ? cal.endOfDay(h) : h;
  }
  if (endMilestone) {
    const h = cal.addSlots(pred.f, lag);
    return pred.startMs ? cal.endOfDay(h) : h;
  }
  return cal.addSlots(pred.f, fsGap(pred.startMs, taskIsMilestone) + lag);
}

/**
 * The slot an FF link lets a task finish in at the earliest (§5.4): the predecessor's finish slot plus the lag. A start
 * milestone sits at the start of its slot, so a task FF after it may finish in the slot before.
 */
export function ffFinish(link: Link, pred: Placed, cal: Calendar): Slot {
  return cal.addSlots(pred.f, lagSlots(link, cal) - (pred.startMs ? 1 : 0));
}

/** Whether a link places its task from the finish: FF, except into a milestone, where it works as FS. */
export const placesFinish = (link: Link, taskIsMilestone: boolean): boolean => link.type === 'FF' && !taskIsMilestone;

/** A date for the Changes list: the day, with " afternoon" or " midday" when the half says so. */
export const withHalf = (d: ISODate, half: boolean | undefined, word: 'afternoon' | 'midday'): string => (half ? `${d} ${word}` : d);

/** A date and its time for the Changes list (hours plan): `2026-11-02 13:00`; the date alone without a time. */
export const withTime = (d: ISODate, minutes: number | undefined): string => (minutes === undefined ? d : `${d} ${formatTime(minutes)}`);

const isHours = (cal: Calendar) => cal.time.unit === 'Hours';

/** The slot a stored start is in (§4.7): a days plan's morning, or afternoon at 12:00; an hours plan's hour. */
export function startSlotOf(cal: Calendar, d: ISODate, pm: boolean | undefined, time: number | undefined): Slot {
  return isHours(cal) ? cal.slotOf(d, startIndexAt(time ?? cal.time.workStart, cal.time)) : cal.slotOf(d, pm ? 1 : 0);
}

/** The slot a stored finish ends in: a days plan's end of the day, or midday at 12:00; an hours plan's hour. */
export function finishSlotOf(cal: Calendar, d: ISODate, midday: boolean | undefined, time: number | undefined): Slot {
  return isHours(cal) ? cal.slotOf(d, finishIndexAt(time ?? dayEnd(cal.time), cal.time)) : cal.slotOf(d, midday ? 0 : 1);
}

/** The slot a start milestone sits at the start of, from its stored finish (12:00 = the afternoon; an hours plan's hour). */
export function sittingSlotOf(cal: Calendar, d: ISODate, midday: boolean | undefined, time: number | undefined): Slot {
  return isHours(cal) ? cal.slotOf(d, startIndexAt(time ?? cal.time.workStart, cal.time)) : cal.slotOf(d, midday ? 1 : 0);
}

/** Hours plan: when a slot starts and when it ends, minutes after midnight. */
export const slotStartTime = (cal: Calendar, s: Slot): number => hourStart(cal.indexOf(s), cal.time);
export const slotEndTime = (cal: Calendar, s: Slot): number => hourEnd(cal.indexOf(s), cal.time);

/** A start as the Changes list says it: the day with " afternoon" (days plan) or its time (hours plan). */
export function startText(cal: Calendar, s: Slot): string {
  return isHours(cal) ? withTime(cal.dayOf(s), slotStartTime(cal, s)) : withHalf(cal.dayOf(s), cal.indexOf(s) === 1, 'afternoon');
}

/** A finish as the Changes list says it: " midday" (days plan) or its time (hours plan); a start milestone sits at a start. */
export function finishText(cal: Calendar, f: Slot, startMs: boolean): string {
  if (!isHours(cal)) return withHalf(cal.dayOf(f), finishesMidday(f, startMs), 'midday');
  return withTime(cal.dayOf(f), startMs ? slotStartTime(cal, f) : slotEndTime(cal, f));
}

/**
 * A task's start and finish places for its result (§5.1, §5.14): a days plan's half-day flags, set only when true (an
 * afternoon start, a midday finish; a start milestone's finish is a start); an hours plan's times, where a milestone is
 * one moment: an end milestone starts when it finishes (its slot s, the start of its day, is what SS links count from).
 */
export function placeFields(
  cal: Calendar,
  s: Slot,
  f: Slot,
  startMs: boolean,
  kind: 'planned' | 'forecast',
  milestone = false,
): Partial<Record<`${'planned' | 'forecast'}${'StartPM' | 'FinishMidday'}`, true> & Record<`${'planned' | 'forecast'}${'StartTime' | 'FinishTime'}`, number>> {
  if (!isHours(cal)) {
    return { ...(cal.indexOf(s) === 1 ? { [`${kind}StartPM`]: true } : {}), ...(finishesMidday(f, startMs) ? { [`${kind}FinishMidday`]: true } : {}) };
  }
  const finish = startMs ? slotStartTime(cal, f) : slotEndTime(cal, f);
  const instant = milestone && cal.dayOf(s) === cal.dayOf(f);
  return { [`${kind}StartTime`]: instant ? finish : slotStartTime(cal, s), [`${kind}FinishTime`]: finish };
}

/** The largest Planned Duration or |lag| in the plan's unit (§4.7): 3650 working days, or as many days' hours. */
export const maxAmount = (cal: Calendar): number => (isHours(cal) ? MAX_DAYS * cal.perDay : MAX_DAYS);

/**
 * Plan mode derives every planned value from the inputs. Track mode keeps stored planned values
 * (frozen) and derives only blank ones — except tasks added this session, which behave as in Plan mode.
 */
export function schedulePlanned(
  order: readonly Task[],
  calcLinks: Map<number, Link[]>,
  startMs: ReadonlySet<number>,
  project: Project,
  cal: Calendar,
  issues: Issue[],
  changes: Change[],
): Map<number, Planned> {
  const planned = new Map<number, Planned>();
  const hours = isHours(cal);
  const unitWord = hours ? 'hour' : 'day';

  for (const task of order) {
    const frozen = project.mode === 'Track' && !task.isNewThisSession;
    const change = (field: string, from: unknown, to: unknown, kind: Change['kind'], reason: string) =>
      changes.push({ taskId: task.id, field, from, to, kind, reason });
    const milestone = task.plannedDuration === 0; // blank duration counts as non-milestone
    const atStart = milestone && startMs.has(task.id);
    const storedStart = task.plannedStart === undefined ? undefined : startSlotOf(cal, task.plannedStart, task.plannedStartPM, task.plannedStartTime);
    const storedStartText =
      task.plannedStart === undefined ? undefined : hours ? withTime(task.plannedStart, task.plannedStartTime) : withHalf(task.plannedStart, task.plannedStartPM, 'afternoon');

    // 1. Planned Start (an end milestone's finish comes with it). FF links place the task from its finish, so they wait
    // for its duration (step 2): until then the start is the one its FS and SS links give, or a root task's.
    let s: Slot;
    let endAt: Slot | undefined;
    const links = calcLinks.get(task.id) ?? [];
    const finishLinks = links.filter((link) => placesFinish(link, milestone));
    const startLinks = finishLinks.length === 0 ? links : links.filter((link) => !placesFinish(link, milestone));
    const frozenStart = frozen && storedStart !== undefined;
    const settleStart = () => {
      if (frozenStart) return;
      if (links.length > 0) {
        // An hours plan's end milestone starts the moment it finishes (§5.14): its Planned Start is that moment.
        const moment = hours && endAt !== undefined ? { day: cal.dayOf(endAt), time: slotEndTime(cal, endAt) } : undefined;
        const shown = moment ? withTime(moment.day, moment.time) : startText(cal, s);
        const same = moment ? task.plannedStart === moment.day && (task.plannedStartTime ?? cal.time.workStart) === moment.time : storedStart === s;
        if (storedStart === undefined) {
          change('Planned Start', undefined, shown, 'filled', 'Set by predecessors');
        } else if (!same) {
          change('Planned Start', storedStartText, shown, 'corrected', 'Driven by predecessors — use lag to delay');
          issues.push(makeIssue('W_START_DRIVEN', { id: task.id }));
        }
      } else if (storedStart === undefined) {
        change('Planned Start', undefined, startText(cal, s), 'filled', 'From Project Start');
      } else if (storedStart !== s) {
        change('Planned Start', storedStartText, startText(cal, s), 'corrected', 'Moved to next working day');
        issues.push(makeIssue('W_NONWORKDAY', { id: task.id }));
      }
    };
    if (frozenStart) {
      s = storedStart;
      // An hours plan's end milestone is stored at its moment (PS = PF, above): its slot starts that day, as in Plan mode.
      if (hours && milestone && !atStart && task.plannedFinish !== undefined && task.plannedStart === task.plannedFinish) {
        s = cal.startOfDay(finishSlotOf(cal, task.plannedFinish, undefined, task.plannedFinishTime));
      }
    } else if (startLinks.length > 0) {
      const endMilestone = milestone && !atStart;
      const at = Math.max(...startLinks.map((link) => linkHalf(link, planned.get(link.predId)!, endMilestone, milestone, cal)));
      if (endMilestone) endAt = at;
      s = endMilestone ? cal.startOfDay(at) : at;
    } else {
      s = cal.snapSlot(storedStart ?? cal.slotOf(project.projectStart));
    }
    if (finishLinks.length === 0) settleStart();

    // 2. Planned Duration (above MAX_DAYS: invalid and treated as blank, so a typo can't stretch the plan for centuries)
    let duration: number;
    const stored = task.plannedDuration;
    const valid = stored !== undefined && stored >= 0 && stored <= maxAmount(cal);
    if (stored !== undefined && !valid) {
      issues.push(makeIssue('W_BAD_NUMBER', { id: task.id, text: String(stored), field: 'Planned Duration' }));
    }
    const storedFinish = task.plannedFinish === undefined ? undefined : finishSlotOf(cal, task.plannedFinish, task.plannedFinishMidday, task.plannedFinishTime);
    if (valid) {
      // The reader and the app give steps of the plan's slot (half days, or whole hours); at least one slot.
      duration = stored === 0 ? 0 : Math.max(cal.amountOf(1), cal.amountOf(cal.slotsOf(stored)));
    } else if (storedFinish !== undefined && storedFinish >= s) {
      const n = cal.countSlots(s, storedFinish);
      duration = n > 0 ? cal.amountOf(n) : 1; // no working slot between them (a frozen start on a holiday): 1 day, or 1 hour
      change('Planned Duration', undefined, duration, 'filled', 'From Planned Finish');
    } else {
      duration = 1;
      change('Planned Duration', undefined, duration, 'filled', `No duration — set to 1 ${unitWord}`);
      issues.push(makeIssue('W_NO_DURATION', { id: task.id, unit: unitWord }));
    }

    // FF links (§5.4): each gives the start that makes the task finish in the link's slot; the latest start wins.
    if (finishLinks.length > 0) {
      if (!frozenStart) {
        const back = cal.slotsOf(duration) - 1; // a task that isn't a milestone takes at least one slot
        const ff = Math.max(...finishLinks.map((link) => cal.addSlots(ffFinish(link, planned.get(link.predId)!, cal), -back)));
        s = startLinks.length > 0 ? Math.max(s, ff) : ff;
      }
      settleStart();
    }

    // 3. Planned Finish
    let f: Slot;
    if (frozen && task.plannedFinish !== undefined) {
      f = atStart ? sittingSlotOf(cal, task.plannedFinish, task.plannedFinishMidday, task.plannedFinishTime) : storedFinish!;
    } else {
      if (duration > 0) f = finishFrom(s, duration, cal);
      else f = atStart ? s : (endAt ?? cal.endOfDay(s));
      const text = finishText(cal, f, atStart);
      const storedFinishText = task.plannedFinish === undefined ? undefined : hours ? withTime(task.plannedFinish, task.plannedFinishTime) : withHalf(task.plannedFinish, task.plannedFinishMidday, 'midday');
      const differs = hours
        ? task.plannedFinish !== cal.dayOf(f) || (task.plannedFinishTime ?? (atStart ? cal.time.workStart : dayEnd(cal.time))) !== (atStart ? slotStartTime(cal, f) : slotEndTime(cal, f))
        : task.plannedFinish !== cal.dayOf(f) || !!task.plannedFinishMidday !== finishesMidday(f, atStart);
      if (task.plannedFinish === undefined) {
        change('Planned Finish', undefined, text, 'filled', 'From start and duration');
      } else if (differs) {
        change('Planned Finish', storedFinishText, text, 'corrected', 'Recalculated from duration');
        issues.push(makeIssue('W_FINISH_RECALC', { id: task.id }));
      }
    }

    planned.set(task.id, { start: cal.dayOf(s), duration, finish: cal.dayOf(f), s, f, startMs: atStart });
  }
  return planned;
}
