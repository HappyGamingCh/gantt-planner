// Forecast (SPEC §5.6), counted in slots (§5.1): half days, or an hours plan's hours (§5.14).
import { statusSlotOf, type Actuals } from './actuals';
import type { Calendar, Slot } from './calendar';
import { ffFinish, finishFrom, finishSlotOf, halvesOf, linkHalf, placesFinish, type Planned } from './schedule';
import type { ISODate, Link, Task } from './types';

export interface Forecast {
  start: ISODate;
  finish: ISODate;
  /** Slots, as Planned's: a start milestone's f is the start of its slot. */
  s: Slot;
  f: Slot;
}

/**
 * Remaining work of a task in progress, in halves (§5.6): `PD × (100 − Progress) %`, rounded up to a whole day when the
 * duration is whole days (so a plan of whole days forecasts as it always did), to half a day when it has a half.
 */
export function remainingHalves(duration: number, progress: number): number {
  const left = halvesOf(duration) * (100 - progress); // halves × percent left
  return Number.isInteger(duration) ? 2 * Math.max(1, Math.ceil(left / 200)) : Math.max(1, Math.ceil(left / 100));
}

/** Remaining work in slots: a days plan's halves (above), an hours plan's whole hours, at least one (§5.14). */
export function remainingSlots(duration: number, progress: number, cal: Calendar): number {
  if (cal.time.unit !== 'Hours') return remainingHalves(duration, progress);
  return Math.max(1, Math.ceil((cal.slotsOf(duration) * (100 - progress)) / 100));
}

export function computeForecast(
  order: readonly Task[],
  calcLinks: Map<number, Link[]>,
  planned: Map<number, Planned>,
  actuals: Map<number, Actuals>,
  statusDate: ISODate,
  cal: Calendar,
  cancelled: ReadonlySet<number> = new Set(),
  statusSlot: Slot = statusSlotOf(statusDate, undefined, cal),
): Map<number, Forecast> {
  const r = cal.snapSlot(statusSlot + 1); // R: the first working slot remaining work can happen in
  const hours = cal.time.unit === 'Hours';
  const forecast = new Map<number, Forecast>();
  const placed = (id: number) => ({ ...forecast.get(id)!, startMs: planned.get(id)!.startMs });

  for (const task of order) {
    const plan = planned.get(task.id)!;
    const act = actuals.get(task.id)!;
    const milestone = plan.duration === 0;
    // A cancelled task (§5.13) keeps its place among the links, placed like a task not started: no work waits for it,
    // so neither the status date nor its progress and actual dates move it.
    const cancel = cancelled.has(task.id);
    let s: Slot;
    let f: Slot;

    if (!cancel && act.calcStart !== undefined && act.calcFinish !== undefined) {
      // Completed: actual dates are whole days in a days plan (§5.5), an hours plan's carry their hours (§5.14). A start
      // milestone sits at the start of its day (a days plan) or at its moment (an hours plan).
      s = act.startSlot!;
      f = plan.startMs ? (hours ? act.startSlot! : cal.startOfDay(act.finishSlot!)) : act.finishSlot!;
    } else if (!cancel && act.calcStart !== undefined) {
      // In progress: not moved by predecessors. Remaining work runs from R (or from a future actual start), and no
      // earlier than its FF links allow: an FF link isn't met until the task finishes.
      s = act.startSlot!;
      const from = s > statusSlot ? cal.snapSlot(s) : r;
      if (milestone) {
        // Only one with a future Actual Start (§5.5): at the end of its day, or at its moment in an hours plan.
        const moment = plan.startMs ? undefined : act.shownFinish;
        f = moment ? finishSlotOf(cal, moment.date, false, moment.time) : plan.startMs ? from : cal.endOfDay(from);
      } else f = cal.addSlots(from, remainingSlots(plan.duration, act.progress, cal) - 1);
      for (const link of calcLinks.get(task.id) ?? []) {
        if (placesFinish(link, milestone)) f = Math.max(f, ffFinish(link, placed(link.predId), cal));
      }
    } else if (milestone && !plan.startMs) {
      // Not started, an end milestone (§5.4): the end of its planned finish slot, R's day (an hours plan: R's hour, as
      // a milestone sits at the end of an hour, §5.14), and every link's.
      const sameDay = cal.startOfDay(plan.s) === cal.startOfDay(plan.f) && cal.snapSlot(plan.f) === plan.f;
      f = sameDay ? plan.f : cal.endOfDay(cal.snapSlot(plan.s));
      if (!cancel && hours) f = Math.max(f, r);
      for (const link of calcLinks.get(task.id) ?? []) f = Math.max(f, linkHalf(link, placed(link.predId), true, cal));
      // Not before R's day; on that day where its links put it, midday included.
      if (!cancel && !hours && cal.startOfDay(f) < cal.startOfDay(r)) f = cal.endOfDay(r);
      s = cal.startOfDay(f);
    } else {
      // Not started: no earlier than its planned start, R, and every predecessor's forecast (an FF link: the start
      // that makes it finish in the link's slot). A start milestone kept at midday (§5.4) is planned where it finishes.
      const start = cal.snapSlot(plan.startMs && cal.dayOf(plan.s) === cal.dayOf(plan.f) ? plan.f : plan.s);
      s = cancel ? start : Math.max(start, r);
      const back = cal.slotsOf(plan.duration) - 1;
      for (const link of calcLinks.get(task.id) ?? []) {
        const pred = placed(link.predId);
        s = Math.max(s, placesFinish(link, milestone) ? cal.addSlots(ffFinish(link, pred, cal), -back) : linkHalf(link, pred, false, cal));
      }
      f = finishFrom(s, plan.duration, cal);
    }
    forecast.set(task.id, { start: cal.dayOf(s), finish: cal.dayOf(f), s, f });
  }
  return forecast;
}
