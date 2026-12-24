// Field rules of a task edit (SPEC §6, §8): what a typed value becomes, what it fills in, and why it is refused.
// Pure (no store), so the grid, the drawer and the store say the same words.
import { MAX_DAYS } from '../config';
import { computePlan, planCalendar } from '../engine/compute';
import { endMoment, midnightEnd, parseTime, statusMoment } from '../engine/hours';
import { finishSlotOf, maxAmount, startSlotOf } from '../engine/schedule';
import { isPlanDate } from '../engine/dates';
import type { ISODate, Plan, Project, Task, TaskResult } from '../engine/types';
import { cleanName } from '../excel/cells';
import { formatDayMonth, withClock } from '../ui/common/format';

/** Dates typed in the app must be ones the file can hold (§4.7). */
export const DATE_RANGE_MESSAGE = 'Enter a date between 1950 and 2199';
/** Excel holds no more in a cell: it would want to repair the file, and cut the text (§8). */
export const MAX_TEXT = 32767;
export const TEXT_MESSAGE = `Excel holds at most ${MAX_TEXT.toLocaleString('en-US')} characters in a cell`;
export const DURATION_MESSAGE = `Duration must be 0–${MAX_DAYS} days`;
/** An hours plan's (§5.14): 0 to 3650 days' worth of hours. */
const durationMessage = (hoursPerDay: number | undefined) => (hoursPerDay === undefined ? DURATION_MESSAGE : `Duration must be 0–${MAX_DAYS * hoursPerDay} hours`);
const MILESTONE_CLEARED = 'Milestone not reached — actual dates cleared';

export type EditField =
  | 'name'
  | 'assigned'
  | 'predecessorsText'
  | 'plannedStart'
  | 'plannedDuration'
  | 'plannedFinish'
  | 'progress'
  | 'actualStart'
  | 'actualFinish'
  | 'remarks';

/**
 * A planned date with its half (§5.1): a bar dragged at Day zoom can start a task in the afternoon, and a pasted finish
 * at 12:00 is midday, the end of the morning (§7.15). An hours plan's comes with its time (§5.14).
 */
export interface HalfDay {
  date: ISODate;
  afternoon: boolean;
  time?: number;
}

export type EditValue = string | number | string[] | HalfDay | undefined;

export const isHalfDay = (v: EditValue): v is HalfDay => typeof v === 'object' && v !== null && !Array.isArray(v);

const BASELINE: readonly EditField[] = ['predecessorsText', 'plannedStart', 'plannedDuration', 'plannedFinish'];
const ACTUALS: readonly EditField[] = ['progress', 'actualStart', 'actualFinish'];
const DATE_FIELDS: readonly EditField[] = ['plannedStart', 'plannedFinish', 'actualStart', 'actualFinish'];

/** Why a cancelled task's progress and actual dates can't be edited (§8). */
export const CANCELLED_LOCKED = 'Cancelled — set Scope back to Original to update its progress.';

/** A major task's calculated values (§5.12): only its name and remarks are the user's. */
export const SUMMARY_CALCULATED = 'Calculated from its tasks.';

/** Why a field can't be edited in this mode (§6, §8), or null when it can. */
export function readOnlyReason(field: EditField, task: Task, r: TaskResult | undefined, mode: Project['mode']): string | null {
  if (r?.summary && field !== 'name' && field !== 'remarks') return SUMMARY_CALCULATED;
  if (mode === 'Track' && BASELINE.includes(field) && !task.isNewThisSession) return 'Switch to Plan mode to change the baseline.';
  if (mode === 'Plan' && ACTUALS.includes(field)) return 'Switch to Track mode to update progress.';
  if (r?.status === 'Cancelled' && ACTUALS.includes(field)) return CANCELLED_LOCKED; // a record of what was done (§5.13)
  if (field === 'plannedStart' && r && r.links.length > 0) return 'Set by predecessors — add lag to delay.';
  if (field === 'plannedFinish' && r && finishSetByLink(r)) return FINISH_SET_BY_LINK;
  return null;
}

