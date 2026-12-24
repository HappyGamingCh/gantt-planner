// Where new tasks go and what they start with (SPEC §8: Add task, Paste tasks). Pure, so the Paste dialog shows the
// very plan the paste makes.
import { statusSlotOf } from '../engine/actuals';
import type { Calendar, Slot } from '../engine/calendar';
import { planCalendar } from '../engine/compute';
import { MAX_LEVEL } from '../engine/outline';
import { slotStartTime, startSlotOf } from '../engine/schedule';
import type { ComputeResult, ISODate, Plan, Task } from '../engine/types';
import { blockEnd, isSummaryAt, levelsOf, withLevels } from './outlineOps';

export const NEW_TASK = 'New task';

export interface Place {
  /** The row the first new task takes, and its Level. */
  index: number;
  level: number;
  /** The task they go below, or the major task they go inside; neither: the end, with nothing selected. */
  below?: Task;
  inside?: Task;
}

/** §8 Add task: below task `after`, as the first task of an expanded major task, after the tasks of a collapsed one. */
export function addPlace(tasks: readonly Task[], after: number | undefined, collapsed: readonly number[]): Place {
  const at = tasks.findIndex((t) => t.id === after);
  if (at < 0) return { index: tasks.length, level: 1 };
  const levels = levelsOf(tasks);
  const task = tasks[at]!;
  const level = levels[at]!;
  if (!isSummaryAt(levels, at)) return { index: at + 1, level, below: task };
  return collapsed.includes(task.id) ? { index: blockEnd(levels, at), level, below: task } : { index: at + 1, level: level + 1, inside: task };
}

/**
 * §8 Paste tasks: from the lowest of the `selected` rows. A copy goes after the group it was copied from, never into it
 * (`copied`: the tasks the new ones are copies of), and a major task beside an expanded one; otherwise as Add task.
 */
export function pastePlace(tasks: readonly Task[], selected: readonly number[], collapsed: readonly number[], copied: ReadonlySet<number>, major: boolean): Place {
  const levels = levelsOf(tasks);
  const at = tasks.findLastIndex((t) => selected.includes(t.id));
  const group = tasks.findIndex((t, i) => i <= at && copied.has(t.id) && isSummaryAt(levels, i) && blockEnd(levels, i) > at);
  const after = group >= 0 ? group : major && at >= 0 && isSummaryAt(levels, at) ? at : -1;
  if (after >= 0) return { index: blockEnd(levels, after), level: levels[after]!, below: tasks[after]! };
  return addPlace(tasks, tasks[at]?.id, collapsed);
}

/**
 * §8 Paste tasks: the Levels of new rows at a place, from the Levels they were pasted with (undefined: blank, read as in
 * a file, §4.7: the row below's, else the row above's). The first gets the place's; any other goes one Level below the
 * nearest new row above it with a smaller Level, or gets the place's too. So the new rows keep their own major tasks,
 * and no row already in the plan gets a new one.
 */
export function pastedLevels(level: number, pasted: readonly (number | undefined)[]): number[] {
  const own = [...pasted];
  for (let i = own.length - 2; i >= 0; i--) own[i] ??= own[i + 1];
  own.forEach((_, i) => (own[i] ??= own[i - 1] ?? 1));
  const out: number[] = [];
  own.forEach((l, i) => {
    let p = i - 1;
    while (p >= 0 && own[p]! >= l!) p--;
    out.push(p < 0 ? level : Math.min(MAX_LEVEL, out[p]! + 1));
  });
  return out;
}

/** The tasks with `added` at `place`. Every row's Level is written out once there is a major task, else none is. */
export function insertTasks(tasks: readonly Task[], place: Place, added: readonly Task[], levels: readonly number[]): Task[] {
  const now = levelsOf(tasks);
  const all = [...now.slice(0, place.index), ...levels, ...now.slice(place.index)];
  const list = [...tasks.slice(0, place.index), ...added, ...tasks.slice(place.index)];
  return all.some((l) => l > 1) ? withLevels(list, all) : list;
}

/** The first of the IDs a plan can still give: never one that was used in this session (§8). */
export const nextId = (plan: Plan, maxIdEver: number): number => Math.max(maxIdEver, ...plan.tasks.map((t) => t.id)) + 1;

/** R (§5.6): the slot after the status date, or after an hours plan's status time. New work starts no earlier (§8). */
export const firstOpenSlot = ({ project }: Plan, cal: Calendar): Slot => cal.snapSlot(statusSlotOf(project.statusDate, project.statusTime, cal) + 1);

/** A new task's Planned Start, with its half day (§5.1) or time (§5.14). */
export type NewStart = { plannedStart: ISODate } & Pick<Task, 'plannedStartPM' | 'plannedStartTime'>;

/**
 * §8: a new task starts when the task it goes below does, else on Project Start; in Track mode never before the first
 * working day or hour after the status date (R, §5.6), or it would be Late at once.
 */
export function newStart(plan: Plan, result: ComputeResult, near: Task | undefined): NewStart {
  const r = result.tasks.find((x) => x.id === near?.id);
  const at: NewStart = r ? { plannedStart: r.plannedStart, plannedStartPM: r.plannedStartPM, plannedStartTime: r.plannedStartTime } : { plannedStart: plan.project.projectStart };
  if (plan.project.mode !== 'Track') return at;
  const cal = planCalendar(plan);
  const first = firstOpenSlot(plan, cal);
  if (startSlotOf(cal, at.plannedStart, at.plannedStartPM, at.plannedStartTime) >= first) return at;
  return { plannedStart: cal.dayOf(first), plannedStartTime: cal.time.unit === 'Hours' ? slotStartTime(cal, first) : undefined };
}

/** A new task; in Track mode tagged New, so its planned fields stay editable (§6). */
export function newTask(plan: Plan, id: number, start: NewStart): Task {
  const task: Task = { id, name: NEW_TASK, assigned: [], predecessorsText: '', ...start, plannedDuration: 1, progress: 0, remarks: '', extra: {} };
  if (plan.project.mode === 'Track') task.isNewThisSession = true;
  return task;
}
