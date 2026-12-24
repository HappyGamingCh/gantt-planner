// S-curve data (SPEC §5.9) and the per-task curve values shared with progress metrics (§5.8).
// Linear segments are measured in working halves (§5.1), an hours plan's in hours (§5.14), actual progress in a days
// plan in working days (§5.5); a day's value is the one at its end: day d includes the work of day d.
import { statusSlotOf } from './actuals';
import type { Calendar, Slot } from './calendar';
import { fromDayNumber, toDayNumber } from './dates';
import type { ISODate, SCurvePoint, TaskCalc } from './types';

/** At most about this many points: a longer span (only absurd durations or lags make one) is sampled every few days. */
const MAX_POINTS = 2000;

export function mean(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
}

/**
 * Share of the task's planned work done by the end of day d (a 0.5-day task: 100 at the end of its day). `ps`: the slot
 * it starts in; without it, the start of Planned Start. `through`: the last slot done instead of the end of d (an hours
 * plan's status time, §5.14).
 */
export function plannedPct(
  t: Pick<TaskCalc, 'plannedStart' | 'plannedDuration' | 'plannedFinish'> & Partial<Pick<TaskCalc, 'ps' | 'pf'>>,
  d: ISODate,
  cal: Calendar,
  through?: Slot,
): number {
  const ps = t.ps ?? cal.slotOf(t.plannedStart);
  if (through === undefined) {
    if (d < t.plannedStart) return 0;
    if (d >= t.plannedFinish) return 100;
  } else {
    if (through < ps) return 0;
    if (through >= (t.pf ?? cal.endOfDay(cal.slotOf(t.plannedFinish)))) return 100;
  }
  return Math.min(100, (cal.countSlots(ps, through ?? cal.endOfDay(cal.slotOf(d))) / Math.max(1, cal.slotsOf(t.plannedDuration))) * 100);
}

/**
 * Whole percent, rounded half up, but 100 only when complete and 0 only when nothing is reported (§7.2): 99.7 → 99,
 * 0.3 → 1. A rounded 100% would say "done" while a task is still open.
 */
export function pctInt(n: number): number {
  const r = Math.round(n);
  if (r >= 100 && n < 100) return 99;
  if (r <= 0 && n > 0) return 1;
  return r;
}

/**
 * Actual series value at the end of d (d ≤ status date; on it, the progress reported), in working days, or an hours
 * plan's hours. `through`: the last slot done instead (an hours plan's time of day d, before the status date).
 */
export function actualPctAt(
  t: TaskCalc,
  d: ISODate,
  statusDate: ISODate,
  cal: Calendar,
  statusSlot = statusSlotOf(statusDate, undefined, cal),
  through?: Slot,
): number {
  if (t.calcStart === undefined || d < t.calcStart) return 0;
  const endValue = t.calcFinish !== undefined ? 100 : t.progress;
  const end = t.calcFinish ?? statusDate;
  if (through === undefined && d >= end) return endValue;
  if (cal.time.unit === 'Hours' && t.as !== undefined) {
    const at = through ?? cal.endOfDay(cal.slotOf(d));
    if (t.af !== undefined && at >= t.af) return endValue; // 00:00 ends the day before (§4.8), a day off too
    const done = cal.countSlots(t.as, at); // none for a start after that day's last hour
    return endValue * Math.min(1, done / Math.max(1, cal.countSlots(t.as, t.af ?? statusSlot)));
  }
  return (endValue * cal.countWorkdays(t.calcStart, d)) / Math.max(1, cal.countWorkdays(t.calcStart, end));
}

/** Forecast series value at d (d > status date). */
export function forecastPctAt(t: TaskCalc, d: ISODate, statusDate: ISODate, cal: Calendar, statusSlot = statusSlotOf(statusDate, undefined, cal)): number {
  if (t.calcFinish !== undefined || d >= t.forecastFinish) return 100;
  const end = cal.endOfDay(cal.slotOf(d));
  if (t.calcStart !== undefined) {
    // In progress: from Progress at the status date to 100 at Forecast Finish, measured from R.
    const r = cal.snapSlot(statusSlot + 1);
    return t.progress + ((100 - t.progress) * cal.countSlots(r, end)) / Math.max(1, cal.countSlots(r, t.ff));
  }
  if (d < t.forecastStart) return 0;
  return (100 * cal.countSlots(t.fs, end)) / Math.max(1, cal.countSlots(t.fs, t.ff));
}

/**
 * One point per working day from min(Planned Start, Actual Start) to max(Planned Finish, Forecast Finish), plus the first
 * day, the status date and the last day when they are days off. Values are means over non-milestones. An hours plan whose
 * status time leaves working hours on the status date has a second point for that date, at its end. A span longer than
 * MAX_POINTS days is sampled every few days; those three are always kept.
 */
export function buildSCurve(rows: readonly TaskCalc[], statusDate: ISODate, cal: Calendar, statusSlot = statusSlotOf(statusDate, undefined, cal)): SCurvePoint[] {
  // An hours plan's status-date point is as of the status time (§5.14); every other point is the end of its day.
  const through = (d: ISODate) => (cal.time.unit === 'Hours' && d === statusDate ? statusSlot : undefined);
  const forecastAt = (d: ISODate) => mean(work.map((t) => forecastPctAt(t, d, statusDate, cal, statusSlot)));
  if (rows.length === 0) return [];
  const work = rows.filter((t) => !t.isMilestone);
  let start = rows[0].plannedStart;
  let end = rows[0].plannedFinish;
  for (const t of rows) {
    if (t.plannedStart < start) start = t.plannedStart;
    if (t.calcStart !== undefined && t.calcStart < start) start = t.calcStart;
    if (t.plannedFinish > end) end = t.plannedFinish;
    if (t.forecastFinish > end) end = t.forecastFinish;
  }

  const first = toDayNumber(start);
  const last = toDayNumber(end);
  const step = Math.max(1, Math.ceil((last - first + 1) / MAX_POINTS));
  const days: number[] = [];
  for (let n = first; n <= last; n += step) days.push(n);
  if (step > 1) {
    const sd = toDayNumber(statusDate);
    if (sd > first && sd < last && (sd - first) % step !== 0) days.push(sd);
    if ((last - first) % step !== 0) days.push(last);
    days.sort((a, b) => a - b);
  }

  const points: SCurvePoint[] = [];
  for (const n of days) {
    const d = fromDayNumber(n);
    if (!cal.isWorkday(d) && d !== statusDate && n !== first && n !== last) continue;
    const planned = mean(work.map((t) => plannedPct(t, d, cal, through(d))));
    const actual = d <= statusDate ? mean(work.map((t) => actualPctAt(t, d, statusDate, cal, statusSlot))) : null;
    const forecast = d < statusDate ? null : d === statusDate ? actual : forecastAt(d);
    points.push({ date: d, planned, actual, forecast });
    if (d === statusDate && cal.isWorkday(d) && statusSlot < cal.endOfDay(cal.slotOf(d))) {
      points.push({ date: d, planned: mean(work.map((t) => plannedPct(t, d, cal))), actual: null, forecast: forecastAt(d) });
    }
  }
  return points;
}