/** A task's FF link sets its finish (§5.4; into a milestone FF works as FS, so a milestone's finish isn't locked). */
export const finishSetByLink = (r: TaskResult): boolean => r.plannedDuration !== 0 && r.links.some((l) => l.type === 'FF');
const FINISH_SET_BY_LINK = 'Set by predecessors — change Duration, or add lag to delay.';

/**
 * One edit of a field as the user makes it, typed or pasted: the locks, the rules of §8, and the text Excel had in the
 * cell (setByUser). Without a task nothing changes; the message then says why, or says what the edit did besides.
 */
export function applyEdit(task: Task, r: TaskResult | undefined, field: EditField, value: EditValue, plan: Plan): { task?: Task; message?: string } {
  const reason = readOnlyReason(field, task, r, plan.project.mode);
  if (reason) return { message: reason };
  const { patch, message } = editRules(task, r, field, value, plan);
  return patch ? { task: { ...task, ...patch, ...setByUser(task, patch) }, message } : { message };
}

/**
 * A planned field the user sets (cell, drawer, bar drag) stops keeping the text Excel had there (§4.8), and a duration
 * is no longer the app's own (§5.11); a Planned Finish edit sets the duration. The values settle() derives after every
 * edit don't count.
 */
export function setByUser(task: Task, patch: Partial<Task>): Partial<Task> {
  const set: Partial<Task> = task.durationMadeUp && 'plannedDuration' in patch ? { durationMadeUp: undefined } : {};
  if (!task.unparsed?.some((f) => f in patch)) return set;
  const unparsed = task.unparsed.filter((f) => !(f in patch));
  return { ...set, unparsed: unparsed.length > 0 ? unparsed : undefined };
}

/**
 * Whether the planned value a cell shows is only the app's own, the file's cell being blank or text it couldn't read: the
 * same value typed or pasted is then the user's all the same (§4.8, §5.11). A finish stands for the duration, which is
 * still blank in a plan just opened: the first edit stores what the app made up (§5.4).
 */
export function isMadeUp(task: Task, field: EditField): boolean {
  const stored = field === 'plannedFinish' ? 'plannedDuration' : field;
  if (stored === 'plannedDuration' && (task.durationMadeUp || task.plannedDuration === undefined)) return true;
  return task.unparsed?.some((f) => f === stored) === true;
}

/** A linked milestone sits at its predecessor's finish; as a task it starts where its links put it (§5.4). */
const asTask = (task: Task, plan: Plan): TaskResult | undefined =>
  computePlan({ ...plan, tasks: plan.tasks.map((t) => (t.id === task.id ? { ...t, plannedDuration: 1 } : t)) }).tasks.find((x) => x.id === task.id);

