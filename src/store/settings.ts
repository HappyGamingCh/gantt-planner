// Settings (SPEC §7.14): the drafts of the General, Calendar and Resources tabs and their Apply, one undo step (§8).
// The dialog holds the drafts; the functions here are pure, except openSettings and applySettings.
import { RESOURCE_PALETTE } from '../config';
import { addDays, isPlanDate, toDayNumber } from '../engine/dates';
import { hoursProblem, midnightEnd } from '../engine/hours';
import { isAssignee } from '../engine/progress';
import type { Change, Holiday, ISODate, Plan, Project, Resource, Task, TimeSettings } from '../engine/types';
import { cleanName } from '../excel/cells';
import { actualTimesIn } from '../excel/readTasks';
import { HOURS_FIELDS, TIME_TEXT_KEY, givesHours } from '../excel/timeSettings';
import { parseWorkingDays } from '../excel/workingDays';
import { sourceValue } from '../excel/write';
import { DATE_RANGE_MESSAGE, rootsOnProjectStart } from './edit';
import { reportMoved } from './mode';
import { leafTasks } from './outlineOps';
import { assigneeKey } from './selectors';
import { showToast, useStore } from './store';
import { commit } from './undo';
import { convertPlan, unitChanges } from './units';

/** The same unit and working hours (§5.14). */
const sameTime = (a: TimeSettings | undefined, b: TimeSettings | undefined) =>
  a?.unit === b?.unit && a?.hoursPerDay === b?.hoursPerDay && a?.workStart === b?.workStart && a?.breakStart === b?.breakStart && a?.breakEnd === b?.breakEnd;

const { getState: get, setState: set } = useStore;

export type SettingsTab = 'general' | 'calendar' | 'resources';

/** More › Project settings…, Calendar…, Resources… (§7.4): the Settings dialog on that tab. */
export function openSettings(tab: SettingsTab): void {
  set({ dialog: { kind: 'projectSettings', tab } });
}

// === Resources ===

/** A resource as the Resources tab edits it. */
export interface ResourceDraft {
  /** React key, stable while the dialog is open. */
  id: number;
  /** As typed. */
  name: string;
  type?: Resource['type'];
  /** Its own color; undefined = the palette's for its position (§7.2). */
  color?: string;
  /** Its name when the dialog opened; absent when added in the dialog. */
  original?: string;
  /** The Resources row it was read from (Resource.source). */
  source?: unknown;
}

/** Resources, then names used on tasks but not listed yet (those Save appends, in that order, §4.4). */
export function resourceDrafts(plan: Plan): ResourceDraft[] {
  const drafts: ResourceDraft[] = plan.resources.map((r, i) => ({ id: i, name: r.name, type: r.type, color: r.color, original: r.name, source: r.source }));
  const seen = new Set(drafts.map((d) => assigneeKey(d.name)));
  for (const task of leafTasks(plan.tasks)) {
    for (const name of task.assigned) {
      const key = assigneeKey(name);
      if (!isAssignee(key) || seen.has(key)) continue;
      seen.add(key);
      drafts.push({ id: drafts.length, name: name.trim(), original: name.trim() });
    }
  }
  return drafts;
}

/** The color a draft shows: its own, else the palette's for its position. */
export const draftColor = (drafts: readonly ResourceDraft[], i: number): string =>
  drafts[i]?.color ?? RESOURCE_PALETTE[i % RESOURCE_PALETTE.length]!;

/** Tasks that name the resource (any case); a major task's Assigned isn't used (§4.7). */
export function tasksUsing(tasks: readonly Task[], name: string | undefined): number {
  if (name === undefined) return 0;
  const key = assigneeKey(name);
  return leafTasks(tasks).filter((t) => t.assigned.some((a) => assigneeKey(a) === key)).length;
}

/**
 * Removes draft i. The drafts below it that have no color of their own keep the one they show: the palette goes by
 * position (§7.14).
 */
export function withoutDraft(drafts: readonly ResourceDraft[], i: number): ResourceDraft[] {
  return drafts.flatMap((d, j) => (j === i ? [] : j > i && d.color === undefined ? [{ ...d, color: draftColor(drafts, j) }] : [d]));
}

/** A name as the file has it: it stays, even one that couldn't be given here ("Pump Service Co., Ltd."). */
const untouched = (d: ResourceDraft) => d.original !== undefined && cleanName(d.name) === cleanName(d.original);

/** Why a draft's name can't be applied (§7.14), or null. Of two equal names, it is the one given here that can't. */
export function nameProblem(drafts: readonly ResourceDraft[], i: number): string | null {
  if (untouched(drafts[i]!)) return null;
  const name = cleanName(drafts[i]!.name);
  if (name === '') return 'Enter a name';
  if (/[,;]/.test(name)) return 'A name can’t contain , or ; (they separate names in Assigned)';
  const key = name.toLowerCase();
  if (drafts.some((d, j) => (j < i || untouched(d)) && cleanName(d.name).toLowerCase() === key)) return 'Another resource has this name';
  return null;
}

/** The first draft whose name can't be applied, or -1. */
export const firstNameProblem = (drafts: readonly ResourceDraft[]): number => drafts.findIndex((_, i) => nameProblem(drafts, i) !== null);

