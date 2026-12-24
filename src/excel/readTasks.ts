// Reading the Tasks sheet (SPEC §4.3, §4.7, §5.3 steps 1–2): rows with data become tasks, IDs are checked, and every
// value that differs from the file becomes a Change. Never throws on cell content.
import { MAX_ID } from '../config';
import { midnightEnd } from '../engine/hours';
import { makeIssue } from '../engine/issues';
import { normalizeLevels, outlineOf } from '../engine/outline';
import type { Change, Issue, Task, TimeSettings } from '../engine/types';
import { cellText, cleanName, isBlank, isFormula, isNoon, isTimeFormat, isUncalculated, namesIn, parseDate, parseDuration, parseNumber, parseProgress, plainValue, tidyLines, timeOf } from './cells';
import { openedSheet, tableOver, totalsRowOf, type CellValue, type Worksheet } from './exceljs';
import { othersThan } from './file/open';
import { isInWay } from './file/sheet';
import { canWiden, isOverList, reachOf } from './file/tables';
import { BUDDHIST_ERA, predecessorsNotText, quotedList, taskFormulaIssues, taskHeaderHint } from './readMessages';
import { readRows, type SourceRow } from './readRows';
import { CALCULATED_ON_SUMMARY, COLUMN_OF, TASK_COLUMNS, UNTITLED, readTasksHeader, type TaskField, type TasksHeader } from './schema';
import { parseScope } from './scope';

export interface TasksLayout {
  /** Known field → column number at load. */
  columns: Map<TaskField, number>;
  /** User columns at load, by their key in `task.extra`. */
  extras?: ReadonlyMap<string, number>;
  /** First data row at load: styles for new rows. */
  firstRow?: SourceRow;
  /** Last row with a task at load; 1 = none. What stands below it isn't the plan's, and Save leaves it alone. */
  lastRow: number;
  /** Totals row of an Excel table over the tasks (Table Design › Total Row): no task, and it stays below the last one (§4.8). */
  totalsRow?: number;
  /** The file had major tasks: the grouping, bold and indents of its rows are the app's (§4.8 Outline in Excel). */
  outlined?: boolean;
  /** Excel saved the sheet with a filter applied, which hid its hidden rows: Save shows them again. */
  filtered?: boolean;
}

/** Layout of a workbook without task rows (template, new plan). */
export function emptyLayout(): TasksLayout {
  return { columns: new Map(), lastRow: 1 };
}

/** Input columns a file may do without: Level (all Level 1) and Scope (§4.3). */
const OPTIONAL_FIELDS: readonly TaskField[] = ['level', 'scope'];

const BAD_ID = `Not a whole number from 1 to ${MAX_ID.toLocaleString('en-US')}`;

