// Working-day calendar (SPEC §5.1, §5.14): the project's working weekdays (every day of the week unless set), except
// holidays. Each working day has `perDay` slots: two halves in a days plan, Hours per Day hours in an hours plan.
import { fromDayNumber, isISODate, toDayNumber, weekdayOf } from './dates';
import type { ISODate, TimeSettings } from './types';

/** A slot of a working day (§5.1, §5.14): day number × perDay + its index in the day (a half, or an hour). */
export type Slot = number;
/** A slot of a days plan: a half working day (§5.1), day number × 2, + 1 for the afternoon. */
export type Half = Slot;

// Half-day shorthands (a days plan, perDay = 2): for code and tests that only ever see half days.
/** The morning of `d`, or its afternoon. */
export const halfOf = (d: ISODate, afternoon = false): Half => toDayNumber(d) * 2 + (afternoon ? 1 : 0);
/** The day a half is in. */
export const dayOf = (h: Half): ISODate => fromDayNumber(Math.floor(h / 2));
export const isAfternoon = (h: Half): boolean => (h & 1) === 1;
/** The morning of the half's day. */
export const morningOf = (h: Half): Half => h - (h & 1);
/** The afternoon of the half's day: the end of that day. */
export const endOfDayOf = (h: Half): Half => h | 1;
/** The half a task finishes in when it finishes on `d`: the afternoon, or the morning when it finishes at midday. */
export const finishHalf = (d: ISODate, midday = false): Half => halfOf(d, !midday);

export type { TimeSettings } from './types';

/** A days plan: the default time settings. */
export const DAYS_PLAN: TimeSettings = { unit: 'Days', hoursPerDay: 8, workStart: 8 * 60 };

export interface Calendar {
  isWorkday(d: ISODate): boolean;
  /** `d` if it is a workday, else the next workday after `d`. */
  snapForward(d: ISODate): ISODate;
  /** First workday strictly after `d`. */
  nextWorkday(d: ISODate): ISODate;
  /** Start at snapForward(d) and move `n` workdays forward (n > 0) or backward (n < 0). */
  addWorkdays(d: ISODate, n: number): ISODate;
  /** Workdays in [a, b] inclusive; 0 if b < a. */
  countWorkdays(a: ISODate, b: ISODate): number;
  /** Signed workdays from a to b: b > a → countWorkdays(a+1, b); b < a → −countWorkdays(b+1, a). */
  workdayDiff(a: ISODate, b: ISODate): number;

  /** The plan's unit and working hours. */
  readonly time: TimeSettings;
  /** Slots in a working day: 2 (half days) in a days plan, Hours per Day in an hours plan. */
  readonly perDay: number;
  /** Slots a duration or a lag in the plan's unit takes: days × 2 (rounded to halves), or whole hours. */
  slotsOf(amount: number): number;
  /** Slots back in the plan's unit: halves ÷ 2, or hours. */
  amountOf(slots: number): number;
  /** The slot with this index in day `d` (0 = its first). */
  slotOf(d: ISODate, index?: number): Slot;
  /** The day a slot is in. */
  dayOf(s: Slot): ISODate;
  /** A slot's index in its day. */
  indexOf(s: Slot): number;
  /** The first slot of the slot's day. */
  startOfDay(s: Slot): Slot;
  /** The last slot of the slot's day: the end of that day. */
  endOfDay(s: Slot): Slot;
  /** `s` if its day is a workday, else the first slot of the next workday. */
  snapSlot(s: Slot): Slot;
  /** `s` if its day is a workday, else the last slot of the last workday before it: the work done by then. */
  backSlot(s: Slot): Slot;
  /**
   * Move `n` working slots forward (n > 0) or backward (n < 0) from `s`; a slot on a non-working day first moves to the
   * same slot of the next workday, as a date did (a finish on a Sunday counts as Monday's end).
   */
  addSlots(s: Slot, n: number): Slot;
  /** Working slots in [a, b] inclusive; 0 if b < a. */
  countSlots(a: Slot, b: Slot): number;
  /**
   * Signed working slots from a to b: perDay × workdayDiff of their days, plus b's index less a's. Two slots of the same
   * index (two finishes, two starts) are exactly perDay × workdayDiff apart.
   */
  slotDiff(a: Slot, b: Slot): number;

  // The same functions under their names in a days plan (§5.1).
  snapHalf(h: Half): Half;
  addHalves(h: Half, n: number): Half;
  countHalves(a: Half, b: Half): number;
  halfDiff(a: Half, b: Half): number;
}

/** Every day of the week, 0 = Sunday … 6 = Saturday. */
export const ALL_WEEKDAYS: readonly number[] = [0, 1, 2, 3, 4, 5, 6];

/**
 * `workingDays`: the weekdays worked (0 = Sunday … 6 = Saturday); undefined, or a list with no weekday in it, means
 * every day of the week (§4.2, §5.1). `time`: a days plan unless it says Hours (§5.14).
 */
