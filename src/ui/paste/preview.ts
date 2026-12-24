// What the Paste dialog shows (SPEC §7.15): the copied table read with the user's choices, the tasks it makes as the
// plan will calculate them, and what to know before adding them. Pure.
import { toDayNumber } from '../../engine/dates';
import { hoursPerDayOf } from '../../engine/hours';
import { parsePredecessors } from '../../engine/links';
import type { Plan } from '../../engine/types';
import { isBlankCell } from '../../excel/clipboardText';
import { dateOrder, type DateOrder, type OrderReading, type PastedDate } from '../../excel/pastedDates';
import { dataRows, findHeading, guessColumns, headingCells, readRows, usedColumns, type ColumnUse, type Heading, type PastedRow, type PastedRows } from '../../excel/pastedTable';
import { pasteContext } from '../../store/paste';
import { addedRows, insideText, namesInPlan, type Added, type Now } from '../../store/pasteTasks';
import { assigneeKey, assigneeNames, rowsOf, type Row } from '../../store/selectors';
import type { FileSession } from '../../store/store';
import { settle } from '../../store/undo';
import { cellText } from '../common/cellText';
import { formatDate, formatDateLong, formatDayMonth, formatDays, plural, unitOf, withClock } from '../common/format';

/** What the user set in the dialog; null, or a column that isn't there: as found. */
export interface Choices {
  order: DateOrder | null;
  headed: boolean | null;
  majors: boolean | null;
  columns: Readonly<Record<number, ColumnUse>>;
}

export const AS_FOUND: Choices = { order: null, headed: null, majors: null, columns: {} };

/** A column set by hand; the one that had this use before is left without. */
export function withUse(choices: Choices, column: number, use: ColumnUse): Choices {
  const others = Object.entries(choices.columns).map(([c, u]) => [c, u === use ? '' : u] as const);
  return { ...choices, columns: { ...Object.fromEntries(others), [column]: use } };
}

/**
 * One cell of the table. Its tone: a column that isn't used; a value the copied cells don't have, which the plan sets;
 * one that differs from the copied value; one that can't be read.
 */
export interface PreviewCell {
  text: string;
  tone?: 'unused' | 'default' | 'changed' | 'unreadable';
}

export interface PreviewLine {
  cells: PreviewCell[];
  major: boolean;
  /** How deep the task is among the new ones. */
  indent: number;
}

export interface Note {
  tone: 'info' | 'warning' | 'error';
  text: string;
}

export interface Preview {
  reading: OrderReading;
  /** The rows the check box "Column names in row 3" speaks of, and whether they hold the names. */
  heading: Heading;
  headed: boolean;
  /** "Rows with only a name are major tasks", when `read.headings` isn't 0. */
  majors: boolean;
  columns: { index: number; name: string; use: ColumnUse }[];
  read: PastedRows;
  lines: PreviewLine[];
  notes: Note[];
}

/** A new task next to the row it was read from. */
interface Pair {
  pasted: PastedRow;
  row: Row;
}

export function previewOf(now: Now, file: FileSession | null, rows: readonly string[][], choices: Choices): Preview {
  const { plan } = now;
  const found = dateOrder(rows.flat(), plan.project.projectStart);
  const reading = { ...found, order: choices.order ?? found.order };
  const ctx = pasteContext(plan, file, reading.order);

  const names = findHeading(rows, ctx);
  const first = rows.findIndex((r) => r.some((v) => !isBlankCell(v)));
  const heading = names ?? { first, last: first };
  const headed = choices.headed ?? names !== undefined;
  const used = headed ? heading : undefined;

  const shown = usedColumns(rows, used);
  const byHand = new Map(shown.flatMap((c) => (choices.columns[c] === undefined ? [] : [[c, choices.columns[c]] as const])));
  const taken = new Set(byHand.values());
  const uses = guessColumns(rows, used, ctx).map((use, c): ColumnUse => byHand.get(c) ?? (taken.has(use) ? '' : use));
  const read = readRows(rows, used, uses, ctx, choices.majors ?? undefined);

  const headings = headingCells(rows, used);
  const view = { reading, heading, headed, majors: choices.majors ?? read.headingFirst, columns: shown.map((index) => ({ index, name: headings[index]!, use: uses[index]! })), read };
  if (read.rows.length === 0) {
    const lines = dataRows(rows, used).map((r): PreviewLine => ({ cells: shown.map((c) => ({ text: oneLine(r[c] ?? ''), tone: 'unused' })), major: false, indent: 0 }));
    const text = uses.includes('name')
      ? 'No task names in this column.'
      : 'No task names yet: set the column that has them to Task. To fill tasks already in the plan, copy one column at a time.';
    return { ...view, lines, notes: [{ tone: 'error', text }] };
  }

  const added = addedRows(now, read.rows);
  const { plan: after, result } = settle(added.plan);
  const byId = new Map(rowsOf(after, result).map((row) => [row.task.id, row]));
  const pairs = read.rows.map((pasted, i): Pair => ({ pasted, row: byId.get(added.ids[i]!)! }));
  return {
    ...view,
    lines: pairs.map((pair) => ({
      cells: shown.map((c) => cellOf(pair, c, uses[c]!, hoursPerDayOf(plan.project.time))),
      major: pair.row.r.summary !== undefined,
      indent: pair.row.r.level - added.place.level,
    })),
    notes: notesOf(now.plan, after, added, pairs, uses, read),
  };
}

