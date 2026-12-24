// Critical path (SPEC §5.10): backward pass on the forecast network of tasks that are not completed, in slots (half
// days, or an hours plan's hours, §5.14).
import type { Actuals } from './actuals';
import type { Calendar, Slot } from './calendar';
import type { Forecast } from './forecast';
import { fsGap, lagSlots, placesFinish, type Planned } from './schedule';
import type { Link, Task } from './types';

/**
 * Total float in the plan's unit for every task that is not completed (completed tasks are absent).
 * Late finishes start at the project forecast finish; each link from a task that is not completed
 * pulls its predecessor's late finish earlier (SS: only while the predecessor hasn't started; FF: from the task's late
 * finish), and the minimum wins.
 * A start milestone's late finish is a start, like its finish (§5.4): the last day at its own half, or in an hours plan
 * the moment the project finishes.
 */
export function computeTotalFloat(
  order: readonly Task[],
  calcLinks: Map<number, Link[]>,
  planned: Map<number, Planned>,
  actuals: Map<number, Actuals>,
  forecast: Map<number, Forecast>,
  cal: Calendar,
  cancelled: ReadonlySet<number> = new Set(),
): Map<number, number> {
  const floats = new Map<number, number>();
  const hours = cal.time.unit === 'Hours';
  let projectFinish: Slot | undefined;
  for (const [id, fc] of forecast) {
    if (cancelled.has(id)) continue; // no work: it doesn't set the project finish (§5.13)
    // A start milestone: its day, as its date counted; in an hours plan the hour before it (§5.14).
    const end = !planned.get(id)!.startMs ? fc.f : hours ? fc.f - 1 : cal.endOfDay(fc.f);
    if (projectFinish === undefined || end > projectFinish) projectFinish = end;
  }
  if (projectFinish === undefined) return floats;
  const last = hours ? cal.backSlot(projectFinish) : projectFinish; // weekend work, or the hour before a Monday 08:00 milestone

  // A cancelled task is placed like a task not started (§5.6), whatever its actual dates: never completed or started.
  const completed = (id: number) => !cancelled.has(id) && actuals.get(id)!.calcFinish !== undefined;
  const started = (id: number) => !cancelled.has(id) && actuals.get(id)!.calcStart !== undefined;
  const lateFinish = new Map<number, Slot>();
  // Its own half in a days plan: so its float is whole days, as its day's was.
  const lateFinishOf = (id: number) =>
    lateFinish.get(id) ?? (!planned.get(id)!.startMs ? last : hours ? cal.snapSlot(last + 1) : cal.startOfDay(last) + cal.indexOf(forecast.get(id)!.f));
  // Reverse topological order: every successor is settled before its predecessors.
  for (let i = order.length - 1; i >= 0; i--) {
    const task = order[i];
    if (completed(task.id)) continue;
    // A cancelled task passes on the late finish its successors give; when nothing after it waits for it, it bounds
    // nothing (§5.10). It gets no float.
    const cancel = cancelled.has(task.id);
    if (cancel && !lateFinish.has(task.id)) continue;
    const plan = planned.get(task.id)!;
    const n = cal.slotsOf(plan.duration);
    const lf = lateFinishOf(task.id);
    const ls = n >= 1 ? cal.addSlots(lf, -(n - 1)) : plan.startMs ? lf : cal.startOfDay(lf);
    if (!cancel) floats.set(task.id, cal.amountOf(cal.slotDiff(forecast.get(task.id)!.f, lf)));
    for (const link of calcLinks.get(task.id) ?? []) {
      if (completed(link.predId)) continue;
      // A started predecessor has met its SS links: its start is an actual and its finish moves no SS successor (§5.6).
      if (link.type === 'SS' && started(link.predId)) continue;
      const pred = planned.get(link.predId)!;
      const lag = lagSlots(link, cal);
      let bound: Slot;
      // An end milestone sits at the end of the day of an SS link, or of one from a start milestone (§5.4): the last day
      // that is over by its late finish.
      const over = lf === cal.endOfDay(lf) ? lf : cal.backSlot(cal.startOfDay(lf) - 1);
      if (link.type === 'SS') {
        const predStart = cal.addSlots(hours && n === 0 && !plan.startMs ? over : ls, -lag);
        const m = cal.slotsOf(pred.duration);
        bound = m >= 1 ? cal.addSlots(predStart, m - 1) : pred.startMs ? predStart : cal.endOfDay(predStart);
      } else if (placesFinish(link, n === 0)) {
        // FF: the predecessor finishes by this task's late finish less the lag; a start milestone, which sits at the
        // start of its half, by the half after (§5.10).
        bound = cal.addSlots(lf, -lag + (pred.startMs ? 1 : 0));
      } else if (n === 0 && !plan.startMs) {
        // FS (or FF) into an end milestone (gap 0): it sits at the end of its predecessor's finish half (§5.4).
        bound = cal.addSlots(pred.startMs ? over : lf, -lag);
        if (pred.startMs && !hours) {
          // A days plan's start milestone keeps its own half (§5.10): on that day, or the day before when that is too late.
          const half = cal.startOfDay(bound) + cal.indexOf(forecast.get(link.predId)!.f);
          bound = half <= bound ? half : cal.addSlots(half, -cal.perDay);
        }
      } else {
        bound = cal.addSlots(ls, -(fsGap(pred.startMs) + lag));
      }
      // A cancelled task isn't part of the project finish, so its late finish is its successors' alone, not capped by it.
      const current = lateFinish.get(link.predId);
      if (cancelled.has(link.predId) ? current === undefined || bound < current : bound < lateFinishOf(link.predId)) lateFinish.set(link.predId, bound);
    }
  }
  return floats;
}
