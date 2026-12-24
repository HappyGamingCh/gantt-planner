// Time scale of the Gantt (SPEC §7.8): visible range, pixels per day, timeline header labels. Pure functions.
import { PX_PER_DAY, PX_PER_HOUR, type Zoom } from '../../config';
import type { Calendar } from '../../engine/calendar';
import { dayOfWeek, fromDayNumber, toDayNumber, weekdayOf } from '../../engine/dates';
import { dayEnd, dayFraction, hourStart } from '../../engine/hours';
import type { Holiday, ISODate, TimeSettings } from '../../engine/types';
import { MONTHS } from '../common/format';

/** Earliest date − 3 working days → latest date + 5 working days; the status date counts as one of the dates. */
export function ganttRange(dates: readonly ISODate[], statusDate: ISODate, cal: Calendar): { start: ISODate; end: ISODate } {
  let earliest = statusDate;
  let latest = statusDate;
  for (const d of dates) {
    if (d < earliest) earliest = d;
    if (d > latest) latest = d;
  }
  return { start: cal.addWorkdays(earliest, -3), end: cal.addWorkdays(latest, 5) };
}

/** Days in [start, end]. */
export function dayCount(start: ISODate, end: ISODate): number {
  return toDayNumber(end) - toDayNumber(start) + 1;
}

/** Pixels per day; Fit = the largest scale that shows every day in `viewWidth`, between Month and Day. */
export function pxPerDay(zoom: Exclude<Zoom, 'hour'>, days: number, viewWidth: number): number {
  if (zoom !== 'fit') return PX_PER_DAY[zoom];
  return Math.min(PX_PER_DAY.day, Math.max(PX_PER_DAY.month, viewWidth / Math.max(days, 1)));
}

/** Bottom tier of the timeline: day numbers, ISO weeks, or week ticks, by how much room a day gets. */
export function detailFor(px: number): 'day' | 'week' | 'month' {
  return px >= 20 ? 'day' : px >= 10 ? 'week' : 'month';
}

/** An hours plan's working hours, or undefined for a days plan (whose dates have no time). */
export const hoursOf = (time: TimeSettings | undefined): TimeSettings | undefined => (time?.unit === 'Hours' ? time : undefined);

/** The status date line (§7.8): at the end of its day, or at an hours plan's status time (the end of its working day without one). */
export function statusX(scale: Pick<GanttScale, 'x' | 'px' | 'time'>, statusDate: ISODate, statusTime?: number): number {
  return scale.time ? timeX(scale, statusDate, statusTime ?? dayEnd(scale.time)) : scale.x(statusDate) + scale.px;
}

/** The zoom in use: the Hour zoom is an hours plan's; a days plan shows Day in its place (§7.8). */
export const zoomFor = (zoom: Zoom, time: TimeSettings | undefined): Zoom => (zoom === 'hour' && !hoursOf(time) ? 'day' : zoom);

/** Where a date's time falls (§7.8): its share of the working day into the day's column; a days plan's, its left edge. */
export function timeX(scale: Pick<GanttScale, 'x' | 'px' | 'time'>, d: ISODate, minutes: number): number {
  return scale.x(d) + (scale.time ? scale.px * dayFraction(minutes, scale.time) : 0);
}

/** ISO 8601 week number (weeks start on Monday). */
export function isoWeek(d: ISODate): number {
  const n = toDayNumber(d);
  const thursday = n - ((dayOfWeek(d) + 6) % 7) + 3;
  const jan1 = toDayNumber(`${fromDayNumber(thursday).slice(0, 4)}-01-01`);
  return Math.floor((thursday - jan1) / 7) + 1;
}

export interface Segment {
  label: string;
  /** Offset from the range start, in days. */
  day: number;
  days: number;
}

/** Top tier at the Hour zoom: one segment per day, e.g. "Mon 2 Nov 2026". */
export function daySegments(start: ISODate, days: number): Segment[] {
  const first = toDayNumber(start);
  return Array.from({ length: days }, (_, i) => {
    const d = fromDayNumber(first + i);
    return { label: `${WEEKDAYS[dayOfWeek(d)]} ${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`, day: i, days: 1 };
  });
}