const oneLine = (text: string) => text.trim().replace(/\s*\n\s*/g, ' ');

/** Fields a major task takes from its tasks (§5.12): what was copied there isn't used. */
const CALCULATED: readonly ColumnUse[] = ['plannedStart', 'plannedDuration', 'plannedFinish'];
const isUnreadable = ({ pasted, row }: Pair, c: number, use: ColumnUse) => pasted.unreadable.includes(c) && !(row.r.summary && CALCULATED.includes(use));

type End = 'start' | 'finish';

/** Whether a task starts or finishes on another day, or at another hour, than the copied one. */
function moved({ row: { r, time } }: Pair, end: End, pasted: PastedDate): boolean {
  const [date, minutes] = end === 'start' ? [r.plannedStart, r.plannedStartTime] : [r.plannedFinish, r.plannedFinishTime];
  return pasted.date !== date || (time !== undefined && pasted.time !== undefined && pasted.time !== minutes);
}

/** A cell as the task gets it, after what was copied where the two differ: `13 Nov → 11 Nov 26`. */
function cellOf(pair: Pair, c: number, use: ColumnUse, hoursPerDay: number | undefined): PreviewCell {
  const { pasted, row } = pair;
  const text = oneLine(pasted.cells[c] ?? '');
  /** What the plan calculates (`shown`), against the copied value (undefined: none) as written by `was`. */
  const planned = <T,>(shown: string, value: T | undefined, differs: (value: T) => boolean, was: (value: T) => string): PreviewCell => {
    if (isUnreadable(pair, c, use)) return { text: `${text} → ${shown}`, tone: 'unreadable' };
    if (value === undefined) return { text: shown, tone: 'default' };
    return differs(value) ? { text: `${was(value)} → ${shown}`, tone: 'changed' } : { text: shown };
  };
  const day = (end: End, date: string) =>
    planned(
      cellText(end, row),
      pasted[end],
      (d) => moved(pair, end, d),
      (d) => withClock(d.date.slice(0, 4) === date.slice(0, 4) ? formatDayMonth(d.date) : formatDate(d.date), row.time ? d.time : undefined),
    );
  switch (use) {
    case '':
      return { text, tone: 'unused' };
    case 'name':
      return { text: row.task.name };
    case 'plannedStart':
      return day('start', row.r.plannedStart);
    case 'plannedFinish':
      return day('finish', row.r.plannedFinish);
    case 'plannedDuration':
      return planned(
        cellText('duration', row),
        pasted.duration,
        (n) => n !== row.r.plannedDuration,
        (n) => formatDays(n, unitOf(row.r)),
      );
    case 'level':
      return { text: String(row.r.level), tone: pasted.level === undefined ? 'default' : undefined };
    case 'predecessors': {
      const links = (s: string) => parsePredecessors(s, hoursPerDay).length;
      return { text, tone: links(pasted.predecessors) > links(row.task.predecessorsText) ? 'changed' : undefined };
    }
    case 'assigned':
      return isUnreadable(pair, c, use) ? { text, tone: 'unreadable' } : { text: cellText('assigned', row) };
    default:
      return isUnreadable(pair, c, use) ? { text, tone: 'unreadable' } : { text };
  }
}

