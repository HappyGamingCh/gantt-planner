// New tasks from the clipboard (SPEC §7.15, §8 Paste tasks): the rows of a pasted table or list, and tasks copied in the
// plan. addedRows and addedCopies are pure: the Paste dialog shows the very plan the paste makes.
import type { Calendar } from '../engine/calendar';
import { computePlan, planCalendar } from '../engine/compute';
import { hoursPerDayOf } from '../engine/hours';
import { parsePredecessors } from '../engine/links';
import { finishSlotOf, slotStartTime } from '../engine/schedule';
import type { ComputeResult, ISODate, Plan, Task } from '../engine/types';
import type { PastedDate } from '../excel/pastedDates';
import type { PastedRow } from '../excel/pastedTable';
import { addNames } from '../ui/common/assignees';
import { formatDate, plural } from '../ui/common/format';
import { insertTasks, NEW_TASK, newStart, newTask, nextId, pastedLevels, pastePlace, type Place } from './insert';
import { levelsOf } from './outlineOps';
import { linksOf, renumberLinks, textOf } from './predecessors';
import { assigneeKey, assigneeNames, shownIds } from './selectors';
import { useStore, type CopiedTask, type State } from './store';
import { commit, undoToast } from './undo';

const { getState: get } = useStore;

/** The state a paste looks at. */
export type Now = Pick<State, 'filters' | 'pinned' | 'collapsed' | 'selection' | 'maxIdEver'> & { plan: Plan; result: ComputeResult };

export interface Added {
  /** The plan with the new tasks. */
  plan: Plan;
  /** Their IDs, top to bottom. */
  ids: number[];
  place: Place;
  /** The empty "New task" whose row and ID the first one took. */
  filled?: Task;
  /** Links left out: unreadable, to no single pasted task, or (copies) to a task that is gone or would start one too early. */
  linksLeftOut: number;
  /** Track mode: the day the earliest copy was moved to, the others with it (R, §5.6). */
  movedTo?: ISODate;
}

const NONE: ReadonlySet<number> = new Set();
const isMajorIn = (levels: readonly number[], i: number) => (levels[i + 1] ?? 0) > levels[i]!;

/** The place of new tasks that had the Levels `own`, from the selected rows shown (§8). */
function placeFor(now: Now, own: readonly (number | undefined)[], copied: ReadonlySet<number>): Place {
  const selected = shownIds(now).filter((id) => now.selection.includes(id));
  return pastePlace(now.plan.tasks, selected, now.collapsed, copied, isMajorIn(pastedLevels(1, own), 0));
}

/** A "New task" as Add task made it, which no task links to. In Track mode a task of the agreed plan is never one. */
function isUntouched({ project, tasks }: Plan, t: Task): boolean {
  const asMade = t.name === NEW_TASK && t.assigned.length === 0 && t.predecessorsText === '' && t.plannedDuration === 1 && t.remarks === '' && Object.keys(t.extra).length === 0;
  const unused = t.progress === 0 && !t.actualStart && !t.actualFinish && !t.scope && (project.mode === 'Plan' || t.isNewThisSession === true);
  return asMade && unused && !tasks.some((other) => linksOf(other, hoursPerDayOf(project.time)).some((l) => l.predId === t.id));
}

/** The rows and IDs of `count` new tasks: an untouched "New task" right above (not a copied one) gives the first its own (§7.15). */
function roomFor(count: number, place: Place, { plan, maxIdEver }: Now, copied: ReadonlySet<number>): { tasks: readonly Task[]; place: Place; ids: number[]; filled?: Task } {
  const first = nextId(plan, maxIdEver);
  const ids = Array.from({ length: count }, (_, i) => first + i);
  const above = plan.tasks[place.index - 1];
  if (!above || copied.has(above.id) || levelsOf(plan.tasks)[place.index - 1] !== place.level || !isUntouched(plan, above)) return { tasks: plan.tasks, place, ids };
  return { tasks: plan.tasks.filter((t) => t !== above), place: { ...place, index: place.index - 1 }, ids: [above.id, ...ids.slice(0, -1)], filled: above };
}

const NOON = 12 * 60;

