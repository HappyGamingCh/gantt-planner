// The Project sheet's hours fields (SPEC §4.2, §4.7, §4.8, §5.14): Duration Unit, Hours per Day, Work Starts, Break.
// A file without Duration Unit is a days plan and gets none of them; once a plan has a unit they are all written.
import { formatTime, hoursProblem, parseTime } from '../engine/hours';
import type { TimeSettings } from '../engine/types';
import { cellText, plainValue, timeOf } from './cells';
import type { CellValue } from './exceljs';

export const HOURS_FIELDS = ['Duration Unit', 'Hours per Day', 'Work Starts', 'Break'] as const;
export type HoursField = (typeof HOURS_FIELDS)[number];

/** Defaults (§4.2): 8 hours from 08:00, or from 00:00 when the day has 24. */
export const defaultWorkStart = (hoursPerDay: number): number => (hoursPerDay === 24 ? 0 : 8 * 60);

const UNIT_WORDS: Readonly<Record<string, TimeSettings['unit']>> = {
  days: 'Days',
  day: 'Days',
  'วัน': 'Days',
  hours: 'Hours',
  hour: 'Hours',
  hrs: 'Hours',
  hr: 'Hours',
  'ชั่วโมง': 'Hours',
  'ชม.': 'Hours',
  'ชม': 'Hours',
};

export interface ReadTime {
  /** The plan's unit and hours; undefined when the sheet has no Duration Unit (a days plan, as every older file). */
  time?: TimeSettings;
  /** Fields whose text couldn't be read, kept to be written back as typed (§4.8), with what was used instead. */
  bad: { field: HoursField; text: string; fallback: string }[];
}

/** Reads the hours fields from their cells (missing fields: undefined). */
export function readTimeSettings(value: (field: HoursField) => CellValue | undefined): ReadTime {
  const bad: ReadTime['bad'] = [];
  const unitText = cellText(value('Duration Unit') ?? null).trim();
  if (unitText === '') return { bad };
  let unit = UNIT_WORDS[unitText.toLowerCase()];
  if (!unit) {
    bad.push({ field: 'Duration Unit', text: unitText, fallback: 'Days' });
    unit = 'Days';
  }

  const hoursCell = value('Hours per Day') ?? null;
  const hoursText = cellText(hoursCell).trim();
  const hoursValue = plainValue(hoursCell);
  const hoursNumber = typeof hoursValue === 'number' ? hoursValue : /^\d+$/.test(hoursText) ? Number(hoursText) : NaN;
  let hoursPerDay = 8;
  if (hoursText !== '') {
    if (Number.isInteger(hoursNumber) && hoursNumber >= 1 && hoursNumber <= 24) hoursPerDay = hoursNumber;
    else bad.push({ field: 'Hours per Day', text: hoursText, fallback: '8' });
  }

  const startCell = value('Work Starts') ?? null;
  const startText = cellText(startCell).trim();
  let workStart = defaultWorkStart(hoursPerDay);
  if (startText !== '') {
    const v = plainValue(startCell);
    const minutes = v instanceof Date || typeof v === 'number' ? (timeOf(v) ?? 0) : parseTime(startText);
    if (minutes !== undefined) workStart = minutes;
    else bad.push({ field: 'Work Starts', text: startText, fallback: formatTime(workStart) });
  }

  const time: TimeSettings = { unit, hoursPerDay, workStart };
  const breakText = cellText(value('Break') ?? null).trim();
  if (breakText !== '') {
    const m = /^(\d{1,2}[:.]\d{2})\s*[-–]\s*(\d{1,2}[:.]\d{2})$/.exec(breakText);
    const from = m ? parseTime(m[1]!) : undefined;
    const to = m ? parseTime(m[2]!) : undefined;
    if (from !== undefined && to !== undefined && hoursProblem({ ...time, breakStart: from, breakEnd: to }) === null) {
      time.breakStart = from;
      time.breakEnd = to;
    } else bad.push({ field: 'Break', text: breakText, fallback: 'no break' });
  }
  if (hoursProblem(time) !== null) {
    // A day that would run past midnight: it starts early enough to end by then.
    bad.push({ field: 'Work Starts', text: startText || formatTime(time.workStart), fallback: formatTime(24 * 60 - 60 * hoursPerDay) });
    time.workStart = 24 * 60 - 60 * hoursPerDay;
  }
  return { time, bad };
}

/** The value written in each hours field (§4.8): the unit, a whole number, a time of day, a range of times. */
export function writtenTimeValues(t: TimeSettings): Record<HoursField, CellValue> {
  return {
    'Duration Unit': t.unit,
    'Hours per Day': t.hoursPerDay,
    'Work Starts': formatTime(t.workStart),
    Break: t.breakStart !== undefined && t.breakEnd !== undefined ? `${formatTime(t.breakStart)}-${formatTime(t.breakEnd)}` : null,
  };
}