/** The patch one edit makes (§8), with the toast that explains it; no patch with a message = refused. */
export function editRules(task: Task, r: TaskResult | undefined, field: EditField, value: EditValue, plan: Plan): { patch?: Partial<Task>; message?: string } {
  const { date: sd, time: statusTime } = statusMoment(plan.project);
  const hours = plan.project.time?.unit === 'Hours' ? plan.project.time : undefined;
  // A date typed as `2026-11-02`, or with its time in an hours plan (`2026-11-02T13:00`, §5.14).
  const date = typeof value === 'string' && value !== '' ? value.slice(0, 10) : isHalfDay(value) ? value.date : undefined;
  const typed = !hours ? undefined : typeof value === 'string' && value.length > 10 ? parseTime(value.slice(11)) : isHalfDay(value) ? value.time : undefined;
  // A finish or a milestone at 23:59 in a day that runs to midnight is that day's end, as it is in the file (§4.8).
  const starts = (field === 'plannedStart' || field === 'actualStart') && r?.plannedDuration !== 0;
  const time = starts ? typed : midnightEnd(typed, hours);
  if (date !== undefined && DATE_FIELDS.includes(field) && !isPlanDate(date)) return { message: DATE_RANGE_MESSAGE };
  if (String(Array.isArray(value) ? value.join(', ') : value).length > MAX_TEXT) return { message: TEXT_MESSAGE };
  switch (field) {
    case 'name': {
      const name = cleanName(String(value ?? ''));
      return name !== '' && name !== task.name ? { patch: { name } } : {};
    }
    case 'remarks': {
      const remarks = String(value ?? '').trim();
      return remarks !== task.remarks ? { patch: { remarks } } : {};
    }
    case 'assigned': {
      const seen = new Set<string>();
      const assigned = (Array.isArray(value) ? value : []).map(cleanName).filter((n) => n !== '' && !seen.has(n.toLowerCase()) && seen.add(n.toLowerCase()));
      return assigned.join('\n') !== task.assigned.join('\n') ? { patch: { assigned } } : {};
    }
    case 'predecessorsText': {
      const text = String(value ?? '').trim();
      return text !== task.predecessorsText ? { patch: { predecessorsText: text } } : {};
    }
    case 'plannedStart':
      // Blank: the task follows Project Start. A typed date starts in the morning (an hours plan: at its first hour, or
      // the time typed); a drag may say the afternoon or the hour (§5.4, §5.14).
      return { patch: { plannedStart: date, plannedStartPM: !hours && isHalfDay(value) && value.afternoon ? true : undefined, plannedStartTime: date === undefined ? undefined : time } };
    case 'plannedDuration': {
      // Working days in steps of half a day, or an hours plan's whole hours.
      const amount = hours ? Math.round(Number(value)) : Math.round(Number(value) * 2) / 2;
      if (!Number.isFinite(amount) || amount < 0) return {};
      return amount <= (hours ? MAX_DAYS * hours.hoursPerDay : MAX_DAYS) ? { patch: { plannedDuration: amount } } : { message: durationMessage(hours?.hoursPerDay) };
    }
    case 'plannedFinish': {
      if (!date || !r) return {};
      const cal = planCalendar(plan);
      // §8: a finish before the start is refused (only Duration 0 makes a milestone); otherwise it sets the duration:
      // to the end of that day, in halves (a task that starts in the afternoon and finishes that day takes 0.5), to its
      // midday when the value says so, or to the hour typed in an hours plan.
      const from = (r.plannedDuration === 0 && r.links.length > 0 && asTask(task, plan)) || r;
      if (finishSetByLink(from)) return { message: FINISH_SET_BY_LINK };
      const start = startSlotOf(cal, from.plannedStart, from.plannedStartPM, from.plannedStartTime);
      const finish = finishSlotOf(cal, date, isHalfDay(value) && !value.afternoon, time);
      if (date < from.plannedStart || finish < start) return { message: `Finish can't be before the start (${withClock(formatDayMonth(from.plannedStart), from.plannedStartTime)}) — set Duration to 0 for a milestone` };
      const amount = cal.amountOf(cal.countSlots(start, finish));
      return amount <= maxAmount(cal) ? { patch: { plannedDuration: amount } } : { message: durationMessage(hours?.hoursPerDay) };
    }
    case 'progress':
      // The value the task has is no edit (§7.7), so no date is filled in. One the app corrected (150 in the file) is.
      if (task.progress === Number(value) && r?.progress === task.progress) return {};
      return progressRules(task, Number(value), sd, r?.plannedDuration === 0, statusTime, hours && r);
    case 'actualStart': {
      // A milestone's blank Actual Start is its Actual Finish (§5.5): cleared, the same date would be back at once.
      const follows = r?.plannedDuration === 0 && task.actualFinish !== undefined && r.actualStart === task.actualFinish && r.actualStartTime === r.actualFinishTime;
      if (date === undefined && follows) return { message: "A milestone's Actual Start follows its Actual Finish" };
      return { patch: { actualStart: date, actualStartTime: date === undefined ? undefined : time } };
    }
    case 'actualFinish': {
      if (date) {
        const patch: Partial<Task> = { actualFinish: date, actualFinishTime: time, progress: 100 }; // §8: Actual Finish entered → 100%
        // §8: a blank Actual Start = Actual Finish (the W_AF_NO_AS quick fix and the §5.5 calculation value, so no
        // number changes): a milestone's to the minute, a task's that day, which 00:00 ends the day before. A one-day task
        // whose finish moves earlier, or before its start on that day, takes its start along.
        const milestone = r?.plannedDuration === 0;
        const start = milestone ? date : endMoment(date, time).date;
        const before = (from: ISODate) => start < from || (start === from && time !== undefined && time < (task.actualStartTime ?? 0));
        const fillStart = !task.actualStart || (task.actualStart === task.actualFinish && before(task.actualStart));
        if (fillStart) {
          patch.actualStart = start;
          patch.actualStartTime = milestone ? time : undefined;
        }
        return { patch, message: fillStart ? `Actual start set to ${formatDayMonth(start)} — change if needed` : undefined };
      }
      if (!task.actualFinish) return {};
      // §8: a milestone's Actual Start alone would mark it reached again (§5.5), so it goes too.
      if (r?.plannedDuration === 0) return { patch: { actualFinish: undefined, actualFinishTime: undefined, actualStart: undefined, actualStartTime: undefined, progress: 0 }, message: MILESTONE_CLEARED };
      return r?.progress === 100
        ? { patch: { actualFinish: undefined, actualFinishTime: undefined, progress: 99 }, message: 'Progress set to 99% — the task has no actual finish' }
        : { patch: { actualFinish: undefined, actualFinishTime: undefined } };
    }
  }
}