/** `saved`: the app has saved the file before. `hours`: an hours plan's working hours (§5.14), whose dates carry times and durations are hours. */
export function readTasks(
  ws: Worksheet | undefined,
  date1904: boolean,
  issues: Issue[],
  changes: Change[],
  saved: boolean,
  hours?: TimeSettings,
): { tasks: Task[]; layout: TasksLayout } {
  const layout = emptyLayout();
  if (!ws) return { tasks: [], layout };
  const header = readTasksHeader(ws);
  layout.columns = header.known;
  layout.extras = new Map(header.extras.map((e) => [e.key, e.col]));
  const [idCol, nameCol] = [header.known.get('id'), header.known.get('name')];
  layout.totalsRow = totalsRowOf(ws, nameCol);
  // The ID as captured: a heading in the ID column has none (readRows).
  const idOf = (source: SourceRow): CellValue => (idCol === undefined ? null : (source.values[idCol] ?? null));

  // 1. The rows that are tasks, and their IDs as written.
  const rows = readRows(ws, header, layout.totalsRow, saved).map(({ source, name }) => {
    const id = parseNumber(idOf(source), false, date1904);
    // Capped, so the next free ID (max + 1) is always a new number (§4.7).
    const valid = id.value !== undefined && Number.isInteger(id.value) && id.value > 0 && id.value <= MAX_ID;
    return { n: source.row, source, name, id: valid ? id.value : id.bad || id.value !== undefined ? ('bad' as const) : undefined };
  });

  // Headers not where the reader looks for them (§4.3): one issue for the sheet. The rows are still read, every value
  // kept, so Save loses nothing.
  const noName = !header.known.has('name') && rows.length > 0;
  if (noName) issues.push(makeIssue('E_NO_TASK_HEADER', { hint: taskHeaderHint(ws, header) }));
  // Level and Scope are optional (§4.3).
  const missing = TASK_COLUMNS.filter((c) => !c.calc && !OPTIONAL_FIELDS.includes(c.field) && !header.known.has(c.field));
  if (rows.length > 0 && !noName && missing.length > 0 && header.extras.length > 0) {
    const extras = header.extras.map((e) => e.key);
    issues.push(makeIssue('W_COLUMNS_NOT_FOUND', { missing: quotedList(missing.map((c) => c.header)), extras: quotedList(extras) }));
  }

  // A table or filter buttons over the list take in the columns Save adds behind everything else, or sorting it in Excel would part
  // them from their tasks (§4.8). Where they can't, say so.
  const sheet = openedSheet(ws);
  const table = tableOver(ws, nameCol);
  const list = table ?? (isOverList(sheet?.filter, nameCol ?? 1) ? sheet!.filter : undefined);
  if (list && rows.length > 0) {
    const adds = TASK_COLUMNS.some((c) => !OPTIONAL_FIELDS.includes(c.field) && !header.known.has(c.field));
    const last = reachOf(list.right, [...header.known.values()], adds ? header.lastCol : 0);
    const fits = table ? canWiden(ws, table, last, othersThan(table.name, sheet)) : !isInWay(sheet!.tables, list.right, last);
    if (last > list.right && !fits) issues.push(makeIssue('W_TABLE_PARTED', { list: table ? `the table "${table.name}"` : 'the list' }));
  }

  // 2. IDs (§5.3 step 2): blank or invalid → next free ID; a repeated ID → the later row gets a new one.
  let maxId = rows.reduce((max, r) => (typeof r.id === 'number' ? Math.max(max, r.id) : max), 0);
  const seen = new Set<number>();
  const idByRow = new Map<number, number>();
  const tasks: Task[] = [];
  for (const { n, source, name, id: written } of rows) {
    let id: number;
    if (typeof written === 'number' && !seen.has(written)) {
      id = written;
    } else {
      id = ++maxId;
      const change = (from: unknown, kind: Change['kind'], reason: string) =>
        changes.push({ taskId: id, field: 'ID', from, to: id, kind, reason });
      if (typeof written === 'number') {
        const issue = makeIssue('E_DUP_ID', { id: written, n, new: id });
        issue.taskId = id;
        issues.push(issue);
        change(written, 'corrected', 'ID already used by an earlier row');
      } else if (written === 'bad') {
        change(cellText(idOf(source)).trim(), 'corrected', BAD_ID);
      } else {
        change(undefined, 'filled', 'Next free ID');
      }
    }
    seen.add(id);
    idByRow.set(n, id);
    tasks.push(readTask(id, n, source, header, issues, changes, { date1904, untitledWarning: !noName, hours, name }));
  }
  layout.firstRow = rows[0]?.source;
  layout.lastRow = rows.at(-1)?.n ?? 1;
  layout.outlined = tasks.some((t) => (t.level ?? 1) > 1);
  const { summaries } = outlineOf(tasks, normalizeLevels(tasks, []));
  issues.push(...taskFormulaIssues(ws, header, layout, idByRow, summaries));
  return { tasks: withoutSummaryInputs(tasks, summaries, issues, changes), layout };
}

/**
 * A major task's date, duration, progress and actual cells hold the app's roll-up (§5.12), not input: what the reader
 * found there is not reported, changed or kept as unparsed text. Nor is its Assigned changed: it stays as typed (§4.8).
 */
function withoutSummaryInputs(tasks: Task[], summaries: ReadonlySet<number>, issues: Issue[], changes: Change[]): Task[] {
  if (summaries.size === 0) return tasks;
  const fields: ReadonlySet<string | undefined> = new Set(CALCULATED_ON_SUMMARY);
  const headers = new Set([...CALCULATED_ON_SUMMARY, 'assigned' as const].map((f) => COLUMN_OF[f].header));
  const isSummary = (taskId: number | undefined) => taskId !== undefined && summaries.has(taskId);
  for (let i = issues.length - 1; i >= 0; i--) if (isSummary(issues[i]!.taskId) && fields.has(issues[i]!.field)) issues.splice(i, 1);
  for (let i = changes.length - 1; i >= 0; i--) if (isSummary(changes[i]!.taskId) && headers.has(changes[i]!.field)) changes.splice(i, 1);
  return tasks.map((t) => {
    if (!summaries.has(t.id) || !t.unparsed) return t;
    const unparsed = t.unparsed.filter((f) => f === 'level');
    return { ...t, unparsed: unparsed.length > 0 ? unparsed : undefined };
  });
}

