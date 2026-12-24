// Reading the Project, Resources and Holidays sheets (SPEC §4.2, §4.4, §4.5, §4.7). Never throws on cell content.
import { hoursPerDayOf, midnightEnd } from '../engine/hours';
import { makeIssue } from '../engine/issues';
import { parsePredecessors } from '../engine/links';
import type { Change, Holiday, ISODate, Issue, Project, Resource, Task } from '../engine/types';
import { cellText, cleanName, formulaText, isBlank, isUncalculated, parseDate, timeOf } from './cells';
import { totalsRowOf, valueWithResult, type Cell, type Row, type Worksheet } from './exceljs';
import { BUDDHIST_ERA, noResultIssue } from './readMessages';
import { HOLIDAY_HEADERS, PROJECT_FIELDS, RESOURCE_HEADERS, headerColumns, headerKey, resourcesWithoutName, underHeader, valueColumn, type ProjectField } from './schema';
import { HOURS_FIELDS, TIME_TEXT_KEY, readTimeSettings, writtenTimeValues, type HoursField, type ReadTime } from './timeSettings';
import { formatWorkingDays, parseWorkingDays } from './workingDays';

/** Where a resource was read from (`Resource.source`): its row, and its name as read (lower case) to check the row still has it. */
export interface ResourceSource {
  row: number;
  key: string;
}

export function readProject(
  ws: Worksheet | undefined,
  tasks: readonly Task[],
  today: ISODate,
  date1904: boolean,
  changes: Change[],
  issues: Issue[] = [],
): Project {
  const raw = projectCells(ws, [...PROJECT_FIELDS, ...HOURS_FIELDS]);
  const { time, bad } = readPlanTime(ws);
  const value = (field: ProjectField | HoursField) => raw.get(field)?.value ?? null;
  const change = (field: ProjectField | HoursField, from: unknown, to: unknown, kind: Change['kind'], reason: string) =>
    changes.push({ field, from, to, kind, reason });

  const nameText = cellText(value('Project Name'));
  let name = cleanName(nameText);
  if (name === '') {
    name = 'Untitled project';
    change('Project Name', undefined, name, 'filled', 'No project name');
  } else if (name !== nameText) {
    change('Project Name', nameText, name, 'corrected', 'Spaces tidied');
  }

  const dateField = (field: 'Project Start' | 'Status Date', fallback: ISODate, reason: string) => {
    // =TODAY() / =NOW(): Excel shows today, so the app does too; Save writes it as a date (§4.7).
    const formula = formulaText(value(field));
    if (isToday(formula)) {
      change(field, formula, today, 'corrected', "Formula: today's date is used, and Save writes it as a date");
      return today;
    }
    const p = parseDate(value(field), date1904);
    if (p.value !== undefined) {
      if (p.buddhist) change(field, cellText(value(field)).trim(), p.value, 'corrected', BUDDHIST_ERA);
      return p.value;
    }
    if (p.bad) change(field, cellText(value(field)).trim(), fallback, 'corrected', `Not a date — ${reason.toLowerCase()}`);
    else change(field, undefined, fallback, 'filled', reason);
    return fallback;
  };
  const rootStart = earliestRootStart(tasks, hoursPerDayOf(time));
  const projectStart = dateField('Project Start', rootStart ?? today, rootStart ? 'Earliest start of the first tasks' : 'Today');
  const statusDate = dateField('Status Date', today, 'Today');

  const modeText = cellText(value('Mode')).trim();
  const mode = modeText.toLowerCase() === 'track' ? 'Track' : 'Plan';
  if (modeText === '') change('Mode', undefined, mode, 'filled', 'New plans start in Plan mode');
  else if (modeText.toLowerCase() !== mode.toLowerCase()) change('Mode', modeText, mode, 'corrected', 'Mode is Plan or Track');

  const project: Project = { name, owner: cleanName(cellText(value('Owner'))), projectStart, statusDate, mode };
  // §4.7 Working Days: blank or missing = every day, recording nothing. Text other than the app's own form is kept,
  // so Save writes it back as typed until the user sets the working days in the app (§4.8).
  const daysCell = cellText(value('Working Days'));
  const daysText = daysCell.trim();
  if (daysText !== '') {
    const days = parseWorkingDays(daysText);
    if (days === null) issues.push(makeIssue('W_BAD_WORKING_DAYS', { text: daysText }));
    else if (days.length < 7) project.workingDays = days;
    if (days === null || daysCell !== formatWorkingDays(days)) project.workingDaysText = daysCell;
  }
  // §4.7, §5.14: the unit and working hours; text that can't be read is written back as typed until set in the app.
  if (time) project.time = time;
  // All four, though a days plan uses only the unit: Settings can switch it, so what applies is worked out as the plan stands (problems()).
  for (const b of bad) issues.push({ ...makeIssue('W_BAD_HOURS', { field: b.field, text: b.text, fallback: b.fallback }), field: TIME_TEXT_KEY[b.field] });
  if (bad.length > 0) project.timeText = Object.fromEntries(bad.map((b) => [TIME_TEXT_KEY[b.field], b.text]));
  if (time?.unit === 'Hours') {
    // =NOW() has the time of Excel's last calculation, not today's: no time, so the end of the day.
    const statusTime = isToday(formulaText(value('Status Date'))) ? undefined : midnightEnd(timeOf(value('Status Date')), time);
    if (statusTime !== undefined) project.statusTime = statusTime;
  }
  // Any other formula: its last value is used and Save writes that value (§4.8), so the formula goes. Say so (§5.3).
  const hours = time && writtenTimeValues(time); // without a unit Save leaves the hours fields alone
  const values: [ProjectField | HoursField, unknown][] = [
    ['Project Name', project.name],
    ['Owner', project.owner],
    ['Project Start', projectStart],
    ['Status Date', statusDate],
    ['Mode', mode],
    ['Working Days', daysText],
    ...(hours ? HOURS_FIELDS.map((f): [HoursField, unknown] => [f, project.timeText?.[TIME_TEXT_KEY[f]] ?? hours[f] ?? undefined]) : []),
  ];
  for (const [field, to] of values) {
    const formula = formulaText(value(field));
    if (formula !== '' && !changes.some((c) => c.taskId === undefined && c.field === field)) {
      change(field, formula, to, 'corrected', 'Formula: Save writes its value');
    }
  }
  return project;
}

