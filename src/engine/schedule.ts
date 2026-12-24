// Planned schedule / baseline (SPEC §5.4), counted in slots (§5.1): half days in a days plan, hours in an hours
// plan (§5.14).
import { MAX_DAYS } from '../config';
import type { Calendar, Slot } from './calendar';
import { addDays } from './dates';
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
  /** A milestone at the start of its slot, so its f is a start rather than an end. */
  startMs: boolean;
}

/** A task's place for its successors' links: where it starts and finishes, in slots. */
export interface Placed {
  s: Slot;
  f: Slot;
  startMs: boolean;
}

/** FS gap in slots: 0 out of a start milestone (and into an end milestone, linkHalf), else 1 (the next slot). */
export const fsGap = (predIsStartMilestone: boolean): number => (predIsStartMilestone ? 0 : 1);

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
 * An hours plan's place on a day off (an actual date, or a baseline whose day became a holiday), as its links count from
 * it: a start is the next working hour, a finish the last one before it (§4.7, §5.14). A days plan keeps §5.1's rule: a
 * finish on a Sunday counts as Monday's end.
 */
const onWorkday = (p: Placed, cal: Calendar): Placed =>
  isHours(cal) ? { ...p, s: cal.snapSlot(p.s), f: p.startMs ? cal.snapSlot(p.f) : cal.backSlot(p.f) } : p;

/**
 * Where a link lets its task start (§5.4); into an end milestone (`endMilestone`), the slot the milestone may sit at
 * the end of: an FS link gives the predecessor's finish slot plus the lag, an SS link (or an FS link from a start
 * milestone) the end of that day, as whole days did. Into a milestone an FF link works as FS (a milestone has no
 * length); an FF link into a task places it from its finish instead (ffFinish).
 */
export function linkHalf(link: Link, from: Placed, endMilestone: boolean, cal: Calendar): Slot {
  const pred = onWorkday(from, cal);
  const lag = lagSlots(link, cal);
  if (link.type === 'SS') {
    const h = cal.addSlots(pred.s, lag);
    return endMilestone ? cal.endOfDay(h) : h;
  }
  if (endMilestone) {
    const h = cal.addSlots(pred.f, lag);
    return pred.startMs ? cal.endOfDay(h) : h;
  }
  return cal.addSlots(pred.f, fsGap(pred.startMs) + lag);
}

/**
 * The slot an FF link lets a task finish in at the earliest (§5.4): the predecessor's finish slot plus the lag. A start
 * milestone sits at the start of its slot, so a task FF after it may finish in the slot before.
 */
export function ffFinish(link: Link, pred: Placed, cal: Calendar): Slot {
  return cal.addSlots(onWorkday(pred, cal).f, lagSlots(link, cal) - (pred.startMs ? 1 : 0));
}

/** Whether a link places its task from the finish: FF, except into a milestone, where it works as FS. */
export const placesFinish = (link: Link, taskIsMilestone: boolean): boolean => link.type === 'FF' && !taskIsMilestone;

/** A date for the Changes list: the day, with " afternoon" or " midday" when the half says so. */
export const withHalf = (d: ISODate, half: boolean | undefined, word: 'afternoon' | 'midday'): string => (half ? `${d} ${word}` : d);

/** A date and its time for the Changes list (hours plan): `2026-11-02 13:00`; the date alone without a time. */
export const withTime = (d: ISODate, minutes: number | undefined): string => (minutes === undefined ? d : `${d} ${formatTime(minutes)}`);

const isHours = (cal: Calendar) => cal.time.unit === 'Hours';

/**
 * The slot a stored start is in (§4.7), or a stored start milestone sits at the start of: a days plan's morning, or
 * afternoon at 12:00; an hours plan's hour (past the last one, the next working day's first).
 */
export function startSlotOf(cal: Calendar, d: ISODate, pm: boolean | undefined, time: number | undefined): Slot {
  if (!isHours(cal)) return cal.slotOf(d, pm ? 1 : 0);
  const k = startIndexAt(time ?? cal.time.workStart, cal.time);
  return k < cal.perDay ? cal.slotOf(d, k) : cal.snapSlot(cal.slotOf(d, k));
}

