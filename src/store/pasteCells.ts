// Values from the clipboard into the cells of one column (SPEC §7.15): each is accepted or refused as if it were typed
// (applyEdit), and the whole paste is one undo step.
import type { ColumnKey } from '../config';
import { hoursPerDayOf } from '../engine/hours';
import { buildGraph, parsePredecessors } from '../engine/links';
import type { ComputeResult, Plan, Task } from '../engine/types';
import { hasValue, isBlankCell } from '../excel/clipboardText';
import { dateOrder, readDate } from '../excel/pastedDates';
import { namesOf, readDuration, unitOfHeading } from '../excel/pastedTable';
import type { TaskField } from '../excel/schema';
import { addNames } from '../ui/common/assignees';
import { formatDate, formatDays, plural, withClock } from '../ui/common/format';
import { parseProgress } from '../ui/common/numbers';
import { sentences } from './pasteTasks';
import { predecessorProblem } from './predecessors';
import { applyEdit, readOnlyReason, type EditField, type EditValue } from './rules';
import { assigneeKey, assigneeNames } from './selectors';
import { showToast, useStore } from './store';
import { commit, settle, undoToast } from './undo';

/** A column whose cells take values: the field they go to and the heading that names it. */
interface CellKind {
  field: EditField;
  heading: TaskField;
  /** What a value must be. Without it any text will do, so a paste can't be one row off unseen. */
  word?: { one: string; many: string; first: string };
}

const DATE = { one: 'a date', many: 'dates', first: 'date' };
const KINDS: Partial<Record<ColumnKey | 'task', CellKind>> = {
  task: { field: 'name', heading: 'name' },
  assigned: { field: 'assigned', heading: 'assigned' },
  duration: { field: 'plannedDuration', heading: 'plannedDuration', word: { one: 'a duration', many: 'durations', first: 'duration' } },
  start: { field: 'plannedStart', heading: 'plannedStart', word: DATE },
  finish: { field: 'plannedFinish', heading: 'plannedFinish', word: DATE },
  predecessors: { field: 'predecessorsText', heading: 'predecessors', word: { one: 'a link', many: 'links', first: 'link' } },
  progress: { field: 'progress', heading: 'progress', word: { one: 'a percentage', many: 'percentages', first: 'percentage' } },
  actualStart: { field: 'actualStart', heading: 'actualStart', word: DATE },
  actualFinish: { field: 'actualFinish', heading: 'actualFinish', word: DATE },
  remarks: { field: 'remarks', heading: 'remarks' },
};

const NOON = 12 * 60;
const numberOf = (text: string) => Number(text.trim().replace(',', '.'));

/** The pasted texts without a heading on top, and how each is read; undefined: it can't be. */
function readValues(kind: CellKind, pasted: readonly string[], plan: Plan): { texts: readonly string[]; read: (text: string) => EditValue } {
  const { projectStart, time } = plan.project;
  const hoursPerDay = hoursPerDayOf(time);
  const names = assigneeNames(plan);
  // "Contractor" can be a heading and an assignee of this plan: then it is a value.
  const heading = pasted.length > 1 && namesOf(pasted[0]!).some((n) => n.field === kind.heading) && !names.some((n) => assigneeKey(n) === assigneeKey(pasted[0]!));
  const texts = heading ? pasted.slice(1) : pasted;
  switch (kind.field) {
    case 'plannedStart':
    case 'plannedFinish':
    case 'actualStart':
    case 'actualFinish': {
      const { order } = dateOrder(texts, projectStart);
      const read = (text: string) => {
        const d = readDate(text, order, projectStart);
        // 12:00 is a start in the afternoon, and a finish at midday: the end of the morning (§4.7).
        return d && { ...d, afternoon: (d.time === NOON) === (kind.field === 'plannedStart') };
      };
      return { texts, read };
    }
    case 'plannedDuration': {
      const unit = heading ? unitOfHeading(pasted[0]!) : undefined;
      return { texts, read: (text) => readDuration(text, hoursPerDay, unit) };
    }
    case 'progress': {
      // A cell without a percent format gives 25 % as 0.25. No value with a %, none above 1, one between: fractions.
      const plain = texts.filter(hasValue);
      const numbers = plain.map(numberOf);
      const fractions = !plain.some((text) => text.includes('%')) && !numbers.some((n) => n > 1) && numbers.some((n) => n > 0 && n < 1);
      return { texts, read: (text) => parseProgress(fractions ? String(numberOf(text) * 100) : text.replace(/%\s*$/, '')).value };
    }
    case 'predecessorsText':
      return { texts, read: (text) => (parsePredecessors(text, hoursPerDay).some((t) => t.link) ? text : undefined) };
    case 'assigned':
      return { texts, read: (text) => addNames([], text, names) };
    default:
      return { texts, read: (text) => text };
  }
}