/** `=TODAY()` or `=NOW()` and nothing else. */
const isToday = (formula: string) => /^=\s*(TODAY|NOW)\s*\(\s*\)\s*$/i.test(formula);

/** The value cells of the Project sheet's fields (§4.2); of a field given twice, the first. */
function projectCells<F extends string>(ws: Worksheet | undefined, fields: readonly F[]): Map<F, Cell | undefined> {
  const cells = new Map<F, Cell | undefined>();
  for (let r = 1; ws && r <= ws.rowCount; r++) {
    const row = ws.findRow(r);
    const key = headerKey(cellText(row?.findCell(1)?.value));
    const field = fields.find((f) => headerKey(f) === key);
    if (row && field !== undefined && !cells.has(field)) cells.set(field, row.findCell(valueColumn(row)));
  }
  return cells;
}

/** Whether the app has saved the file before: Last Saved has a value (§4.2). */
export const savedBefore = (ws: Worksheet | undefined): boolean => !isBlank(projectCells(ws, ['Last Saved']).get('Last Saved')?.value ?? null);

/** The plan's unit and working hours from the Project sheet (§4.7); read before the tasks, whose times depend on them. */
export function readPlanTime(ws: Worksheet | undefined): ReadTime {
  const raw = projectCells(ws, HOURS_FIELDS);
  return readTimeSettings((f) => {
    const cell = raw.get(f);
    return cell && valueWithResult(cell);
  });
}

