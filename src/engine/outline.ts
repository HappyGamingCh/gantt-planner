// Major tasks (SPEC §5.12): the outline the Levels describe, and each major task rolled up from its leaf tasks.
import { isAfternoon, type Calendar, type Slot } from './calendar';
import { spanStart } from './progress';
import { outermost } from './schedule';
import { mean, pctInt } from './scurve';
import { taskStatus, taskVariance } from './status';
import type { Change, ISODate, Task, TaskCalc, TaskResult } from './types';

/** Deepest Level (§4.7): Excel's row grouping goes 7 deep, so Level − 1 always fits. */
export const MAX_LEVEL = 8;

/**
 * §4.7: each row's Level, normalized. A plan where no row has a Level is all Level 1 with nothing recorded. Otherwise a
 * blank takes the Level of the row below it (the last rows: of the row above), the first row is Level 1, and a row is
 * at most one Level deeper than the row above; a Change records each value the app fills in or corrects.
 */
export function normalizeLevels(tasks: readonly Task[], changes: Change[]): number[] {
  if (tasks.every((t) => t.level === undefined)) return tasks.map(() => 1);
  const clamped = tasks.map((t) => (t.level === undefined ? undefined : Math.min(MAX_LEVEL, Math.max(1, Math.round(t.level)))));
  const filled: (number | undefined)[] = [...clamped];
  for (let i = filled.length - 2; i >= 0; i--) filled[i] ??= filled[i + 1];
  const levels: number[] = [];
  tasks.forEach((task, i) => {
    const above = levels[i - 1];
    const wanted = filled[i] ?? above ?? 1;
    const level = above === undefined ? 1 : Math.min(wanted, above + 1);
    levels.push(level);
    if (level === task.level) return;
    let reason: string;
    if (task.level === undefined) reason = clamped.slice(i + 1).some((l) => l !== undefined) ? 'Same level as the row below' : 'Same level as the row above';
    else if (clamped[i] !== task.level) reason = `Level is a whole number from 1 to ${MAX_LEVEL}`;
    else if (above === undefined) reason = 'The first row is at Level 1';
    else reason = 'At most one level deeper than the row above';
    changes.push({ taskId: task.id, field: 'Level', from: task.level, to: level, kind: task.level === undefined ? 'filled' : 'corrected', reason });
  });
  return levels;
}

export interface Outline {
  /** Major tasks: rows the row below goes deeper under. */
  summaries: Set<number>;
  /** Major task → its leaf tasks (descendants that aren't major tasks), in row order. */
  leavesOf: Map<number, number[]>;
  /** Task → its major task (the nearest row above with a smaller Level); top-level rows have none. */
  parentOf: Map<number, number | undefined>;
}

/** The outline of rows in this order at these (normalized) Levels. */
export function outlineOf(tasks: readonly Pick<Task, 'id'>[], levels: readonly number[]): Outline {
  const summaries = new Set<number>();
  const leavesOf = new Map<number, number[]>();
  const parentOf = new Map<number, number | undefined>();
  const open: { id: number; level: number }[] = []; // the major tasks the current row is inside, outermost first
  tasks.forEach((task, i) => {
    const level = levels[i]!;
    while (open.length > 0 && open.at(-1)!.level >= level) open.pop();
    parentOf.set(task.id, open.at(-1)?.id);
    if ((levels[i + 1] ?? 0) > level) {
      summaries.add(task.id);
      leavesOf.set(task.id, []);
      open.push({ id: task.id, level });
    } else {
      for (const s of open) leavesOf.get(s.id)!.push(task.id);
    }
  });
  return { summaries, leavesOf, parentOf };
}

/**
 * §5.12: a major task's values from its leaf tasks' results. Cancelled tasks take no part (§5.13); when every one is
 * cancelled the major task is Cancelled, its dates theirs.
 */