/** A pasted row's planned fields. A Finish without a Start is where the task ends; without a Duration it takes the days between them, or 1. */
function plannedOf({ start, finish, duration }: PastedRow, cal: Calendar): Partial<Task> {
  const hours = cal.time.unit === 'Hours';
  const startAt = ({ date, time }: PastedDate): Partial<Task> => ({ plannedStart: date, ...(hours ? { plannedStartTime: time } : time === NOON ? { plannedStartPM: true } : {}) });
  if (start && finish && duration === undefined) {
    return { ...startAt(start), plannedDuration: undefined, plannedFinish: finish.date, ...(hours ? { plannedFinishTime: finish.time } : finish.time === NOON ? { plannedFinishMidday: true } : {}) };
  }
  if (start || !finish) return { ...(start ? startAt(start) : {}), plannedDuration: duration ?? 1 };
  const slots = cal.slotsOf(duration ?? 1);
  if (slots === 0) return { ...startAt(finish), plannedDuration: 0 };
  const first = cal.addSlots(finishSlotOf(cal, finish.date, finish.time === NOON, finish.time), 1 - slots);
  const time = hours ? slotStartTime(cal, first) : cal.indexOf(first) === 1 ? NOON : undefined;
  return { ...startAt({ date: cal.dayOf(first), time }), plannedDuration: duration ?? 1 };
}

/** The plan with a table's or a list's rows as new tasks. */
export function addedRows(now: Now, rows: readonly PastedRow[]): Added {
  const { plan, result } = now;
  const own = rows.map((row) => row.level);
  const { tasks, place, ids, filled } = roomFor(rows.length, placeFor(now, own, NONE), now, NONE);
  const levels = pastedLevels(place.level, own);

  // The numbers of the pasted list → the new tasks. One that stands on two rows, or on a major task, names none.
  const taskOf = new Map<number, number | null>();
  rows.forEach(({ no }, i) => {
    if (no !== undefined) taskOf.set(no, taskOf.has(no) || isMajorIn(levels, i) ? null : ids[i]!);
  });
  let linksLeftOut = 0;
  const linksOfRow = (row: PastedRow, i: number) => {
    const tokens = parsePredecessors(row.predecessors, hoursPerDayOf(plan.project.time));
    const kept = tokens.flatMap((t) => {
      const predId = t.link && !isMajorIn(levels, i) ? taskOf.get(t.link.predId) : undefined;
      return t.link && predId && predId !== ids[i] ? [{ ...t, link: { ...t.link, predId } }] : [];
    });
    linksLeftOut += tokens.length - kept.length;
    return textOf(kept);
  };

  const cal = planCalendar(plan);
  const start = newStart(plan, result, place.below ?? place.inside);
  const names = assigneeNames(plan);
  const added = rows.map(
    (row, i): Task => ({
      ...newTask(plan, ids[i]!, start),
      name: row.name,
      assigned: addNames([], row.assigned.join(','), names),
      predecessorsText: linksOfRow(row, i),
      remarks: row.remarks,
      extra: row.extra,
      ...plannedOf(row, cal),
    }),
  );
  return { plan: { ...plan, tasks: insertTasks(tasks, place, added, levels) }, ids, place, filled, linksLeftOut };
}

/**
 * The plan with copies of its own tasks. Links among them follow the copies, the others stay. In Track mode copies that
 * would start before R (§5.6) move together until the earliest starts on it, or finished work copied would be Late at once.
 */
export function addedCopies(now: Now, copied: readonly CopiedTask[]): Added {
  const { plan } = now;
  const own = copied.map((c) => c.level);
  const originals = new Set(copied.map((c) => c.id));
  const { tasks, place, ids, filled } = roomFor(copied.length, placeFor(now, own, originals), now, originals);
  const levels = pastedLevels(place.level, own);
  const hoursPerDay = hoursPerDayOf(plan.project.time);

  let linksLeftOut = 0;
  const without = (text: string, drop: (predId: number) => boolean) => {
    const tokens = parsePredecessors(text, hoursPerDay);
    const kept = tokens.filter((t) => !t.link || !drop(t.link.predId));
    linksLeftOut += tokens.length - kept.length;
    return kept.length === tokens.length ? text : textOf(kept);
  };
  const newId = new Map(copied.map((c, i) => [c.id, ids[i]!]));
  const known = new Set(plan.tasks.map((t) => t.id));
  // First the links to tasks that are gone, then the new numbers: renumbered first, a new number could be one of those.
  let links = copied.map((c, i) => (isMajorIn(levels, i) ? '' : renumberLinks(without(c.predecessorsText, (id) => !known.has(id) && !newId.has(id)), newId, hoursPerDay)));

  const cal = planCalendar(plan);
  const planWith = (days: number): Plan => {
    const added = copied.map(({ id: _id, level: _level, tracked: _tracked, ...values }, i): Task => {
      const plannedStart = days > 0 ? cal.addWorkdays(values.plannedStart, days) : values.plannedStart;
      return { ...newTask(plan, ids[i]!, plannedStart), ...values, plannedStart, assigned: [...values.assigned], extra: { ...values.extra }, predecessorsText: links[i]! };
    });
    return { ...plan, tasks: insertTasks(tasks, place, added, levels) };
  };
  if (plan.project.mode === 'Plan') return { plan: planWith(0), ids, place, filled, linksLeftOut };

  const earliest = cal.nextWorkday(plan.project.statusDate);
  const first = copied
    .filter((_, i) => !isMajorIn(levels, i))
    .map((c) => cal.snapForward(c.plannedStart))
    .sort()[0]!;
  const days = first < earliest ? cal.workdayDiff(first, earliest) : 0;
  // A link to work outside the copy can still start one before that day: it is left out.
  const startOf = new Map(computePlan(planWith(days)).tasks.map((r) => [r.id, r.plannedStart]));
  const isNew = new Set(ids);
  links = links.map((text, i) => (startOf.get(ids[i]!)! < earliest ? without(text, (id) => !isNew.has(id)) : text));
  return { plan: planWith(days), ids, place, filled, linksLeftOut, ...(days > 0 ? { movedTo: earliest } : {}) };
}

