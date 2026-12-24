// One user action = one undo step (SPEC §8): each step snapshots the whole plan (project, tasks, resources).
// Plans are never mutated, so a snapshot is the previous plan object itself.
import { UNDO_LIMIT } from '../config';
import { computePlan } from '../engine/compute';
import type { Change, ComputeResult, Plan } from '../engine/types';
import { samePlanned, withPlanned } from './places';
import { assigneeKey, assigneeNames } from './selectors';
import { showToast, useStore, type State } from './store';

const { getState: get, setState: set } = useStore;

/**
 * `plan` with the planned values its `result` shows: every task's in Plan mode; in Track mode those of tasks added this
 * session, and in blank cells of the baseline, which are frozen from then on (§5.4), as is the moment of an hours plan's
 * milestone stored by its date alone: only its links say where on that day it sits. A major task keeps its own (§8).
 */
function withShown(plan: Plan, result: ComputeResult): Plan {
  const byId = new Map(result.tasks.map((r) => [r.id, r]));
  const madeUp = new Set(result.issues.flatMap((i) => (i.code === 'W_NO_DURATION' ? [i.taskId] : [])));
  const hours = plan.project.time?.unit === 'Hours';
  let changed = false;
  const tasks = plan.tasks.map((task) => {
    const r = byId.get(task.id);
    if (!r || r.summary || samePlanned(task, r)) return task;
    const moment = hours && r.plannedDuration === 0 && (task.plannedStartTime === undefined || task.plannedFinishTime === undefined);
    const blank = moment || task.plannedStart === undefined || task.plannedDuration === undefined || task.plannedFinish === undefined;
    if (plan.project.mode === 'Track' && !task.isNewThisSession && !blank) return task;
    changed = true;
    // The half days or times too (§5.1, §5.14), so Track mode keeps them as they were planned.
    const next = withPlanned(task, r);
    return madeUp.has(task.id) ? { ...next, durationMadeUp: true } : next; // its warning stays (§5.11)
  });
  return changed ? { ...plan, tasks } : plan;
}

/**
 * Stores the derived planned dates of tasks whose plan isn't frozen (Plan mode, or added this session in Track
 * mode), so the next recompute doesn't report the app's own edits as corrections. They are what Save writes.
 */
export function settle(plan: Plan): { plan: Plan; result: ComputeResult } {
  const result = computePlan(plan);
  const settled = withShown(plan, result);
  return settled === plan ? { plan, result } : { plan: settled, result: computePlan(settled) };
}

/** Equal values: the same, or arrays with the same items (Assigned). */
const sameValue = (a: unknown, b: unknown) => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]));

/** Shallow equality over both objects' keys; a missing key counts as undefined. */
function sameFields(a: object, b: object): boolean {
  const [ra, rb] = [a as Record<string, unknown>, b as Record<string, unknown>];
  return a === b || [...new Set([...Object.keys(ra), ...Object.keys(rb)])].every((k) => sameValue(ra[k], rb[k]));
}

/** Whether an edit left the plan as it was (e.g. a cell left with its own value): such an edit is no undo step. */
function samePlan(a: Plan, b: Plan): boolean {
  return (
    a === b ||
    (a.resources === b.resources &&
      a.holidays === b.holidays &&
      sameFields(a.project, b.project) &&
      a.tasks.length === b.tasks.length &&
      a.tasks.every((t, i) => sameFields(t, b.tasks[i]!)))
  );
}

/** Old → new task IDs of plans made by Renumber, so undo and redo can move the selection and the drawer along. */
const renumbered = new WeakMap<Plan, ReadonlyMap<number, number>>();
/** The Changes list shown with each plan in the history: undo and redo bring it back with the plan (§7.11). */
const changesOf = new WeakMap<Plan, Change[]>();

/** A toast with an action ("Task deleted · Undo") is about the plan it was shown for; any later plan change retires it. */
const retireActionToast = (): Partial<State> => (get().toast?.action ? { toast: null } : {});