/**
 * The slot a stored finish ends in: a days plan's end of the day, or midday at 12:00; an hours plan's hour (00:00 is the
 * end of the day before, a day off too, §4.8).
 */
export function finishSlotOf(cal: Calendar, d: ISODate, midday: boolean | undefined, time: number | undefined): Slot {
  if (!isHours(cal)) return cal.slotOf(d, midday ? 0 : 1);
  if (time === 0) return finishSlotOf(cal, addDays(d, -1), midday, 24 * 60);
  const k = finishIndexAt(time ?? dayEnd(cal.time), cal.time);
  return k >= 0 ? cal.slotOf(d, k) : cal.backSlot(cal.slotOf(d, k));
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

/** The row whose date and time come first (`latest`: last) of several: an hours plan's times decide on one day. */
export function outermost<R>(rows: readonly R[], date: (r: R) => ISODate, time: (r: R) => number | undefined, latest = false): R {
  return rows.reduce((best, r) => {
    const diff = date(r) === date(best) ? (time(r) ?? 0) - (time(best) ?? 0) : date(r) < date(best) ? -1 : 1;
    return (latest ? diff > 0 : diff < 0) ? r : best;
  });
}

/**
 * Track mode, hours plan: where a milestone stored at a time sits, whatever links it has since gained or lost (§5.4): 08:00
 * only starts an hour, so it stays a start milestone; 17:00 only ends one. A time that does both, or neither, goes by its
 * links (undefined). `byStart`: Planned Start says the time, and one before the first hour is that day's start (§4.7).
 */
function storedAtStart(cal: Calendar, d: ISODate, time: number | undefined, byStart: boolean): boolean | undefined {
  if (!isHours(cal) || time === undefined) return undefined;
  if (byStart && startIndexAt(time, cal.time) === 0) return true;
  const starts = slotStartTime(cal, startSlotOf(cal, d, undefined, time)) === time;
  const ends = slotEndTime(cal, finishSlotOf(cal, d, undefined, time)) === time;
  return starts === ends ? undefined : starts;
}

/**
 * Whether a stored finish comes before the stored start, by the date and an hours plan's time. Not a milestone's when both
 * times say one working moment, as 12:00 and 13:00 around a break do: Save leaves a start that means what the app has (§4.8).
 */
function finishesFirst(t: Task, cal: Calendar): boolean {
  if (t.plannedStart === undefined || t.plannedFinish === undefined) return false;
  if (t.plannedFinish !== t.plannedStart) return t.plannedFinish < t.plannedStart;
  const [start, finish] = [t.plannedStartTime ?? 0, t.plannedFinishTime ?? 24 * 60];
  return finish < start && !(t.plannedDuration === 0 && startIndexAt(finish, cal.time) === startIndexAt(start, cal.time));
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
    const links = calcLinks.get(task.id) ?? [];
    const storedFinish = task.plannedFinish === undefined ? undefined : finishSlotOf(cal, task.plannedFinish, task.plannedFinishMidday, task.plannedFinishTime);
    // Track mode keeps a stored finish, unless it comes before the start (§5.4): then the start counts.
    const keepsFinish = frozen && storedFinish !== undefined && !finishesFirst(task, cal);
    // An hours plan's stored milestone is at its finish's time, or at its start's where only that has one (as its actual
    // dates, §5.14).
    const byStart = !keepsFinish || (milestone && task.plannedFinishTime === undefined && task.plannedStartTime !== undefined && task.plannedStart === task.plannedFinish);
    const [storedDay, storedTime] = byStart ? [task.plannedStart, task.plannedStartTime] : [task.plannedFinish, task.plannedFinishTime];
    // A start milestone sits at the start of its slot (§5.4): no predecessors, or only start milestones ("Shutdown"). Any
    // other milestone sits at the end of its predecessor's finish.
    const atStart = milestone && ((frozen && storedDay !== undefined ? storedAtStart(cal, storedDay, storedTime, byStart) : undefined) ?? links.every((l) => planned.get(l.predId)!.startMs));
    // Where a start's time puts an end milestone: the slot that ends where the hour it falls in begins (§4.7: 11:30 is 11:00).
    const before = hours && byStart && storedTime !== undefined ? cal.slotOf(storedDay!, startIndexAt(storedTime, cal.time)) - 1 : undefined;
    const keptFinish = !keepsFinish ? undefined : atStart ? startSlotOf(cal, task.plannedFinish!, task.plannedFinishMidday, storedTime) : (before ?? storedFinish);
    const storedStart = task.plannedStart === undefined ? undefined : startSlotOf(cal, task.plannedStart, task.plannedStartPM, task.plannedStartTime);
    const storedStartText =
      task.plannedStart === undefined ? undefined : hours ? withTime(task.plannedStart, task.plannedStartTime) : withHalf(task.plannedStart, task.plannedStartPM, 'afternoon');

    // 1. Planned Start (an end milestone's finish comes with it). FF links place the task from its finish, so they wait
    // for its duration (step 2): until then the start is the one its FS and SS links give, or a root task's.
    let s: Slot;
    let endAt: Slot | undefined;
    const finishLinks = links.filter((link) => placesFinish(link, milestone));
    const startLinks = finishLinks.length === 0 ? links : links.filter((link) => !placesFinish(link, milestone));
    const frozenStart = frozen && storedStart !== undefined;
    const stored = task.plannedDuration;
    const valid = stored !== undefined && stored >= 0 && stored <= maxAmount(cal);
    let counted = false; // Track mode: a blank start counted back from the stored finish
    const settleStart = () => {
      // §4.7: a start past the last hour counts as the next working day's first; the moved date is a Change (§5.3).
      const moved = task.plannedStart !== undefined && task.plannedStart !== cal.dayOf(s);
      // An hours plan's end milestone starts the moment it finishes (§5.14): its Planned Start is that moment. A stored one
      // is compared by its hour, as Save does (§4.8).
      const moment = hours && endAt !== undefined ? { day: cal.dayOf(endAt), time: slotEndTime(cal, endAt) } : undefined;
      const hourOf = (minutes: number) => startIndexAt(minutes, cal.time);
      const shown = moment ? withTime(moment.day, moment.time) : startText(cal, s);
      const same = moment ? task.plannedStart === moment.day && hourOf(task.plannedStartTime ?? cal.time.workStart) === hourOf(moment.time) : storedStart === s && !moved;
      const asFinish = 'Milestone: same as Planned Finish';
      if (storedStart === undefined) {
        // With a stored finish an FF link sets nothing.
        const why = counted ? 'From Planned Finish' : keepsFinish && milestone ? asFinish : (keepsFinish ? startLinks : links).length > 0 ? 'Set by predecessors' : 'From Project Start';
        change('Planned Start', undefined, shown, 'filled', why);
      } else if (frozenStart && milestone && (moment || !moved)) {
        if (!same) change('Planned Start', storedStartText, shown, 'corrected', asFinish);
      } else if (frozenStart ? moved && hours : !same) {
        const driven = !frozenStart && links.length > 0;
        change('Planned Start', storedStartText, shown, 'corrected', driven ? 'Driven by predecessors — use lag to delay' : 'Moved to next working day');
        issues.push(makeIssue(driven ? 'W_START_DRIVEN' : 'W_NONWORKDAY', { id: task.id }));
      }
    };
    if (frozenStart) {
      s = storedStart;
      // An hours plan's milestone is one moment (§5.14), its finish's where its two times of one day differ (§5.4); an end
      // milestone's slot starts that day, as in Plan mode.
      if (hours && milestone && (!keepsFinish || task.plannedStart === task.plannedFinish)) {
        if (atStart) s = keptFinish ?? s;
        else {
          endAt = keptFinish ?? before ?? finishSlotOf(cal, task.plannedStart!, undefined, undefined);
          s = cal.startOfDay(endAt);
        }
      }
    } else if (milestone && keptFinish !== undefined) {
      // Stored without its start: a milestone starts where it finishes (§5.4).
      if (!atStart) endAt = keptFinish;
      s = atStart ? keptFinish : cal.startOfDay(keptFinish);
    } else if (startLinks.length > 0) {
      const endMilestone = milestone && !atStart;
      const at = Math.max(...startLinks.map((link) => linkHalf(link, planned.get(link.predId)!, endMilestone, cal)));
      if (endMilestone) endAt = at;
      s = endMilestone ? cal.startOfDay(at) : at;
    } else {
      s = cal.snapSlot(storedStart ?? cal.slotOf(project.projectStart));
    }
    if (keepsFinish && !milestone && !frozenStart && (valid || s > storedFinish)) {
      // Track mode keeps the finish, so a blank start is counted back from it by the duration; without one it is the start
      // above, or where that comes after the finish the 1 day (hour) of step 2 (§5.4).
      counted = true;
      s = cal.addSlots(cal.backSlot(storedFinish), 1 - Math.max(1, cal.slotsOf(valid ? stored : 1)));
    }
    if (finishLinks.length === 0) settleStart();

    // 2. Planned Duration (above MAX_DAYS: invalid and treated as blank, so a typo can't stretch the plan for centuries)
    let duration: number;
    if (stored !== undefined && !valid) {
      issues.push(makeIssue('W_BAD_NUMBER', { id: task.id, text: String(stored), field: 'Planned Duration' }));
    }
    // A blank duration runs from the start to the stored finish (§5.4). FF links place the task last, so with them it is
    // the task's own stored start; a duration kept as text has no other, as Save wrote the finish from the stand-in.
    const ownStart = finishLinks.length > 0 && (storedStart !== undefined || task.unparsed?.includes('plannedDuration'));
    const from = ownStart ? storedStart : s;
    if (valid) {
      // The reader and the app give steps of the plan's slot (half days, or whole hours); at least one slot.
      duration = stored === 0 ? 0 : Math.max(cal.amountOf(1), cal.amountOf(cal.slotsOf(stored)));
      if (task.durationMadeUp) issues.push(makeIssue('W_NO_DURATION', { id: task.id, set: `${duration} ${unitWord}${duration === 1 ? '' : 's'}` }));
    } else if (storedFinish !== undefined && from !== undefined && storedFinish >= from && !counted) {
      const n = cal.countSlots(from, storedFinish);
      duration = n > 0 ? cal.amountOf(n) : 1; // no working slot between them (a frozen start on a holiday): 1 day, or 1 hour
      change('Planned Duration', undefined, duration, 'filled', 'From Planned Finish');
    } else {
      duration = 1;
      change('Planned Duration', undefined, duration, 'filled', `No duration — set to 1 ${unitWord}`);
      issues.push(makeIssue('W_NO_DURATION', { id: task.id, set: `1 ${unitWord}` }));
    }

    // FF links (§5.4): each gives the start that makes the task finish in the link's slot; the latest start wins.
    if (finishLinks.length > 0) {
      if (keepsFinish && !frozenStart) {
        // Track mode keeps the finish, so the start stays counted back from it, now that the duration is known.
        const back = cal.addSlots(cal.backSlot(storedFinish), 1 - cal.slotsOf(duration));
        counted ||= back !== s;
        s = back;
      } else if (!frozenStart) {
        const back = cal.slotsOf(duration) - 1; // a task that isn't a milestone takes at least one slot
        const ff = Math.max(...finishLinks.map((link) => cal.addSlots(ffFinish(link, planned.get(link.predId)!, cal), -back)));
        s = startLinks.length > 0 ? Math.max(s, ff) : ff;
      }
      settleStart();
    }

    // 3. Planned Finish
    let f: Slot;
    // A finish before the start isn't kept (§5.4): stored so, or in an hours plan left behind by a start outside the working
    // hours (a night shift, a day made shorter), which is the next working hour.
    if (keptFinish !== undefined && !(duration > 0 && keptFinish < s)) {
      f = keptFinish;
      if (hours && (byStart || cal.dayOf(f) !== task.plannedFinish)) {
        const why = byStart ? 'Milestone: same as Planned Start' : atStart ? 'Moved to next working day' : 'Ends with the last working hour before it';
        change('Planned Finish', withTime(task.plannedFinish!, task.plannedFinishTime), finishText(cal, f, atStart), 'corrected', why);
      }
    } else {
      if (duration > 0) f = finishFrom(cal.snapSlot(s), duration, cal); // a baseline kept on a day off: from the next working day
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
