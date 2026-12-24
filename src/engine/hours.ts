// Hours plans (SPEC §5.14): a working day's hours on the clock. Hour k starts at Work Starts + k hours, after the
// Break when it comes later; each lasts an hour. Times are minutes after midnight.
import { addDays } from './dates';
import type { ISODate, Project, TimeSettings } from './types';

/** An hours plan's hours per day (§5.14), the unit its predecessor text is read in; undefined for a days plan. */
export const hoursPerDayOf = (time: TimeSettings | undefined): number | undefined => (time?.unit === 'Hours' ? time.hoursPerDay : undefined);

/** When hour `k` of a working day starts. */
export function hourStart(k: number, t: TimeSettings): number {
  const at = t.workStart + 60 * k;
  return t.breakStart !== undefined && t.breakEnd !== undefined && at >= t.breakStart ? at + (t.breakEnd - t.breakStart) : at;
}

/** When hour `k` of a working day ends. */
export const hourEnd = (k: number, t: TimeSettings): number => hourStart(k, t) + 60;

/** When the working day ends: the end of its last hour. */
export const dayEnd = (t: TimeSettings): number => hourEnd(t.hoursPerDay - 1, t);

/**
 * The hour a start at `minutes` falls in: the hours that end by then are behind it. Before the first hour, the first;
 * in the Break, the first after it; after the last, `hoursPerDay` (the next day's first).
 */
export function startIndexAt(minutes: number, t: TimeSettings): number {
  let k = 0;
  while (k < t.hoursPerDay && hourEnd(k, t) <= minutes) k++;
  return k;
}

/**
 * The hour a finish at `minutes` falls in: the last hour that starts before it. A finish on the hour (15:00) is the
 * end of the hour before; in the Break, the hour before it; before the first hour, −1 (the previous day's last).
 */
export function finishIndexAt(minutes: number, t: TimeSettings): number {
  let k = 0;
  while (k < t.hoursPerDay && hourStart(k, t) < minutes) k++;
  return k - 1;
}

/**
 * A finish, a milestone or a status time as Excel holds it (§4.8): the end of a working day that runs to midnight is
 * written 23:59, so its date stays that day; read back it is 24:00 again.
 */
export const midnightEnd = (minutes: number | undefined, t: TimeSettings | undefined): number | undefined =>
  minutes === 23 * 60 + 59 && t !== undefined && dayEnd(t) === 24 * 60 ? 24 * 60 : minutes;

/** A finish, or a status time, at 00:00 as the end of the day before that it is (§4.8, §5.14). */
export const endMoment = (date: ISODate, minutes: number | undefined): { date: ISODate; time?: number } =>
  minutes === 0 ? { date: addDays(date, -1), time: 24 * 60 } : { date, time: minutes };

/**
 * The status date and time everything is calculated from (§5.14): an hours plan's 00:00 is the end of the day before,
 * which is what Save writes (§4.8). The header keeps what was typed.
 */
export const statusMoment = ({ statusDate, statusTime, time }: Pick<Project, 'statusDate' | 'statusTime' | 'time'>): { date: ISODate; time?: number } =>
  time?.unit === 'Hours' ? endMoment(statusDate, statusTime) : { date: statusDate };

/** The share of the working day worked by `minutes` (0–1), for drawing a time inside a day column. */
export function dayFraction(minutes: number, t: TimeSettings): number {
  let worked = 0;
  for (let k = 0; k < t.hoursPerDay; k++) worked += Math.min(60, Math.max(0, minutes - hourStart(k, t)));
  return worked / (60 * t.hoursPerDay);
}

/** `HH:MM` for minutes after midnight (24:00 for the end of a day that runs to midnight). */
export function formatTime(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes - h * 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Minutes after midnight from `H:MM` / `HH:MM` (also `H.MM`), or undefined when it isn't a time of day. */
export function parseTime(text: string): number | undefined {
  const m = /^\s*(\d{1,2})[:.](\d{2})\s*$/.exec(text);
  if (!m) return undefined;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h <= 24 && min < 60 && h * 60 + min <= 24 * 60 ? h * 60 + min : undefined;
}

/**
 * Why these working hours can't be used, or null when they can (§4.7, §7.14): 1–24 hours, a Break that starts on one
 * of the working hours and ends after it starts, and a day that ends by midnight.
 */
export function hoursProblem(t: TimeSettings): string | null {
  if (!Number.isInteger(t.hoursPerDay) || t.hoursPerDay < 1 || t.hoursPerDay > 24) return 'Hours per day is a whole number from 1 to 24';
  if (t.workStart < 0 || t.workStart >= 24 * 60) return 'Work starts at a time of day';
  if (t.breakStart !== undefined || t.breakEnd !== undefined) {
    if (t.breakStart === undefined || t.breakEnd === undefined || t.breakEnd <= t.breakStart) return 'The break ends after it starts';
    const k = (t.breakStart - t.workStart) / 60;
    if (!Number.isInteger(k) || k < 1 || k >= t.hoursPerDay) return 'The break starts on one of the working hours, after the first';
  }
  if (dayEnd(t) > 24 * 60) return 'The working day ends after midnight';
  return null;
}