export function rollUp(
  task: Task,
  level: number,
  all: readonly { r: TaskResult; calc: TaskCalc }[],
  statusDate: ISODate,
  cal: Calendar,
  statusSlot: Slot = cal.endOfDay(cal.slotOf(statusDate)),
): TaskResult {
  const active = all.filter((l) => l.r.status !== 'Cancelled');
  const cancelled = active.length === 0;
  const leaves = cancelled ? all : active;
  const scopes = new Set(all.map((l) => l.r.scope));
  const scope = scopes.size === 1 ? [...scopes][0] : undefined;
  const first = <T extends string>(values: (T | undefined)[]) => values.filter((v): v is T => v !== undefined).sort()[0];
  const last = <T extends string>(values: (T | undefined)[]) => values.filter((v): v is T => v !== undefined).sort().at(-1);
  const plannedStart = first(leaves.map((l) => l.r.plannedStart))!;
  const plannedFinish = last(leaves.map((l) => l.r.plannedFinish))!;
  const forecastFinish = last(leaves.map((l) => l.r.forecastFinish))!;
  // The same in halves (§5.1): a major task starts in the afternoon or finishes at midday when its tasks do.
  const ps = Math.min(...leaves.map((l) => spanStart(l.calc, cal).ps));
  const pf = Math.max(...leaves.map((l) => l.calc.pf));
  const fs = Math.min(...leaves.map((l) => spanStart(l.calc, cal).fs));
  const ff = Math.max(...leaves.map((l) => l.calc.ff));
  const milestonesOnly = leaves.every((l) => l.calc.isMilestone);
  const work = leaves.filter((l) => !l.calc.isMilestone);
  const done = leaves.every((l) => l.calc.calcFinish !== undefined);
  const actualStart = first(leaves.map((l) => l.calc.calcStart));
  const actualFinish = done ? last(leaves.map((l) => l.calc.calcFinish)) : undefined;
  let actualDuration: number | undefined;
  if (actualStart !== undefined) {
    if (milestonesOnly) actualDuration = 0;
    else if (cal.time.unit === 'Hours') {
      // An hours plan (§5.14): working hours from the first actual start to the last finish, or the status time (none when
      // every start is after it, as its tasks have none).
      const as = Math.min(...leaves.flatMap((l) => (l.calc.as === undefined ? [] : [l.calc.as])));
      const af = done ? Math.max(...leaves.map((l) => l.calc.af!)) : undefined;
      if (af !== undefined) actualDuration = Math.max(1, cal.countSlots(as, af));
      else if (leaves.some((l) => l.r.actualDuration !== undefined)) actualDuration = Math.max(1, cal.countSlots(as, statusSlot));
    } else if (actualFinish !== undefined) actualDuration = Math.max(1, cal.countWorkdays(actualStart, actualFinish));
    else if (actualStart <= statusDate) actualDuration = Math.max(1, cal.countWorkdays(actualStart, statusDate));
  }
  const variance = taskVariance(pf, ff, done, cal);
  // An hours plan's actual dates carry their times (§5.14): those of the first start and the last finish.
  const actualTimes: Pick<TaskResult, 'actualStartTime' | 'actualFinishTime'> = {};
  if (cal.time.unit === 'Hours' && actualStart !== undefined) {
    const time = (l: (typeof leaves)[number]) => l.r.actualStartTime ?? l.r.forecastStartTime!;
    actualTimes.actualStartTime = time(outermost(leaves.filter((l) => l.calc.calcStart !== undefined), (l) => l.calc.calcStart!, time));
  }
  if (cal.time.unit === 'Hours' && actualFinish !== undefined) {
    const time = (l: (typeof leaves)[number]) => l.r.actualFinishTime ?? l.r.forecastFinishTime!;
    actualTimes.actualFinishTime = time(outermost(leaves, (l) => l.calc.calcFinish!, time, true));
  }
  const started = actualStart !== undefined || leaves.some((l) => l.calc.progress > 0);
  const floats = leaves.map((l) => l.r.totalFloat).filter((f): f is number => f !== undefined);
  return {
    id: task.id,
    level,
    summary: { tasks: all.length, actualFinish },
    plannedStart,
    plannedDuration: milestonesOnly && plannedStart === plannedFinish ? 0 : cal.amountOf(cal.countSlots(ps, pf)),
    plannedFinish,
    ...(cal.time.unit === 'Hours'
      ? {
          plannedStartTime: outermost(leaves, (l) => l.r.plannedStart, (l) => l.r.plannedStartTime).r.plannedStartTime,
          plannedFinishTime: outermost(leaves, (l) => l.r.plannedFinish, (l) => l.r.plannedFinishTime, true).r.plannedFinishTime,
          forecastStartTime: outermost(leaves, (l) => l.r.forecastStart, (l) => l.r.forecastStartTime).r.forecastStartTime,
          forecastFinishTime: outermost(leaves, (l) => l.r.forecastFinish, (l) => l.r.forecastFinishTime, true).r.forecastFinishTime,
        }
      : halfFlags(ps, pf, fs, ff)),
    progress: work.length > 0 ? pctInt(mean(work.map((l) => l.calc.progress))) : done ? 100 : 0,
    actualStart,
    ...actualTimes,
    actualDuration,
    forecastStart: first(leaves.map((l) => l.r.forecastStart))!,
    forecastFinish,
    variance: cancelled ? 0 : variance,
    status: cancelled ? 'Cancelled' : taskStatus(done, variance, started),
    ...(scope ? { scope } : {}),
    predecessorsText: task.predecessorsText,
    links: [],
    successorsText: '',
    plannedPctAtSD: work.length > 0 ? mean(work.map((l) => l.r.plannedPctAtSD)) : leaves.every((l) => l.r.plannedPctAtSD === 100) ? 100 : 0,
    totalFloat: floats.length > 0 ? Math.min(...floats) : undefined,
    critical: leaves.some((l) => l.r.critical),
  };
}

/** TaskResult's half-day flags (§5.1), set only when true: a start in the afternoon, a finish at midday. */
export function halfFlags(ps: number, pf: number, fs: number, ff: number): Pick<TaskResult, 'plannedStartPM' | 'plannedFinishMidday' | 'forecastStartPM' | 'forecastFinishMidday'> {
  return {
    ...(isAfternoon(ps) ? { plannedStartPM: true } : {}),
    ...(!isAfternoon(pf) ? { plannedFinishMidday: true } : {}),
    ...(isAfternoon(fs) ? { forecastStartPM: true } : {}),
    ...(!isAfternoon(ff) ? { forecastFinishMidday: true } : {}),
  };
}