/**
 * §8 Track auto-fills: progress > 0 sets Actual Start, 100% sets Actual Finish (both = status date when blank; the
 * start no later than an Actual Finish the task has).
 * A milestone is reached or not: any progress above 0 is 100%, reached on its Actual Start when it has one; 0 clears
 * both actual dates (its Actual Start alone would mark it reached, §5.5).
 */
function progressRules(task: Task, value: number, sd: ISODate, milestone: boolean, statusTime?: number, r?: TaskResult): { patch?: Partial<Task>; message?: string } {
  if (!Number.isFinite(value)) return {};
  const rounded = Math.min(100, Math.max(0, Math.round(value)));
  const progress = milestone && rounded > 0 ? 100 : rounded;
  const patch: Partial<Task> = { progress };
  if (milestone && progress === 0 && (task.actualStart || task.actualFinish)) {
    return { patch: { progress, actualStart: undefined, actualStartTime: undefined, actualFinish: undefined, actualFinishTime: undefined }, message: MILESTONE_CLEARED };
  }
  // An unfinished task can't keep its Actual Finish (the engine would show 100% again).
  const reopened = progress < 100 && !!task.actualFinish;
  if (reopened) Object.assign(patch, { actualFinish: undefined, actualFinishTime: undefined });
  const filled: string[] = [];
  if (progress > 0 && !task.actualStart) {
    // On the status date, or on the Actual Finish it has when that is earlier: it was under way by then.
    const { actualFinish: finish, actualFinishTime: finishTime } = task;
    const ended = finish !== undefined && isPlanDate(finish) ? endMoment(finish, finishTime) : undefined;
    const by = ended !== undefined && ended.date <= sd ? ended : { date: sd, time: statusTime };
    if (milestone) {
      // Reached at that moment, as its finish says it.
      [patch.actualStart, patch.actualStartTime] = by === ended ? [finish, finishTime] : [by.date, by.time];
    } else {
      // An hours plan's (§5.14): the planned hour of a task planned for the status date, when that comes before the
      // finish or the status time (§5.5: min(PS, SD)).
      const planned = by.date === sd && r?.plannedStart === sd ? r.plannedStartTime : undefined;
      patch.actualStart = by.date;
      patch.actualStartTime = planned !== undefined && planned < (by.time ?? 24 * 60) ? planned : undefined;
    }
    filled.push('start');
  }
  if (progress === 100 && !task.actualFinish) {
    // An hours plan's at the status time (§5.14): finished by then, not after it.
    const reached = milestone && task.actualStart !== undefined;
    patch.actualFinish = reached ? task.actualStart : sd;
    patch.actualFinishTime = reached ? task.actualStartTime : statusTime;
    filled.push('finish');
  }
  const date = patch.actualStart ?? patch.actualFinish ?? sd;
  const said = [
    ...(reopened ? ['Actual finish cleared — the task is not complete'] : []),
    ...(filled.length > 0 ? [`Actual ${filled.join(' and ')} set to ${formatDayMonth(date)} — change if needed`] : []),
  ];
  return { patch, message: said.length > 0 ? said.join('. ') : undefined };
}
