import { formatTime as clock } from '../../engine/hours';
import type { ISODate, TaskResult } from '../../engine/types';

/** A duration's unit letter: `d`, or `h` in an hours plan (§5.14). */
export type UnitLetter = 'd' | 'h';

/** The unit of a task's values (§5.14): an hours plan's results carry their times. */
export const unitOf = (r: Pick<TaskResult, 'plannedStartTime'>): UnitLetter => (r.plannedStartTime !== undefined ? 'h' : 'd');

/** A formatted date with its time in an hours plan: `02 Nov 26 13:00` (§7.7); the date alone without one. */
export const withClock = (text: string, minutes: number | undefined): string => (minutes === undefined ? text : `${text} ${clock(minutes)}`);

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const month = (d: ISODate) => MONTHS[Number(d.slice(5, 7)) - 1];

/** `dd MMM yy`, e.g. 22 Oct 26 — grid and KPI strip (SPEC §7.2). */
export function formatDate(d: ISODate): string {
  return `${d.slice(8, 10)} ${month(d)} ${d.slice(2, 4)}`;
}

/** `d MMM yyyy`, e.g. 22 Oct 2026 — tooltips and report (SPEC §7.2). */
export function formatDateLong(d: ISODate): string {
  return `${Number(d.slice(8, 10))} ${month(d)} ${d.slice(0, 4)}`;
}

/** A formatted date with its half day (§7.8, §7.9): "3 Nov 2026 afternoon" for a start, "4 Nov 2026 midday" for a finish. */
export function withHalf(text: string, half: boolean | undefined, word: 'afternoon' | 'midday'): string {
  return half ? `${text} ${word}` : text;
}

/**
 * A planned or forecast start or finish as shown (§7.8, §7.9): its date with " afternoon" / " midday" (a days plan's
 * half day) or with its time (an hours plan). `fmt`: the date's format.
 */
export function placeText(r: TaskResult, which: 'planned' | 'forecast', end: 'start' | 'finish', fmt: (d: ISODate) => string = formatDate): string {
  const planned = which === 'planned';
  if (end === 'start') {
    const date = fmt(planned ? r.plannedStart : r.forecastStart);
    const time = planned ? r.plannedStartTime : r.forecastStartTime;
    return time !== undefined ? withClock(date, time) : withHalf(date, planned ? r.plannedStartPM : r.forecastStartPM, 'afternoon');
  }
  const date = fmt(planned ? r.plannedFinish : r.forecastFinish);
  const time = planned ? r.plannedFinishTime : r.forecastFinishTime;
  return time !== undefined ? withClock(date, time) : withHalf(date, planned ? r.plannedFinishMidday : r.forecastFinishMidday, 'midday');
}

/** A planned or forecast date with an hours plan's time (§5.14); a days plan's date alone, as tables show it. */
export function dateAt(r: TaskResult, which: 'planned' | 'forecast', end: 'start' | 'finish', fmt: (d: ISODate) => string = formatDate): string {
  if (end === 'start') return withClock(fmt(which === 'planned' ? r.plannedStart : r.forecastStart), which === 'planned' ? r.plannedStartTime : r.forecastStartTime);
  return withClock(fmt(which === 'planned' ? r.plannedFinish : r.forecastFinish), which === 'planned' ? r.plannedFinishTime : r.forecastFinishTime);
}

/** `d MMM`, e.g. 3 Nov — labels and change lists. */
export function formatDayMonth(d: ISODate): string {
  return `${Number(d.slice(8, 10))} ${month(d)}`;
}

/** Signed number with a true minus sign: +3, −1.5, 0. */
export function formatSigned(n: number): string {
  if (n > 0) return `+${n}`;
  if (n < 0) return `−${Math.abs(n)}`;
  return '0';
}

/** Variance in points, one decimal: −5.0 pts, +2.5 pts. */
export function formatPts(n: number): string {
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(1)} pts`;
}

/** Durations: `5d`, or an hours plan's `5h`. */
export function formatDays(n: number, unit: UnitLetter = 'd'): string {
  return `${n}${unit}`;
}

/** Variance: `+3d`, `−1d` (an hours plan's `+3h`), or `—` when on time. */
export function formatVariance(n: number, unit: UnitLetter = 'd'): string {
  return n === 0 ? '—' : `${formatSigned(n)}${unit}`;
}

/**
 * Whole percent, rounded half up, but 100 only when complete and 0 only when nothing is reported: 99.7 → 99,
 * 0.3 → 1. A rounded 100% would say "done" while a task is still open.
 */
export function pctInt(n: number): number {
  const r = Math.round(n);
  if (r >= 100 && n < 100) return 99;
  if (r <= 0 && n > 0) return 1;
  return r;
}

/** Whole percent: `42%` (see pctInt). */
export function formatPct(n: number): string {
  return `${pctInt(n)}%`;
}

/** Local time `HH:mm`, e.g. "Saved 11:58". */
export function formatTime(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** `1 task`, `3 tasks`. */
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