const sameDrafts = (a: readonly ResourceDraft[], b: readonly ResourceDraft[]) =>
  a.length === b.length &&
  a.every((d, i) => {
    const e = b[i]!;
    return d.id === e.id && cleanName(d.name) === cleanName(e.name) && d.type === e.type && d.color?.toUpperCase() === e.color?.toUpperCase();
  });

/**
 * The plan with the drafts applied: the resources in their order, each renamed one renamed on every task that has
 * it (any case). Unchanged drafts leave the plan as it was.
 */
export function applyResourceDrafts(plan: Plan, initial: readonly ResourceDraft[], drafts: readonly ResourceDraft[]): Plan {
  if (sameDrafts(initial, drafts)) return plan;
  const resources = drafts.map((d): Resource => {
    const r: Resource = { name: cleanName(d.name) };
    if (d.type) r.type = d.type;
    if (d.color) r.color = d.color.toUpperCase();
    if (d.source !== undefined) r.source = d.source;
    return r;
  });
  const renamed = new Map(drafts.filter((d) => d.original !== undefined && cleanName(d.name) !== d.original).map((d) => [assigneeKey(d.original!), cleanName(d.name)]));
  const tasks =
    renamed.size === 0
      ? plan.tasks
      : plan.tasks.map((t) =>
          t.assigned.some((a) => renamed.has(assigneeKey(a))) ? { ...t, assigned: t.assigned.map((a) => renamed.get(assigneeKey(a)) ?? a) } : t,
        );
  return { ...plan, resources, tasks };
}

// === Calendar ===