function readTask(
  id: number,
  n: number,
  source: SourceRow,
  header: TasksHeader,
  issues: Issue[],
  changes: Change[],
  options: { date1904: boolean; untitledWarning: boolean; hours?: TimeSettings; /** A heading's text from the ID or Level column. */ name?: string },
): Task {
  const { date1904, hours } = options;
  const formatOf = (field: TaskField) => source.styles[header.known.get(field) ?? 0]?.numFmt;
  /** An hours plan's time of day in a date cell (§4.7, §5.14); none in a days plan. */
  const timeIn = (field: TaskField, date: string | undefined) => (hours && date !== undefined ? timeOf(valueOf(field)) : undefined);
  const valueOf = (field: TaskField): CellValue => {
    const c = header.known.get(field);
    return c === undefined ? null : (source.values[c] ?? null);
  };
  const change = (field: TaskField, from: unknown, to: unknown, kind: Change['kind'], reason: string) =>
    changes.push({ taskId: id, field: COLUMN_OF[field].header, from, to, kind, reason });
  const text = (field: TaskField) => cellText(valueOf(field));
  const bad = (code: 'W_BAD_DATE' | 'W_BAD_NUMBER', field: TaskField) =>
    issues.push({ ...makeIssue(code, { id, text: text(field).trim(), field: COLUMN_OF[field].header }), field });
  const date = (field: TaskField) => {
    const p = parseDate(valueOf(field), date1904);
    if (p.bad) bad('W_BAD_DATE', field);
    if (p.buddhist) change(field, text(field).trim(), p.value, 'corrected', BUDDHIST_ERA);
    return p.value;
  };
  /** Trimmed text; a Change records any tidying. */
  const tidy = (field: TaskField, clean: (s: string) => string) => {
    const raw = text(field);
    const value = clean(raw);
    if (value !== raw && value !== '') change(field, raw, value, 'corrected', 'Spaces tidied');
    return value;
  };

  // Level (§4.7): the engine normalizes it; text that isn't a number stays in the cell (§4.8).
  const levelValue = parseNumber(valueOf('level'), false, date1904);
  if (levelValue.bad) bad('W_BAD_NUMBER', 'level');

  // The app shows a name on one line; line breaks (Alt+Enter) stay in the file (§4.8), so the Change, if any, is the
  // tidying of each line: Save writes the tidied lines.
  const nameText = options.name ?? text('name');
  let name = cleanName(nameText);
  const saved = tidyLines(nameText);
  if (name !== '' && saved !== nameText) change('name', nameText, saved, 'corrected', 'Spaces tidied');
  if (name === '') {
    name = UNTITLED;
    if (options.untitledWarning) {
      const issue = makeIssue('W_UNTITLED', { n });
      issue.taskId = id;
      issues.push(issue);
    }
    change('name', undefined, name, 'filled', 'No task name');
  }

  const assignedText = text('assigned');
  const assigned = namesIn(assignedText);
  if (assigned.join(', ') !== assignedText && assigned.length > 0) {
    // A line break inside a name joined two names; one next to a comma ("ACME,⏎NDT") was only a space.
    const joined = assignedText.split(/[,;]/).some((part) => /[\r\n]/.test(part.trim()));
    const reason = joined
      ? 'Line break read as a space; separate names with ","'
      : /[,;]/.test(assignedText)
        ? 'Names separated with ", "'
        : 'Spaces tidied';
    change('assigned', assignedText, assigned.join(', '), 'corrected', reason);
  }

  predecessorsNotText(id, valueOf('predecessors'), formatOf('predecessors'), issues);

  // Dates and numbers in column order, so issues read left to right. The time 12:00 in a planned date is a half day
  // (§4.7): a start in the afternoon, a finish at midday; any other time keeps the date's meaning.
  const plannedStart = date('plannedStart');
  const plannedStartPM = !hours && plannedStart !== undefined && isNoon(valueOf('plannedStart'));
  let plannedStartTime = timeIn('plannedStart', plannedStart);
  let duration = parseDuration(valueOf('plannedDuration'), date1904, hours?.hoursPerDay);
  // An hours plan's duration typed as a time (8:00, which Excel stores as a third of a day) is that many hours (§4.7).
  const clock = hours && typeof plainValue(valueOf('plannedDuration')) !== 'string' && isTimeFormat(formatOf('plannedDuration'));
  if (clock && duration.value !== undefined) duration = { ...duration, value: Math.round(duration.value * 24 * 60) / 60 };
  let plannedDuration: number | undefined;
  if (duration.bad) bad('W_BAD_NUMBER', 'plannedDuration');
  else if (duration.value !== undefined) {
    // Working days in steps of half a day, or an hours plan's whole hours (§4.7, §5.14).
    plannedDuration = hours ? Math.round(duration.value) : Math.round(duration.value * 2) / 2;
    const step = hours ? 'a whole hour' : 'half a day';
    const rounded = plannedDuration !== duration.value;
    if (duration.unitRemoved) {
      const reason = rounded ? `Unit removed, rounded to ${step}` : 'Unit removed';
      change('plannedDuration', text('plannedDuration').trim(), plannedDuration, 'corrected', reason);
    } else if (rounded) change('plannedDuration', duration.value, plannedDuration, 'corrected', `Rounded to ${step}`);
    else if (clock) change('plannedDuration', `${plannedDuration}:00`, plannedDuration, 'corrected', 'Time read as hours');
  }

  // A milestone is a moment (§5.14): its start may be the day's end too.
  if (plannedDuration === 0) plannedStartTime = midnightEnd(plannedStartTime, hours);

  const plannedFinish = date('plannedFinish');
  const plannedFinishMidday = !hours && plannedFinish !== undefined && isNoon(valueOf('plannedFinish'));
  const plannedFinishTime = midnightEnd(timeIn('plannedFinish', plannedFinish), hours);

  // Progress: a %-formatted fraction means percent (0.5 → 50); blank → 0. Rounding and clamping are the engine's (§5.5).
  const { value: progress = 0, bad: badProgress } = parseProgress(valueOf('progress'), formatOf('progress'), date1904);
  if (badProgress) bad('W_BAD_NUMBER', 'progress');

  const actualStart = date('actualStart');
  const actualFinish = date('actualFinish');
  const actualStartTime = plannedDuration === 0 ? midnightEnd(timeIn('actualStart', actualStart), hours) : timeIn('actualStart', actualStart);
  const actualFinishTime = midnightEnd(timeIn('actualFinish', actualFinish), hours);

  // Scope (§4.7, §5.13): another word for Cancelled or Addition is rewritten; other text stays as typed (§4.8).
  const scopeText = text('scope').trim();
  const scope = parseScope(scopeText);
  if (scope === 'bad') issues.push({ ...makeIssue('W_BAD_SCOPE', { id, text: scopeText }), field: 'scope' });
  else if (scope !== undefined && scopeText !== scope) change('scope', scopeText, scope, 'corrected', `Written as ${scope}`);

  const extra: Record<string, unknown> = {};
  for (const { key, col } of header.extras) {
    const value = source.values[col] ?? null;
    if (!isBlank(value)) extra[key] = isFormula(value) ? plainValue(value) : value;
  }

  // Planned text Save keeps until the user sets the field, even after the app fills in derived values (§4.8), and a formula
  // nobody has worked out yet.
  const unparsed = (['plannedStart', 'plannedDuration', 'level', 'scope'] as const).filter(
    (f) =>
      isUncalculated(valueOf(f)) ||
      (f === 'plannedStart' ? parseDate(valueOf(f), date1904).bad : f === 'plannedDuration' ? duration.bad : f === 'level' ? levelValue.bad : scope === 'bad'),
  );

  return {
    id,
    name,
    assigned,
    predecessorsText: text('predecessors').trim(),
    plannedStart,
    ...(plannedStartPM ? { plannedStartPM } : {}),
    plannedDuration,
    plannedFinish,
    ...(plannedFinishMidday ? { plannedFinishMidday } : {}),
    progress,
    actualStart,
    actualFinish,
    remarks: tidy('remarks', (s) => s.trim()),
    extra,
    source,
    ...(levelValue.value !== undefined ? { level: levelValue.value } : {}),
    ...(scope !== undefined && scope !== 'bad' ? { scope } : {}),
    ...(plannedStartTime !== undefined ? { plannedStartTime } : {}),
    ...(plannedFinishTime !== undefined ? { plannedFinishTime } : {}),
    ...(actualStartTime !== undefined ? { actualStartTime } : {}),
    ...(actualFinishTime !== undefined ? { actualFinishTime } : {}),
    ...(unparsed.length > 0 ? { unparsed } : {}),
  };
}

/**
 * The times the file has for a task's actual dates. A days plan ignores them (§4.7); switched to hours (§5.14) it has them,
 * as when the file is opened as an hours plan.
 */
export function actualTimesIn(task: Task, layout: TasksLayout | undefined, hours: TimeSettings): Pick<Task, 'actualStartTime' | 'actualFinishTime'> {
  const at = (field: 'actualStart' | 'actualFinish') => {
    const cell = (task.source as SourceRow | undefined)?.values[layout?.columns.get(field) ?? -1] ?? null;
    return task[field] !== undefined && parseDate(cell).value === task[field] ? timeOf(cell) : undefined;
  };
  const [start, finish] = [at('actualStart'), midnightEnd(at('actualFinish'), hours)];
  return {
    ...(start === undefined ? {} : { actualStartTime: task.plannedDuration === 0 ? midnightEnd(start, hours) : start }),
    ...(finish === undefined ? {} : { actualFinishTime: finish }),
  };
}