/** Earliest Planned Start of tasks without valid predecessors (§4.2). */
function earliestRootStart(tasks: readonly Task[], hoursPerDay?: number): ISODate | undefined {
  const ids = new Set(tasks.map((t) => t.id));
  let earliest: ISODate | undefined;
  for (const task of tasks) {
    const linked = parsePredecessors(task.predecessorsText, hoursPerDay).some((t) => t.link && t.link.predId !== task.id && ids.has(t.link.predId));
    if (!linked && task.plannedStart !== undefined && (earliest === undefined || task.plannedStart < earliest)) earliest = task.plannedStart;
  }
  return earliest;
}

export function readResources(ws: Worksheet | undefined, issues: Issue[]): Resource[] {
  const cols = ws ? headerColumns(ws, RESOURCE_HEADERS) : new Map<string, number>();
  const nameCol = cols.get('Name');
  if (!ws) return [];
  if (nameCol === undefined) {
    // A renamed header: the names, types and colours there aren't read, so say so (§4.4) unless the sheet is empty.
    if (resourcesWithoutName(ws)) issues.push(makeIssue('W_RESOURCES_NO_HEADER'));
    return [];
  }
  const text = (row: Row, header: string) => {
    const c = cols.get(header);
    return c === undefined ? '' : cellText(row.findCell(c)?.value).trim();
  };
  const seen = new Set<string>();
  const waiting: number[] = [];
  const resources: Resource[] = [];
  const totalsRow = totalsRowOf(ws, nameCol);
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.findRow(r);
    const cell = row?.findCell(nameCol);
    if (!row || !cell || r === totalsRow || underHeader(cell)) continue;
    if (isUncalculated(valueWithResult(cell))) waiting.push(r);
    const name = cleanName(cellText(cell.value));
    if (name === '' || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const resource: Resource = { name, source: { row: r, key: name.toLowerCase() } satisfies ResourceSource };
    const type = (['Person', 'Team', 'Contractor'] as const).find((t) => t.toLowerCase() === text(row, 'Type').toLowerCase());
    if (type) resource.type = type;
    const color = text(row, 'Color');
    if (/^#[0-9a-f]{6}$/i.test(color)) resource.color = color.toUpperCase();
    resources.push(resource);
  }
  if (waiting.length > 0) issues.push(noResultIssue(ws, new Map([[nameCol, waiting]])));
  return resources;
}

export function readHolidays(ws: Worksheet | undefined, date1904: boolean, issues: Issue[]): Holiday[] {
  const cols = ws ? headerColumns(ws, HOLIDAY_HEADERS) : new Map<string, number>();
  const dateCol = cols.get('Date');
  const descriptionCol = cols.get('Description');
  if (!ws) return [];
  if (dateCol === undefined) {
    // A renamed header or a title row above it: those days would silently count as working days (§4.5).
    let n = 0;
    ws.eachRow((row) =>
      row.eachCell((cell) => {
        if (parseDate(cell.value, date1904).value !== undefined) n++;
      }),
    );
    if (n > 0) issues.push(makeIssue('W_HOLIDAYS_NO_HEADER', { n }));
    return [];
  }
  const waiting: number[] = [];
  const holidays: Holiday[] = [];
  const totalsRow = totalsRowOf(ws, dateCol);
  for (let r = 2; r <= ws.rowCount; r++) {
    if (r === totalsRow) continue;
    const row = ws.findRow(r);
    const cell = row?.findCell(dateCol);
    if (!cell || underHeader(cell)) continue;
    if (isUncalculated(valueWithResult(cell))) waiting.push(r);
    const { value } = cell;
    // A Buddhist-era year is read silently: Save never rewrites a holiday the user didn't change (§4.5), so a Change
    // would mark every open unsaved.
    const p = parseDate(value, date1904);
    if (p.bad) issues.push(makeIssue('W_BAD_HOLIDAY', { n: r, text: cellText(value).trim() }));
    if (p.value !== undefined) {
      const description = descriptionCol === undefined ? '' : cellText(row!.findCell(descriptionCol)?.value).trim();
      holidays.push({ date: p.value, description });
    }
  }
  if (waiting.length > 0) issues.push(noResultIssue(ws, new Map([[dateCol, waiting]])));
  return holidays;
}