/** Holidays sorted by date, one per date (the first one listed is kept). */
export function sortedHolidays(holidays: readonly Holiday[]): Holiday[] {
  const byDate = new Map<ISODate, Holiday>();
  for (const h of holidays) if (!byDate.has(h.date)) byDate.set(h.date, h);
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** Longest range Add takes at once, in days (§7.14). */
export const MAX_HOLIDAY_RANGE = 366;

/**
 * Add in the Holidays list (§7.14): every date from `from` to `to` (or `from` alone) not listed yet, with the
 * description. `message` says why nothing was added.
 */
export function addHolidays(list: readonly Holiday[], from: ISODate, to: ISODate, description: string): { list: Holiday[]; message?: string } {
  if (from === '') return { list: [...list], message: 'Choose a date' };
  if (!isPlanDate(from) || (to !== '' && !isPlanDate(to))) return { list: [...list], message: DATE_RANGE_MESSAGE };
  const last = to === '' ? from : to;
  if (last < from) return { list: [...list], message: 'The end date is before the start date' };
  const days = toDayNumber(last) - toDayNumber(from) + 1;
  if (days > MAX_HOLIDAY_RANGE) return { list: [...list], message: `Add at most ${MAX_HOLIDAY_RANGE} days at a time` };
  const listed = new Set(list.map((h) => h.date));
  const added = Array.from({ length: days }, (_, i) => addDays(from, i)).filter((d) => !listed.has(d));
  if (added.length === 0) return { list: [...list], message: days === 1 ? 'Already a holiday' : 'These dates are already holidays' };
  return { list: sortedHolidays([...list, ...added.map((date) => ({ date, description: description.trim() }))]) };
}

const sameHolidays = (a: readonly Holiday[], b: readonly Holiday[]) => a.length === b.length && a.every((h, i) => h.date === b[i]!.date && h.description === b[i]!.description);

/** The working days to store: undefined for every day of the week (§4.2). */
const normalDays = (days: readonly number[]) => (days.length >= 7 ? undefined : [...days].sort((a, b) => a - b));
const sameDays = (a: readonly number[] | undefined, b: readonly number[] | undefined) =>
  (a ?? [0, 1, 2, 3, 4, 5, 6]).join() === (b ?? [0, 1, 2, 3, 4, 5, 6]).join();

// === Apply ===

type HoursTexts = NonNullable<Project['timeText']>;
/** A field of the Project sheet whose text the app may not have been able to read (§4.7). */
export type TextField = 'workingDays' | keyof HoursTexts;

/**
 * The hours fields' unreadable texts that stay in the file (§4.8): of fields not set in the dialog, while the plan still has
 * what is used for such a text. Another start for `early` would be gone at the next open.
 */
function textsThatStay(texts: HoursTexts, time: TimeSettings, set: ReadonlySet<TextField> | undefined): HoursTexts {
  const fields = HOURS_FIELDS.filter((f) => {
    const text = texts[TIME_TEXT_KEY[f]];
    return text !== undefined && !set?.has(TIME_TEXT_KEY[f]) && givesHours(f, text, time).same;
  });
  return Object.fromEntries(fields.map((f) => [TIME_TEXT_KEY[f], texts[TIME_TEXT_KEY[f]]]));
}

export interface SettingsDraft {
  name: string;
  owner: string;
  projectStart: string;
  /** Also move the root tasks on the old Project Start (§8). */
  moveRoots: boolean;
  /** Working weekdays, 0 = Sunday … 6 = Saturday; never empty. */
  workingDays: number[];
  holidays: Holiday[];
  /** The resource drafts when the dialog opened, and now. */
  initialResources: ResourceDraft[];
  resources: ResourceDraft[];
  /** The unit and working hours (§5.14); undefined leaves a plan without them a days plan with none. */
  time?: TimeSettings;
  /** The fields the user has set, if only to the value they showed: text of the file the app couldn't read there is answered (§4.7). */
  set?: ReadonlySet<TextField>;
}

/**
 * Apply (§7.14): every tab's drafts as one undo step, then the dialog closes. Refused, with the dialog left open, for
 * a Project Start outside 1950–2199 (a toast says so) or a resource name that can't be used (the tab says why).
 */
export function applySettings(draft: SettingsDraft): boolean {
  const { plan, result } = get();
  if (!plan || !result) return false;
  if (draft.projectStart !== '' && !isPlanDate(draft.projectStart)) {
    showToast(DATE_RANGE_MESSAGE);
    return false;
  }
  if (firstNameProblem(draft.resources) >= 0) return false;
  const time = draft.time;
  const timeProblem = time?.unit === 'Hours' ? hoursProblem(time) : null;
  if (timeProblem) {
    showToast(timeProblem);
    return false;
  }
  if (time && unitChanges(plan.project.time, time) && plan.project.mode === 'Track') {
    showToast('Switch to Plan mode to change the unit');
    return false;
  }

  const old = plan.project;
  const projectStart = draft.projectStart || old.projectStart;
  const project = { ...old, name: cleanName(draft.name) || old.name, owner: draft.owner.trim(), projectStart };
  const workingDays = normalDays(draft.workingDays);
  const answered = draft.set?.has('workingDays') && old.workingDaysText !== undefined && parseWorkingDays(old.workingDaysText) === null;
  if (!sameDays(workingDays, old.workingDays) || answered) {
    delete project.workingDaysText; // written as the app's list from now on (§4.8)
    if (workingDays) project.workingDays = workingDays;
    else delete project.workingDays;
  }
  // §5.14: the unit and hours.
  const timeChanged = time !== undefined && !sameTime(time, old.time);
  if (time && old.timeText) {
    const texts = textsThatStay(old.timeText, time, draft.set);
    if (Object.keys(texts).length === 0) delete project.timeText;
    else if (Object.keys(texts).length < Object.keys(old.timeText).length) project.timeText = texts;
  }
  if (timeChanged) {
    project.time = time;
    const statusTime = midnightEnd(project.statusTime, time); // 23:59 is the end of a day that now runs to midnight (§4.8)
    if (statusTime !== undefined) project.statusTime = statusTime;
  }
  const converting = time !== undefined && unitChanges(old.time, time);
  const holidays = sortedHolidays(draft.holidays.map((h) => ({ date: h.date, description: h.description.trim() })));
  const calendarChanged = timeChanged || !sameDays(workingDays, old.workingDays) || !sameHolidays(holidays, sortedHolidays(plan.holidays));
  const moving = draft.moveRoots && old.mode === 'Plan' && projectStart !== old.projectStart;
  const move = new Set(moving ? rootsOnProjectStart(plan, result).map((t) => t.id) : []);

  const before = new Map(result.tasks.map((r) => [r.id, r]));
  // The assignee filter follows a renamed resource, or its tasks would leave the grid.
  const renamed = new Map(draft.resources.flatMap((d) => (d.original === undefined ? [] : [[assigneeKey(d.original), assigneeKey(cleanName(d.name))] as const])));
  const { filters } = get();
  const assignees = [...new Set(filters.assignees.map((a) => renamed.get(a) ?? a))];
  let conversions: Change[] = [];
  commit(
    (p) => {
      const next = applyResourceDrafts(p, draft.initialResources, draft.resources);
      const updated = {
        ...next,
        project: converting ? { ...project, time: old.time } : project,
        // The file's order is kept until the list changes; then it is the sorted list
        holidays: sameHolidays(holidays, sortedHolidays(p.holidays)) ? p.holidays : holidays,
        tasks: move.size > 0 ? next.tasks.map((t) => (move.has(t.id) ? { ...t, plannedStart: projectStart } : t)) : next.tasks,
      };
      if (!converting) return updated;
      // A new unit converts every duration, lag and planned time (§5.14), each listed in Changes.
      const { file } = get();
      const converted = convertPlan(updated, time, (task) => (file ? sourceValue(task, 'plannedDuration', file.layout) : null));
      conversions = converted.changes;
      if (time.unit !== 'Hours') return converted.plan;
      return { ...converted.plan, tasks: converted.plan.tasks.map((t) => ({ ...t, ...actualTimesIn(t, file?.layout, time) })) };
    },
    { dialog: null, ...(assignees.join('\n') === filters.assignees.join('\n') ? {} : { filters: { ...filters, assignees } }) },
  );
  if (conversions.length > 0) set({ changes: [...get().changes, ...conversions] });
  // A new calendar moves planned dates in Plan mode (a new Project Start moves only what the user asked to move).
  if (calendarChanged) reportMoved(before, converting);
  return true;
}