/** Sentences of a toast: each with one full stop between it and the next. */
export const sentences = (parts: readonly string[]) => parts.map((p) => p.replace(/\.$/, '')).join('. ');

/** Where new tasks go when that is inside a major task, for a toast or the dialog: ` inside 4 · Pump overhaul`. */
export const insideText = ({ inside }: Place) => (inside ? ` inside ${inside.id} · ${inside.name}` : '');

/** One undo step: the new tasks are selected and scrolled into view, and stay shown under a search or filter (§7.6). */
function add({ plan, ids }: Added, message: string): void {
  const { reveal, pinned, maxIdEver } = get();
  const selection = [...ids.slice(1), ids[0]!]; // the last one selected is the one scrolled to
  if (commit(() => plan, { selection, anchor: ids[0]!, pinned: [...pinned, ...ids], reveal: reveal + 1, maxIdEver: Math.max(maxIdEver, ...ids), dialog: null })) undoToast(message);
}

/** The state as a paste needs it, or null without a plan. */
export function pasteState(): Now | null {
  const s = get();
  return s.plan && s.result ? { ...s, plan: s.plan, result: s.result } : null;
}

/** How many of these names the plan already has, any case. */
export function namesInPlan(plan: Plan, rows: readonly Pick<PastedRow, 'name'>[]): number {
  const known = new Set(plan.tasks.map((t) => assigneeKey(t.name)));
  return rows.filter((row) => known.has(assigneeKey(row.name))).length;
}

/** Adds a table's or a list's rows. `seen`: in the Paste dialog, with the names the plan already has. `leftOut`: rows that are no task. */
export function pasteRows(rows: readonly PastedRow[], { seen, leftOut }: { seen: boolean; leftOut: number }): void {
  const now = pasteState();
  if (!now || rows.length === 0) return;
  const added = addedRows(now, rows);
  const known = seen ? 0 : namesInPlan(now.plan, rows);
  const parts = [`${plural(rows.length, 'task')} added${insideText(added.place)}`];
  if (known > 0) parts.push(rows.length === 1 ? 'The plan already had a task with this name' : `${known} of these names ${known === 1 ? 'was' : 'were'} already in the plan`);
  if (added.linksLeftOut > 0) parts.push(`${plural(added.linksLeftOut, 'link')} left out`);
  if (leftOut > 0) parts.push(`${plural(leftOut, 'row')} without a name left out`);
  add(added, sentences(parts));
}

/** Adds copies of tasks copied in this plan. */
export function pasteCopies(copied: readonly CopiedTask[]): void {
  const now = pasteState();
  if (!now) return;
  const added = addedCopies(now, copied);
  const parts = [`${plural(copied.length, 'task')} added${insideText(added.place)}${copied.some((c) => c.tracked) ? ', without progress and actual dates' : ''}`];
  if (added.movedTo) parts.push(`${copied.length === 1 ? 'It starts' : 'They start'} from ${formatDate(added.movedTo)}, after the status date`);
  if (added.linksLeftOut > 0) parts.push(`${plural(added.linksLeftOut, 'link')} to other tasks left out`);
  add(added, sentences(parts));
}