/** Messages, each with the tasks it is about, in the order they came. */
type Notes = Map<string, string[]>;
const note = (notes: Notes, message: string, task: string) => notes.set(message, [...(notes.get(message) ?? []), task]);
/** Task IDs as a toast lists them: three at most. */
const idList = (ids: readonly string[]) => (ids.length > 3 ? `${ids.slice(0, 3).join(', ')} and ${ids.length - 3} more` : ids.join(', '));
const noted = (notes: Notes, line: (message: string, ids: string) => string) => [...notes].map(([message, ids]) => line(message.replace(/\.$/, ''), idList(ids)));

/**
 * Pastes `values` into the `key` column of the tasks `rows`, top to bottom: the first value into the first row and so
 * on, or one value into every row. `label`: the column's heading. `chosen`: the rows are the ones the user selected.
 */
export function pasteCells(key: ColumnKey | 'task', label: string, rows: readonly number[], values: readonly string[], chosen: boolean): void {
  const { plan, result } = useStore.getState();
  if (!plan || !result || rows.length === 0) return;
  const kind = KINDS[key];
  if (!kind) return showToast(key === 'scope' ? 'Set Scope in the task details' : "Calculated — this cell can't be changed");
  const taskOf = (p: Plan, id: number) => p.tasks.find((t) => t.id === id)!;
  const lock = (id: number) => readOnlyReason(kind.field, taskOf(plan, id), result.tasks.find((r) => r.id === id), plan.project.mode);
  const locks = rows.slice(0, values.length === 1 ? rows.length : values.length).map(lock);
  if (locks.every((reason) => reason !== null)) return showToast(locks[0]!); // the whole column, or every row pasted into

  const { texts, read } = readValues(kind, values, plan);
  const readable = (text: string) => hasValue(text) && read(text) !== undefined;
  const first = texts.find((text) => !isBlankCell(text));
  if (kind.word && first !== undefined && !readable(first)) return showToast(unreadableText(kind.word, first.trim(), texts.length, texts.some(readable)));

  const pairs = rows.flatMap((id, i) => {
    const text = texts[texts.length === 1 ? 0 : i];
    return text === undefined || isBlankCell(text) ? [] : [{ id, text: text.trim() }];
  });
  // A finish counts from the start its links give: predecessors go first, each on the plan as changed so far.
  if (kind.field === 'plannedFinish') pairs.sort(byLinks(plan, result));

  let [changed, now] = [plan, result];
  const done: { id: number; value: EditValue }[] = [];
  const [cleared, besides, skipped]: Notes[] = [new Map(), new Map(), new Map()];
  const summaries = result.tasks.filter((r) => r.summary).map((r) => r.id);
  for (const { id, text } of pairs) {
    const task = taskOf(changed, id);
    const value = readable(text) ? read(text) : undefined;
    const problem =
      value === undefined
        ? `not ${kind.word?.one ?? 'a value: an Excel error'}`
        : kind.field === 'predecessorsText'
          ? predecessorProblem(text, task, changed.tasks, summaries, hoursPerDayOf(plan.project.time))
          : null;
    const edit = problem === null ? applyEdit(task, now.tasks.find((r) => r.id === id), kind.field, value, changed) : { message: problem };
    if (!edit.task && edit.message) {
      note(skipped!, edit.message, `#${id}`);
      continue;
    }
    done.push({ id, value });
    if (!edit.task) continue; // the value it had
    const lost = task.actualFinish && !edit.task.actualFinish ? task.actualFinish : undefined;
    if (edit.message) note(lost ? cleared! : besides!, edit.message, lost ? `#${id} was ${formatDate(lost)}` : `#${id}`);
    const next = edit.task;
    changed = { ...changed, tasks: changed.tasks.map((t) => (t.id === id ? next : t)) };
    if (kind.field === 'plannedFinish') ({ plan: changed, result: now } = settle(changed));
  }

  if (done.length === 0) {
    if (pairs.length === 1) return showToast([...skipped!.keys()][0]!); // as when it is typed
    return showToast(sentences(['Nothing pasted', ...noted(skipped!, (message, ids) => `${ids} skipped: ${message}`)]));
  }
  const left = texts.slice(texts.length === 1 ? 1 : rows.length).filter((text) => !isBlankCell(text)).length;
  const isChange = commit(() => changed);
  const message = sentences([
    isChange ? pastedText(kind, label, done, taskOf(plan, done[0]!.id), hoursPerDayOf(plan.project.time) !== undefined) : `Nothing changed: ${done.length === 1 ? 'the cell already has this value' : 'the cells already have these values'}`,
    ...noted(cleared!, (text, ids) => `${text} (${ids})`), // what was lost first
    ...noted(besides!, (text, ids) => `${text} (${ids})`),
    ...noted(skipped!, (text, ids) => `${ids} skipped: ${text}`),
    ...(left > 0 ? [`${plural(left, 'value')} left over${chosen ? `: only ${rows.length} rows are selected` : ' below the last row'}`] : []),
  ]);
  if (isChange) undoToast(message);
  else showToast(message);
}

