// A task's planned place as the engine derived it (SPEC §5.4): dates and duration, with their half days (a days plan,
// §5.1) or times (an hours plan, §5.14). The store keeps them after every edit and when Track mode freezes the plan.
import { withHalf, withTime } from '../engine/schedule';
import type { Task, TaskResult } from '../engine/types';

/** Whether the task already holds its result's planned values. */
export function samePlanned(task: Task, r: TaskResult): boolean {
  return (
    task.plannedStart === r.plannedStart &&
    task.plannedDuration === r.plannedDuration &&
    task.plannedFinish === r.plannedFinish &&
    !!task.plannedStartPM === !!r.plannedStartPM &&
    !!task.plannedFinishMidday === !!r.plannedFinishMidday &&
    task.plannedStartTime === r.plannedStartTime &&
    task.plannedFinishTime === r.plannedFinishTime
  );
}

/** The task with its result's planned values, so Track mode keeps an afternoon start, a midday finish or a time. */
export function withPlanned(task: Task, r: TaskResult): Task {
  const { plannedStartPM: _s, plannedFinishMidday: _f, plannedStartTime: _st, plannedFinishTime: _ft, ...rest } = task;
  return {
    ...rest,
    plannedStart: r.plannedStart,
    plannedDuration: r.plannedDuration,
    plannedFinish: r.plannedFinish,
    ...(r.plannedStartPM ? { plannedStartPM: true } : {}),
    ...(r.plannedFinishMidday ? { plannedFinishMidday: true } : {}),
    ...(r.plannedStartTime !== undefined ? { plannedStartTime: r.plannedStartTime } : {}),
    ...(r.plannedFinishTime !== undefined ? { plannedFinishTime: r.plannedFinishTime } : {}),
  };
}

/** A planned start or finish as the Changes list says it: "3 Nov afternoon" (days plan) or "3 Nov 13:00" (hours plan). */
export function plannedText(r: TaskResult, which: 'start' | 'finish'): string {
  if (which === 'start') return r.plannedStartTime !== undefined ? withTime(r.plannedStart, r.plannedStartTime) : withHalf(r.plannedStart, r.plannedStartPM, 'afternoon');
  return r.plannedFinishTime !== undefined ? withTime(r.plannedFinish, r.plannedFinishTime) : withHalf(r.plannedFinish, r.plannedFinishMidday, 'midday');
}
