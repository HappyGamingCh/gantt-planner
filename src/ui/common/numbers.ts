// Typed numbers, checked before they are saved (SPEC §7.7, §7.9): the grid's Duration and Progress editors and the
// drawer's Duration field read them the same way. No DOM, so they are unit-tested.
import { MAX_DAYS } from '../../config';
import { DURATION_MESSAGE } from '../../store/rules';

/** A typed number: blank = no change; `error` keeps the editor open; `note` explains a rounding. */
export interface NumberInput {
  value?: number;
  error?: string;
  note?: string;
}

const NUMBER_RE = /^[+-]?(\d+\.?\d*|\.\d+)$/;

/** A comma is a decimal sign before one or two digits, as in a pasted value (§7.15): "1,000" isn't read as 1. */
export const withDecimalPoint = (text: string): string => text.trim().replace(/,(?=\d{1,2}$)/, '.');

function parseNumber(text: string): number | null {
  const t = withDecimalPoint(text);
  return NUMBER_RE.test(t) ? Number(t) : null;
}

/**
 * Planned Duration (§4.3): working days 0–MAX_DAYS in steps of half a day; another decimal is rounded to the nearest
 * half, as when it is read from Excel (§4.7). `hoursPerDay`: an hours plan's (§5.14), whose durations are whole hours.
 */
export function parseDuration(text: string, hoursPerDay?: number): NumberInput {
  if (text.trim() === '') return {};
  const n = parseNumber(text);
  if (hoursPerDay !== undefined) {
    if (n === null) return { error: 'Enter working hours, e.g. 4' };
    if (n < 0) return { error: "Duration can't be negative" };
    const hours = Math.round(n);
    if (hours > MAX_DAYS * hoursPerDay) return { error: `Duration must be 0–${MAX_DAYS * hoursPerDay} hours` };
    return { value: hours, note: hours !== n ? `Rounded to ${hours} hour${hours === 1 ? '' : 's'} — whole hours` : undefined };
  }
  if (n === null) return { error: 'Enter working days, e.g. 5 or 0.5' };
  if (n < 0) return { error: "Duration can't be negative" };
  const days = Math.round(n * 2) / 2;
  if (days > MAX_DAYS) return { error: DURATION_MESSAGE }; // the store refuses it too: same words
  return { value: days, note: days !== n ? `Rounded to ${days} day${days === 1 ? '' : 's'} — steps of half a day` : undefined };
}

/** Progress (§4.3): a whole percent 0–100, with or without its sign; a decimal is rounded. */
export function parseProgress(text: string): NumberInput {
  if (text.trim() === '') return {};
  const n = parseNumber(text.replace(/%\s*$/, ''));
  if (n === null || n < 0 || n > 100) return { error: 'Enter a percent from 0 to 100' };
  return { value: Math.round(n) };
}