/** A day's name as it fits its px: "Mon 2 Nov 2026", "Mon 2 Nov", "2 Nov" or "2". */
export function dayText(label: string, px: number): string {
  const [weekday, day, month] = label.split(' ') as [string, string, string];
  return px >= 110 ? label : px >= 80 ? `${weekday} ${day} ${month}` : px >= 48 ? `${day} ${month}` : day;
}

/** Bottom tier at the Hour zoom: each working hour of each day, labelled with the hour it starts ("08"). */
export function hourSegments(days: number, time: TimeSettings): Segment[] {
  const h = time.hoursPerDay;
  const labels = Array.from({ length: h }, (_, k) => {
    const at = hourStart(k, time);
    const hour = String(Math.floor(at / 60) % 24).padStart(2, '0');
    // "07:30" is wider than its hour: every other one, and not the day's last, which would run into the next day's first.
    return at % 60 === 0 ? hour : k % 2 === 0 && k + 1 < h ? `${hour}:${String(at % 60).padStart(2, '0')}` : '';
  });
  return Array.from({ length: days * h }, (_, i) => ({ label: labels[i % h]!, day: Math.floor(i / h) + (i % h) / h, days: 1 / h }));
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Whether a whole month is too narrow for January's "2027" (a plan of years fitted to a page). */
const yearsOnly = (px: number) => 31 * px <= 28;

/**
 * A month's name as it fits a scale: "Nov 2026"; where a whole month is too narrow for that (a long plan fitted to a
 * page), "Nov", and January its year.
 */
export function monthText(label: string, px: number): string {
  if (30 * px > 62) return label;
  const [name, year] = label.split(' ') as [string, string];
  return name === 'Jan' ? year : name;
}

/** Whether weeks are wide enough apart for a line at each Monday. */
export const weeksApart = (px: number): boolean => 7 * px >= 8;

/** Top tier: one segment per month, e.g. "Nov 2026"; at a scale too small for a month's name, one per year: "2026". */
export function monthSegments(start: ISODate, days: number, px = Infinity): Segment[] {
  const first = toDayNumber(start);
  const years = yearsOnly(px);
  const segments: Segment[] = [];
  for (let i = 0; i < days; i++) {
    const d = fromDayNumber(first + i);
    const last = segments.at(-1);
    if (last && !d.endsWith(years ? '-01-01' : '-01')) last.days++;
    else segments.push({ label: years ? d.slice(0, 4) : `${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`, day: i, days: 1 });
  }
  return segments;
}

/** Bottom tier: each day ("10"), each week from its Monday ("W46 · 10 Nov"), or a tick per Monday ("10"). */
export function bottomSegments(start: ISODate, days: number, detail: 'day' | 'week' | 'month'): Segment[] {
  const first = toDayNumber(start);
  const segments: Segment[] = [];
  for (let i = 0; i < days; i++) {
    const d = fromDayNumber(first + i);
    const monday = dayOfWeek(d) === 1;
    if (detail === 'day') segments.push({ label: String(Number(d.slice(8, 10))), day: i, days: 1 });
    else if (monday || i === 0) {
      const label = detail === 'week' ? `W${isoWeek(d)} · ${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}` : String(Number(d.slice(8, 10)));
      segments.push({ label: monday ? label : '', day: i, days: 1 });
    } else {
      segments.at(-1)!.days++;
    }
  }
  return segments;
}

/**
 * Vertical grid lines, as day offsets: every Monday; with day detail, every other day boundary as well; at the Hour
 * zoom, every day boundary and (`hours`, lighter) the hours inside each day.
 */
export function gridColumns(scale: GanttScale): { weeks: number[]; days: number[]; hours: number[] } {
  const first = toDayNumber(scale.start);
  const weeks: number[] = [];
  const days: number[] = [];
  const hours: number[] = [];
  const h = scale.detail === 'hour' && scale.time ? scale.time.hoursPerDay : 0;
  const narrow = !weeksApart(scale.px); // Mondays this close would be a grey field: the months' first days instead
  for (let i = 0; i < scale.days; i++) {
    if (narrow ? fromDayNumber(first + i).endsWith('-01') : dayOfWeek(fromDayNumber(first + i)) === 1) weeks.push(i);
    else if ((scale.detail === 'day' || scale.detail === 'hour') && i > 0) days.push(i);
    for (let k = 1; k < h; k++) hours.push(i + k / h);
  }
  return { weeks, days, hours };
}

/** Holiday columns are drawn whenever a day is at least Month-wide (SPEC §7.8), whatever the zoom. */
export const showsHolidays = (scale: GanttScale): boolean => scale.px >= PX_PER_DAY.month;

/** Weekend columns are drawn whenever a day is at least Week-wide (SPEC §7.8): Day, Week, a wide Fit, the appendix. */
export const showsWeekends = (scale: GanttScale): boolean => scale.px >= PX_PER_DAY.week;

/**
 * Days of the range (from 0) that fall on a Saturday or a Sunday the project works (`workingDays`, every day when
 * undefined): marked so the week reads (§7.8). A weekend day it doesn't work is a non-working day (daysOff).
 */
export function weekendDays(scale: Pick<GanttScale, 'start' | 'days'>, workingDays?: readonly number[]): number[] {
  const first = toDayNumber(scale.start);
  const out: number[] = [];
  for (let i = 0; i < scale.days; i++) {
    const dow = weekdayOf(first + i);
    if ((dow === 0 || dow === 6) && worked(dow, workingDays)) out.push(i);
  }
  return out;
}

/** Whether the project works this weekday (0 = Sunday); every day when no working days are set (§4.2). */
const worked = (weekday: number, workingDays: readonly number[] | undefined) =>
  workingDays === undefined || workingDays.length === 0 || workingDays.includes(weekday);

/** The tooltip of a weekday the project doesn't work (§7.8). */
export const DAY_OFF = 'Non-working day';

/**
 * The non-working days (§2, §7.8) of the `days` days from `start`, in date order: its holidays, and every day whose
 * weekday the project doesn't work, described as "Non-working day" (a holiday keeps its own description).
 */
export function daysOff(start: ISODate, days: number, holidays: readonly Holiday[], workingDays?: readonly number[]): Holiday[] {
  const first = toDayNumber(start);
  const last = first + days - 1;
  const byDay = new Map<number, Holiday>();
  for (const h of holidays) {
    const n = toDayNumber(h.date);
    if (n >= first && n <= last && !byDay.has(n)) byDay.set(n, h);
  }
  for (let n = first; n <= last; n++) {
    if (!worked(weekdayOf(n), workingDays) && !byDay.has(n)) byDay.set(n, { date: fromDayNumber(n), description: DAY_OFF });
  }
  return [...byDay].sort(([a], [b]) => a - b).map(([, h]) => h);
}

/** Width of a timeline chip ("Today", "Status · 13 Nov"), from its text. */
export const chipWidth = (text: string): number => text.length * 6.2 + 12;

/** A timeline chip: its line's x, and where the chip itself is drawn (centre, width). */
export interface ChipBox {
  x: number;
  cx: number;
  w: number;
  text: string;
}

/**
 * Status and Today chips in the top tier (SPEC §7.8): centred on their line, kept inside the chart and clear of the
 * last `rightInset` px (the main view's Gantt corner sits there). When the Today chip would overlap the Status chip
 * it moves beside it, on its own side; with no room there, it is left out.
 */
export function layoutChips(width: number, status?: { x: number; text: string }, today?: { x: number; text: string }, rightInset = 0): { status?: ChipBox; today?: ChipBox } {
  const place = (line: { x: number; text: string }, cx = line.x): ChipBox => {
    const w = chipWidth(line.text);
    return { ...line, cx: Math.max(Math.min(cx, width - rightInset - w / 2 - 2), w / 2 + 2), w };
  };
  const s = status && place(status);
  let t = today && place(today);
  if (s && t) {
    const gap = (s.w + t.w) / 2 + 4;
    if (Math.abs(t.cx - s.cx) < gap) t = place(t, s.cx + (t.x > s.x ? gap : -gap));
    if (Math.abs(t.cx - s.cx) < gap - 0.5) t = undefined;
  }
  return { status: s, today: t };
}

/**
 * Top-tier month label: where its text starts, as an offset from the month's start (6 px), moved to the right of a
 * chip it would run into; null when the month (or the year) is too narrow or the moved label no longer fits in it. One
 * that runs past the chart's right `edge` counts only up to it.
 */
export function monthLabelOffset(m: Segment, px: number, chips: readonly ChipBox[], edge = Infinity): number | null {
  const left = m.day * px;
  const right = Math.min((m.day + m.days) * px, edge);
  const textWidth = m.label.length * 7;
  if (m.label === '' || right - left <= Math.min(56, textWidth)) return null;
  let start = left + 6;
  for (const c of [...chips].sort((a, b) => a.cx - b.cx)) {
    if (start < c.cx + c.w / 2 && start + textWidth > c.cx - c.w / 2) start = c.cx + c.w / 2 + 6;
  }
  if (start > left + 6 && start + textWidth > right - 4) return null;
  return start - left;
}

export interface GanttScale {
  start: ISODate;
  days: number;
  /** Pixels per day. */
  px: number;
  width: number;
  /** Hour: the Hour zoom of an hours plan (§7.8). */
  detail: 'hour' | 'day' | 'week' | 'month';
  /** Left edge of a day. */
  x(d: ISODate): number;
  /** An hours plan's working hours: marks start and end at their times inside the day's column (timeX). */
  time?: TimeSettings;
}

/** `time`: the plan's (hoursOf); the Hour zoom needs one, and is the Day zoom without. */
export function makeScale(start: ISODate, end: ISODate, zoom: Zoom, viewWidth: number, time?: TimeSettings): GanttScale {
  const days = dayCount(start, end);
  const byHour = zoom === 'hour' && time !== undefined;
  const px = byHour ? PX_PER_HOUR * time.hoursPerDay : pxPerDay(zoom === 'hour' ? 'day' : zoom, days, viewWidth);
  const first = toDayNumber(start);
  return { start, days, px, width: days * px, detail: byHour ? 'hour' : detailFor(px), x: (d) => (toDayNumber(d) - first) * px, ...(time ? { time } : {}) };
}

/**
 * The same scale drawn over at least `width` px: the calendar goes on after the range to the pane's right edge.
 * `x()` and the range start don't change, so the bars stay where they are.
 */
export function fillScale(scale: GanttScale, width: number): GanttScale {
  const days = Math.max(scale.days, Math.ceil(width / scale.px));
  return days === scale.days ? scale : { ...scale, days, width: days * scale.px };
}

/** Days ganttRange always adds after the latest date (5 working days ≥ 5 calendar days). */
const TAIL_DAYS = 5;

/** Room on paper right of the last Track bar for its label: a milestone's "19 Oct · +12d", an hours plan's "28 Nov 12:00 · +116h". */
export const trackLabelRoom = (hours: boolean): number => (hours ? 140 : 100);

/**
 * A scale that fits [start, end] into `width` px (the report's Gantt appendix). With `labelRoom`, the scale shrinks
 * when needed so that at least `labelRoom` px remain right of the latest date for its bar label.
 */
export function fittedScale(start: ISODate, end: ISODate, width: number, labelRoom = 0, time?: TimeSettings): GanttScale {
  const days = dayCount(start, end);
  const px = Math.min(width / days, (width - labelRoom) / Math.max(days - TAIL_DAYS, 1));
  const first = toDayNumber(start);
  return { start, days, px, width: days * px, detail: detailFor(px), x: (d) => (toDayNumber(d) - first) * px, ...(time ? { time } : {}) };
}
