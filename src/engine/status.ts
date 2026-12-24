// Status & variance (SPEC §5.7).
import type { Calendar, Slot } from './calendar';
import type { Status } from './types';

/**
 * Working days from Planned Finish to the actual/forecast finish (halves ÷ 2); positive = late. A completed task
 * compares days: actual dates are whole days, so a 0.5-day task finished on its planned day is on time. An hours plan
 * counts hours, also for a completed task: its actual times are exact (§5.14).
 */
export function taskVariance(plannedFinish: Slot, finishRef: Slot, completed: boolean, cal: Calendar): number {
  // A finish on a day off (weekend work) counts as the last working hour before it. (A start milestone comes as the end
  // of the hour before it, compute.ts.)
  if (cal.time.unit === 'Hours') return cal.slotDiff(cal.backSlot(plannedFinish), cal.backSlot(finishRef));
  return completed ? cal.workdayDiff(cal.dayOf(plannedFinish), cal.dayOf(finishRef)) : cal.slotDiff(plannedFinish, finishRef) / 2;
}

export function taskStatus(completed: boolean, variance: number, started: boolean): Status {
  if (completed) return 'Completed';
  if (variance > 0) return 'Late';
  if (started) return 'In Progress';
  return 'Not Started';
}