/** Why a paste whose first value can't be read changes nothing: every row could be one off (§7.15). */
function unreadableText(word: NonNullable<CellKind['word']>, first: string, count: number, othersRead: boolean): string {
  const narrow = /^#+$/.test(first) ? ': in Excel its column is too narrow, or the date is negative' : '';
  if (count > 1 && !othersRead) return narrow ? `These aren't ${word.many}${narrow}` : `These aren't ${word.many}. To add them as tasks, click a Task cell and paste again`;
  return `“${first}” is not ${word.one}${narrow}${count > 1 ? `. Copy from the first ${word.first} down` : ''}`;
}

/** Order for tasks: predecessors first. */
function byLinks(plan: Plan, result: ComputeResult): (a: { id: number }, b: { id: number }) => number {
  const summaries = new Set(result.tasks.filter((r) => r.summary).map((r) => r.id));
  const { order } = buildGraph(plan.tasks.filter((t) => !summaries.has(t.id)), [], [], summaries, hoursPerDayOf(plan.project.time));
  const at = new Map(order.map((t, i) => [t.id, i]));
  return (a, b) => (at.get(a.id) ?? -1) - (at.get(b.id) ?? -1);
}

/** "Start of 5 tasks set: 02 Nov 26 to 06 Nov 26": the column, how many cells, and what went in. `before`: the first task as it was. */
function pastedText(kind: CellKind, label: string, done: readonly { id: number; value: EditValue }[], before: Task, hours: boolean): string {
  const [{ id, value }] = done as [(typeof done)[number]];
  if (kind.field === 'name') return `“${before.name}” renamed to “${String(value).replace(/\s+/g, ' ')}”`;
  const what = `${label} of ${done.length === 1 ? `#${id}` : `${done.length} tasks`} set`;
  const dates = done.flatMap((d) => (typeof d.value === 'object' && 'date' in d.value ? [d.value] : [])).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.time ?? 0) - (b.time ?? 0)));
  if (dates.length > 0) {
    const [first, last] = [dates[0]!, dates.at(-1)!].map((d) => withClock(formatDate(d.date), hours ? d.time : undefined));
    return `${what}: ${first}${last !== first ? ` to ${last}` : ''}`;
  }
  const texts = new Set(
    done.map((d) => {
      if (kind.field === 'plannedDuration') return formatDays(d.value as number, hours ? 'h' : 'd');
      return kind.field === 'progress' ? `${String(d.value)}%` : Array.isArray(d.value) ? d.value.join(', ') : String(d.value).replace(/\s+/g, ' ');
    }),
  );
  const [one] = texts;
  return texts.size === 1 && one!.length <= 40 ? `${what}: ${one}` : what;
}