/** The lines above the table, each only when it applies. */
function notesOf(plan: Plan, after: Plan, added: Added, pairs: readonly Pair[], uses: readonly ColumnUse[], read: PastedRows): Note[] {
  const notes: Note[] = [];
  const say = (text: string | false, tone: Note['tone'] = 'info') => text && notes.push({ tone, text });
  const plain = pairs.filter(({ row }) => !row.r.summary); // a major task takes its dates from its tasks

  say(placeText(plan, added, pairs.length));
  const dates = datesNote(plan, plain);
  if (dates) notes.push(dates);

  const unreadable = pairs.flatMap((pair) => pair.pasted.unreadable.filter((c) => isUnreadable(pair, c, uses[c]!)).map((c) => ({ use: uses[c]!, text: pair.pasted.cells[c]!.trim() })));
  if (unreadable.length > 0) {
    const planned = unreadable.some(({ use }) => CALCULATED.includes(use));
    const hashes = unreadable.some(({ text }) => /^#+$/.test(text)) ? ' #### in Excel: the column is too narrow, or the date is negative.' : '';
    say(`${plural(unreadable.length, 'cell')} can't be read (red): ${planned ? 'the task gets the value after the arrow' : 'left blank'}.${hashes}`, 'error');
  }

  const starts = plain.filter((pair) => pair.pasted.start && moved(pair, 'start', pair.pasted.start)).length;
  say(starts > 0 && `${plural(starts, 'start')} will differ from Excel: links and non-working days set ${starts === 1 ? 'it' : 'them'}.`);
  const finishes = plain.filter((pair) => {
    const { start, finish, duration } = pair.pasted;
    return finish && duration !== undefined && moved(pair, 'finish', finish) && !(start && moved(pair, 'start', start));
  }).length;
  say(finishes > 0 && `${finishes} ${finishes === 1 ? 'finish' : 'finishes'} will differ from Excel because Duration is used. Set Duration to Don't use to keep the dates.`, 'warning');

  const known = new Set(assigneeNames(plan).map(assigneeKey));
  const people = assigneeNames(after).filter((name) => !known.has(assigneeKey(name)));
  say(people.length > 0 && `New ${people.length === 1 ? 'assignee' : 'assignees'}: ${people.slice(0, MOST_NAMES).join(', ')}${people.length > MOST_NAMES ? ` and ${people.length - MOST_NAMES} more` : ''}.`);
  const repeated = namesInPlan(plan, read.rows);
  say(repeated > 0 && `${repeated} of these names ${repeated === 1 ? 'is already in the plan: it' : 'are already in the plan: they'} will be added again.`, 'warning');

  say(read.nameless > 0 && `${plural(read.nameless, 'row')} without a name ${read.nameless === 1 ? 'is' : 'are'} left out.`);
  if (added.linksLeftOut > 0) {
    const why = uses.includes('id') ? 'a link must name one task of the list, and no major task' : 'set the column with the row numbers to No. (for links)';
    say(`${plural(added.linksLeftOut, 'link')} ${added.linksLeftOut === 1 ? 'is' : 'are'} left out: ${why}.`, 'warning');
  }
  return notes;
}

const MOST_NAMES = 5;
const YEAR = 366; // days

/** Where the tasks go; nothing to say in a plan without tasks. */
function placeText(plan: Plan, { place, filled }: Added, count: number): string | false {
  const go = count === 1 ? 'It goes' : 'They go';
  if (filled) return count === 1 ? `It fills the empty task ${filled.id}.` : `The first one fills the empty task ${filled.id}, the others go below it.`;
  if (place.inside) return `${go}${insideText(place)}.`;
  if (place.below) return `${go} below ${place.below.id} · ${place.below.name}.`;
  return plan.tasks.length > 0 && `${go} at the end.`;
}

/** The first and last copied date, in amber when they don't look like this plan's. */
function datesNote({ project }: Plan, plain: readonly Pair[]): Note | undefined {
  const dates = plain.flatMap(({ pasted }) => [pasted.start?.date, pasted.finish?.date].filter((d) => d !== undefined)).sort();
  const [first, last] = [dates[0], dates.at(-1)];
  if (first === undefined || last === undefined) return undefined;
  const away = (d: string) => Math.abs(toDayNumber(d) - toDayNumber(project.projectStart));
  const odd = first < project.projectStart || Math.max(away(first), away(last)) > YEAR;
  const late = project.mode === 'Track' ? plain.filter(({ row }) => row.r.status === 'Late').length : 0;
  const text = [
    first === last ? `Date: ${formatDateLong(first)}.` : `Dates: ${formatDateLong(first)} to ${formatDateLong(last)}.`,
    ...(odd ? [`Project Start is ${formatDateLong(project.projectStart)}.`] : []),
    ...(late > 0 ? [`${late} will show as Late until you enter progress.`] : []),
  ];
  return { tone: odd || late > 0 ? 'warning' : 'info', text: text.join(' ') };
}