export function createCalendar(holidays: readonly ISODate[], workingDays?: readonly number[], time: TimeSettings = DAYS_PLAN): Calendar {
  const worked = ALL_WEEKDAYS.map((w) => workingDays === undefined || workingDays.includes(w));
  if (!worked.includes(true)) worked.fill(true);
  /** Worked weekdays among the k days (k ≤ 7) that start on weekday `from`. */
  const workedIn = (from: number, k: number) => {
    let n = 0;
    for (let i = 0; i < k; i++) if (worked[(from + i) % 7]) n++;
    return n;
  };
  const perWeek = workedIn(0, 7);

  // Holidays on a worked weekday, sorted, for range counting: a holiday on a day off takes no working day away.
  const holidayDays = [...new Set(holidays.filter(isISODate).map(toDayNumber))].sort((a, b) => a - b);
  const holidaySet = new Set(holidayDays);
  const counted = holidayDays.filter((n) => worked[weekdayOf(n)]);

  const isWorkdayNum = (n: number) => worked[weekdayOf(n)]! && !holidaySet.has(n);
  const snapNum = (n: number) => {
    while (!isWorkdayNum(n)) n++;
    return n;
  };
  /** Index of the first counted holiday ≥ n. */
  const lowerBound = (n: number) => {
    let lo = 0;
    let hi = counted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (counted[mid]! < n) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const countNum = (a: number, b: number) => {
    if (b < a) return 0;
    const days = b - a + 1;
    return Math.floor(days / 7) * perWeek + workedIn(weekdayOf(a), days % 7) - (lowerBound(b + 1) - lowerBound(a));
  };

  /** From workday `n` (snapped first), `k` workdays forward (k > 0) or backward (k < 0). */
  const addNum = (n: number, k: number) => {
    let cur = snapNum(n);
    const step = k < 0 ? -1 : 1;
    for (let left = Math.abs(k); left > 0; ) {
      cur += step;
      if (isWorkdayNum(cur)) left--;
    }
    return cur;
  };

  const hours = time.unit === 'Hours';
  const K = hours ? time.hoursPerDay : 2;
  const dayNum = (s: Slot) => Math.floor(s / K);
  const indexOf = (s: Slot) => s - dayNum(s) * K;
  const snapSlot = (s: Slot) => (isWorkdayNum(dayNum(s)) ? s : snapNum(dayNum(s)) * K);
  const backSlot = (s: Slot) => {
    let day = dayNum(s);
    if (isWorkdayNum(day)) return s;
    while (!isWorkdayNum(day)) day--;
    return day * K + K - 1;
  };
  const addSlots = (s: Slot, n: number) => {
    const total = indexOf(s) + n; // slots from the start of s's day, which addNum snaps to a workday first
    const days = Math.floor(total / K);
    return addNum(dayNum(s), days) * K + (total - days * K);
  };
  const countSlots = (a: Slot, b: Slot) => {
    if (b < a) return 0;
    const da = dayNum(a);
    const db = dayNum(b);
    // Whole days in [da, db], less the slots of da before a and those of db after b (on working days).
    return K * countNum(da, db) - (isWorkdayNum(da) ? indexOf(a) : 0) - (isWorkdayNum(db) ? K - 1 - indexOf(b) : 0);
  };
  const slotDiff = (a: Slot, b: Slot) => {
    const da = dayNum(a);
    const db = dayNum(b);
    const days = db > da ? countNum(da + 1, db) : db < da ? -countNum(db + 1, da) : 0;
    return K * days + indexOf(b) - indexOf(a);
  };

  return {
    isWorkday: (d) => isWorkdayNum(toDayNumber(d)),
    snapForward: (d) => fromDayNumber(snapNum(toDayNumber(d))),
    nextWorkday: (d) => fromDayNumber(snapNum(toDayNumber(d) + 1)),
    addWorkdays: (d, n) => fromDayNumber(addNum(toDayNumber(d), n)),
    countWorkdays: (a, b) => countNum(toDayNumber(a), toDayNumber(b)),
    workdayDiff(a, b) {
      const an = toDayNumber(a);
      const bn = toDayNumber(b);
      if (bn > an) return countNum(an + 1, bn);
      if (bn < an) return -countNum(bn + 1, an);
      return 0;
    },
    time,
    perDay: K,
    slotsOf: (amount) => Math.round(hours ? amount : amount * 2),
    amountOf: (slots) => (hours ? slots : slots / 2),
    slotOf: (d, index = 0) => toDayNumber(d) * K + index,
    dayOf: (s) => fromDayNumber(dayNum(s)),
    indexOf,
    startOfDay: (s) => dayNum(s) * K,
    endOfDay: (s) => dayNum(s) * K + K - 1,
    snapSlot,
    backSlot,
    addSlots,
    countSlots,
    slotDiff,
    snapHalf: snapSlot,
    addHalves: addSlots,
    countHalves: countSlots,
    halfDiff: slotDiff,
  };
}