/**
 * The open plan as the views show it: what every edit starts from, so the first one after opening a file with blank
 * planned cells does what a later one would (§5.4). The plan itself stays as the file has it until then.
 */
export const shownPlan = (): Plan | null => {
  const { plan, result } = get();
  return plan && result && withShown(plan, result);
};

/**
 * Applies one user action: undo snapshot, recompute, dirty flag. Returns false when it changed nothing; the UI
 * state in `extra` (e.g. closing a dialog) still applies then. `ids` maps old → new task IDs when the action
 * renumbers tasks.
 */
export function commit(update: (plan: Plan) => Plan, extra: Partial<State> = {}, ids?: ReadonlyMap<number, number>): boolean {
  const { plan, undo, cleanPlan, changes } = get();
  if (!plan) return false;
  const base = shownPlan()!;
  const edited = update(base);
  if (samePlan(edited, base)) {
    if (Object.keys(extra).length > 0) set(extra);
    return false;
  }
  const next = settle(edited);
  // Plan mode can derive the very values the edit took away (a cleared Planned Start back on Project Start).
  if (samePlan(next.plan, base)) {
    if (Object.keys(extra).length > 0) set(extra);
    return false;
  }
  changesOf.set(plan, changes);
  if (ids) renumbered.set(next.plan, ids);
  set({
    plan: next.plan,
    result: next.result,
    undo: [...undo, plan].slice(-UNDO_LIMIT),
    redo: [],
    dirty: next.plan !== cleanPlan,
    ...retireActionToast(),
    ...(ids ? { copied: null } : {}), // its links name the old numbers
    ...extra,
  });
  return true;
}

/** Shows `target` from the history. Task IDs in the view state follow `ids` (a Renumber undone or redone). */
function restore(target: Plan, undo: Plan[], redo: Plan[], ids?: ReadonlyMap<number, number>) {
  const { plan, changes, selection, anchor, drawerId, pinned, collapsed, filters, cleanPlan } = get();
  if (plan) changesOf.set(plan, changes);
  const known = new Set(target.tasks.map((t) => t.id));
  const to = (id: number) => ids?.get(id) ?? id;
  const kept = (list: readonly number[]) => list.map(to).filter((id) => known.has(id));
  const one = (id: number | null) => (id !== null && known.has(to(id)) ? to(id) : null);
  // A filter on a name the plan no longer has (a rename undone) would leave the grid empty.
  const names = new Set(assigneeNames(target).map(assigneeKey));
  const assignees = filters.assignees.filter((a) => names.has(a));
  set({
    plan: target,
    result: computePlan(target),
    undo,
    redo,
    dirty: target !== cleanPlan,
    changes: changesOf.get(target) ?? changes,
    selection: kept(selection),
    anchor: one(anchor),
    drawerId: one(drawerId),
    // A task whose adding is undone is shown again by redo. Across a Renumber its ID may be another task's.
    pinned: ids ? kept(pinned.filter((id) => plan?.tasks.some((t) => t.id === id))) : pinned,
    ...(ids ? { collapsed: kept(collapsed) } : {}), // a renumbered major task stays collapsed
    ...(assignees.length === filters.assignees.length ? {} : { filters: { ...filters, assignees } }),
    ...retireActionToast(),
    ...(ids ? { copied: null } : {}),
  });
}

const inverse = (ids: ReadonlyMap<number, number> | undefined) => (ids ? new Map([...ids].map(([from, to]) => [to, from])) : undefined);

export function undo(): void {
  const { plan, undo: past, redo: future } = get();
  const previous = past.at(-1);
  if (plan && previous) restore(previous, past.slice(0, -1), [...future, plan], inverse(renumbered.get(plan)));
}

/** Says what the step just made did, with an Undo that takes back that step only, never a later one. */
export function undoToast(message: string): void {
  const made = get().plan;
  showToast(message, { label: 'Undo', run: () => get().plan === made && undo() });
}

export function redo(): void {
  const { plan, undo: past, redo: future } = get();
  const next = future.at(-1);
  if (plan && next) restore(next, [...past, plan], future.slice(0, -1), renumbered.get(next));
}
