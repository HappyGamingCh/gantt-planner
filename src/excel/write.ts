// Writing into the retained workbook (SPEC §4.8). Values only, never formulas. Mutates `wb`; workbookBytes() then puts what
// changed into a copy of the opened file (file/save.ts). The Tasks sheet is written in writeTasks.ts.
import { APP_VERSION, RESOURCE_PALETTE } from '../config';
import { midnightEnd } from '../engine/hours';
import { isAssignee } from '../engine/progress';
import type { ComputeResult, Holiday, Plan, Project, Resource } from '../engine/types';
import { cellText, cleanName, excelDate, isBlank, isDateFormat, isFormula, isTimeFormat, isTimeOnly, isUncalculated, parseDate, plainValue, timeOf } from './cells';
import { mergesOf, totalsRowOf, valueWithResult, type Cell, type CellValue, type Row, type Workbook, type Worksheet } from './exceljs';
import { restyle } from './file/styles';
import type { ResourceSource } from './readSheets';
import type { TasksLayout } from './readTasks';
import {
  DATE_FORMAT,
  DATE_TIME_FORMAT,
  HOLIDAY_HEADERS,
  PROJECT_FIELDS,
  RESOURCE_HEADERS,
  SHEETS,
  findSheet,
  headerColumns,
  headerKey,
  headerStyle,
  holidaysWithoutDate,
  lastUsedColumn,
  resourcesWithoutName,
  underHeader,
  valueColumn,
  type ProjectField,
} from './schema';
import { addHolidaysSheet, addProjectSheet, addResourcesSheet, addTasksSheet } from './template';
import { HOURS_FIELDS, TIME_TEXT_KEY, givesHours, writtenTimeValues, type HoursField } from './timeSettings';
import { formatWorkingDays, parseWorkingDays } from './workingDays';
import { writeTasks } from './writeTasks';
import { endText } from './writtenValues';

export { calculatedChanges, keepsUnparsedText, sourceValue } from './writtenValues';

export function writePlan(wb: Workbook, plan: Plan, result: ComputeResult, layout: TasksLayout, now: Date): void {
  const project = findSheet(wb, SHEETS.project) ?? addProjectSheet(wb);
  const tasks = findSheet(wb, SHEETS.tasks) ?? addTasksSheet(wb);
  const resources = findSheet(wb, SHEETS.resources) ?? addResourcesSheet(wb);
  const holidays = findSheet(wb, SHEETS.holidays) ?? addHolidaysSheet(wb);
  const date1904 = wb.properties.date1904 === true;
  writeProject(project, plan.project, now, date1904);
  writeTasks(tasks, plan.tasks, result, layout, plan.project.time);
  writeResources(resources, plan, new Set(result.tasks.flatMap((r) => (r.summary ? [r.id] : []))));
  writeHolidays(holidays, plan.holidays, date1904);
  wb.modified = now;
}

/**
 * A cell to write. One that is merged into a range is parted from it first: every cell of the range's first column gets the
 * value it showed, as the tasks do (§4.8), so the other rows keep theirs.
 */
function ownCell(ws: Worksheet, n: number, c: number): Cell {
  const cell = ws.getCell(n, c);
  const merge = cell.isMerged ? mergesOf(ws).find((m) => m.top <= n && n <= m.bottom && m.left <= c && c <= m.right) : undefined;
  if (merge) {
    const { value } = cell.master;
    const parts: [Cell, Cell['style']][] = [];
    for (let row = merge.top; row <= merge.bottom; row++) {
      for (let column = merge.left; column <= merge.right; column++) parts.push([ws.getCell(row, column), ws.getCell(row, column).style]);
    }
    ws.unMergeCells(merge.top, merge.left, merge.bottom, merge.right);
    for (const [part, style] of parts) {
      part.style = style;
      if (Number(part.col) === merge.left) part.value = value;
    }
  }
  return cell;
}

/**
 * Whether a cell of Project means what the app has, if in other words (§4.8): a date with a time the app doesn't use, `track`,
 * Mon-Sat. Not one the reader listed as a Change: a formula, a Buddhist-era year, a project name with spaces to tidy.
 */
function meansTheSame(field: ProjectField, value: CellValue, project: Project, date1904: boolean): boolean {
  if (isFormula(value)) return false;
  const text = cellText(value);
  const isDate = (date: string) => {
    const p = parseDate(value, date1904);
    return p.value === date && !p.buddhist;
  };
  switch (field) {
    case 'Project Name':
      return text === project.name;
    case 'Owner':
      return cleanName(text) === project.owner;
    case 'Project Start':
      return isDate(project.projectStart);
    case 'Status Date':
      return isDate(project.statusDate) && (project.time?.unit !== 'Hours' || midnightEnd(timeOf(value), project.time) === project.statusTime);
    case 'Mode':
      return text.trim().toLowerCase() === project.mode.toLowerCase();
    case 'Working Days':
      if (project.workingDaysText !== undefined) return text === project.workingDaysText; // as read until the user sets the days
      return formatWorkingDays(text.trim() === '' ? undefined : (parseWorkingDays(text) ?? [])) === formatWorkingDays(project.workingDays);
    default:
      return false; // Last Saved, App Version
  }
}

function writeProject(ws: Worksheet, project: Project, now: Date, date1904: boolean) {
  const hours = project.time?.unit === 'Hours';
  const rowOf = new Map<ProjectField | HoursField, number>();
  let last = 0;
  ws.eachRow((row, n) => {
    last = n;
    const key = headerKey(cellText(row.findCell(1)?.value));
    const field = [...PROJECT_FIELDS, ...HOURS_FIELDS].find((f) => headerKey(f) === key);
    if (field && !rowOf.has(field)) rowOf.set(field, n);
  });
  const valueCell = (n: number) => ws.getCell(n, valueColumn(ws.getRow(n)));
  /** A value cell to write: parted first when it is merged over several fields (§4.8). Merged over columns it is one wide cell. */
  const own = (cell: Cell) => {
    const [n, c] = [Number(cell.row), Number(cell.col)];
    return mergesOf(ws).some((m) => m.top < m.bottom && m.top <= n && n <= m.bottom && m.left <= c && c <= m.right) ? ownCell(ws, n, c) : cell;
  };
  /** The value cell of a field the sheet doesn't have yet, below the last row. */
  const addField = (field: ProjectField | HoursField) => {
    ws.getCell(++last, 1).value = field;
    return ws.getCell(last, 2);
  };
  const values: Record<ProjectField, CellValue> = {
    'Project Name': project.name,
    Owner: project.owner || null,
    'Project Start': excelDate(project.projectStart),
    // An hours plan's status date carries its time (§4.8, §5.14).
    'Status Date': excelDate(hours ? endText(project.statusDate, project.statusTime) : project.statusDate),
    Mode: project.mode,
    // As read until the user sets the working days in the app (§4.8)
    'Working Days': project.workingDaysText ?? formatWorkingDays(project.workingDays),
    // Excel has no time zones: write the local wall-clock time.
    'Last Saved': new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds())),
    'App Version': APP_VERSION,
  };
  for (const field of PROJECT_FIELDS) {
    const n = rowOf.get(field);
    const cell = n === undefined ? addField(field) : valueCell(n);
    const clock = isTimeOnly(cell.value) && isTimeFormat(cell.numFmt); // of a time typed alone: it would show a date as 0:00
    if (n === undefined || !meansTheSame(field, cell.value, project, date1904)) own(cell).value = values[field];
    if (!(cell.value instanceof Date)) continue;
    let { numFmt } = cell;
    if (clock || !isDateFormat(numFmt)) numFmt = field === 'Last Saved' ? DATE_TIME_FORMAT : DATE_FORMAT;
    // The status date shows its time when it has one; only the template's two formats are switched (§4.8).
    if (field === 'Status Date' && (numFmt === DATE_FORMAT || numFmt === DATE_TIME_FORMAT)) numFmt = hours && project.statusTime !== undefined ? DATE_TIME_FORMAT : DATE_FORMAT;
    if (numFmt !== cell.numFmt) cell.style = restyle(cell.style, { numFmt });
  }
  // §4.2, §4.8: a plan with a unit writes the hours fields (a file without Duration Unit is a days plan and gets none);
  // text the reader couldn't use is written back until the user sets it in the app.
  if (!project.time) {
    // The hours an earlier Save of this session wrote, undone since (§8): days again.
    const n = rowOf.get('Duration Unit');
    if (n !== undefined && cellText(valueCell(n).value).trim() !== '') own(valueCell(n)).value = 'Days';
    return;
  }
  const timeValues = writtenTimeValues(project.time);
  for (const field of HOURS_FIELDS) {
    const n = rowOf.get(field);
    const cell = n === undefined ? addField(field) : valueCell(n);
    const text = project.timeText?.[TIME_TEXT_KEY[field]];
    // Text that couldn't be read stays the value it is (Excel makes a date of 12-13), and so does what means the same.
    const { same, bad } = givesHours(field, cell.value, project.time);
    const stays = n !== undefined && !isFormula(cell.value) && (text !== undefined ? cellText(cell.value).trim() === text : same && !bad);
    if (!stays) own(cell).value = text ?? timeValues[field];
    // Where 8:00 was typed before, 8 would show as 192:00.
    if (typeof cell.value === 'number' && cell.value === timeValues[field] && (isDateFormat(cell.numFmt) || isTimeFormat(cell.numFmt))) cell.style = restyle(cell.style, { numFmt: 'General' });
  }
}

const TYPES = ['Person', 'Team', 'Contractor'] as const;
const typeOf = (value: CellValue | undefined) => TYPES.find((t) => t.toLowerCase() === cellText(value ?? null).trim().toLowerCase());
const colorOf = (value: CellValue | undefined) => {
  const text = cellText(value ?? null).trim().toUpperCase();
  return /^#[0-9A-F]{6}$/.test(text) ? text : undefined;
};

/**
 * Resources (§4.4, §4.8): rows stay where they are. Each app resource keeps the row it was read from (renamed or
 * not) and only its changed cells are written; a row whose name the app no longer has (removed, or renamed) loses its
 * Name, Type and Color; resources and assignees the sheet doesn't list yet go below the last row. `summaries`: the major
 * tasks, whose Assigned isn't used (§4.7).
 */
function writeResources(ws: Worksheet, plan: Plan, summaries: ReadonlySet<number>) {
  if (resourcesWithoutName(ws)) return; // a renamed Name header: the reader warned, and the sheet is left as it is
  const cols = headerColumns(ws, RESOURCE_HEADERS);
  let lastCol = lastUsedColumn(ws); // the user's columns may have no heading
  for (const header of RESOURCE_HEADERS) {
    if (cols.has(header)) continue;
    const cell = ws.getCell(1, ++lastCol);
    cell.value = header;
    cell.style = headerStyle(false);
    cols.set(header, lastCol);
  }
  const [nameCol, typeCol, colorCol] = RESOURCE_HEADERS.map((h) => cols.get(h)!) as [number, number, number];
  const app = allResources(plan, summaries);
  const appKeys = new Set(app.map((r) => r.name.toLowerCase()));

  // Rows with a name, by the reader's key (cleanName): a name typed with a double or non-breaking space is listed.
  const named = new Map<number, string>();
  const totalsRow = totalsRowOf(ws, nameCol);
  let last = 1;
  ws.eachRow((row, n) => {
    last = n;
    const cell = row.findCell(nameCol);
    const key = cleanName(cellText(cell?.value ?? null)).toLowerCase();
    if (n > 1 && n !== totalsRow && key !== '' && !underHeader(cell)) named.set(n, key);
  });

  const rowOf = new Map<Resource, number>();
  const taken = new Set<number>();
  const keep = (r: Resource, n: number) => {
    rowOf.set(r, n);
    taken.add(n);
  };
  // A resource read from this sheet keeps its row: rows never move, so the row holds it under a name it had (as read,
  // or as renamed by an earlier save), or nothing (removed by an earlier save, then the removal undone). Only a row
  // that now holds another resource's name is not its own any more.
  for (const r of app) {
    const source = r.source as ResourceSource | undefined;
    if (!source || taken.has(source.row)) continue;
    const key = named.get(source.row);
    if (key === undefined || key === source.key || key === r.name.toLowerCase() || !appKeys.has(key)) keep(r, source.row);
  }
  // Any other resource: the first row not taken that has its name.
  for (const r of app) {
    if (rowOf.has(r)) continue;
    const found = [...named].find(([n, key]) => key === r.name.toLowerCase() && !taken.has(n));
    if (found) keep(r, found[0]);
  }

  for (const [n, key] of named) {
    if (taken.has(n) || appKeys.has(key)) continue; // written below, or a row repeating a listed name
    for (const c of [nameCol, typeCol, colorCol]) ownCell(ws, n, c).value = null;
    named.delete(n);
  }
  const listedInApp = new Set(plan.resources.map((r) => cleanName(r.name).toLowerCase()));
  // Without a color of its own a resource has the one the app shows for its place in the list; one read from the file stays blank.
  const colorFor = (r: Resource) => r.color ?? (r.source ? undefined : RESOURCE_PALETTE[app.indexOf(r) % RESOURCE_PALETTE.length]);
  for (const [r, n] of rowOf) {
    const row = ws.getRow(n);
    if (cleanName(cellText(row.findCell(nameCol)?.value ?? null)) !== r.name) ownCell(ws, n, nameCol).value = r.name;
    if (!listedInApp.has(r.name.toLowerCase())) continue; // only on tasks: the row keeps the color an earlier Save gave it
    if (typeOf(row.findCell(typeCol)?.value) !== r.type) ownCell(ws, n, typeCol).value = r.type ?? null;
    if (colorOf(row.findCell(colorCol)?.value) !== colorFor(r)?.toUpperCase()) ownCell(ws, n, colorCol).value = colorFor(r) ?? null;
  }

  last = Math.max(last, ...rowOf.values()); // an earlier Save may have emptied the row of a resource that an Undo brought back
  for (const r of app) {
    if (rowOf.has(r)) continue;
    const n = ++last;
    ws.getCell(n, nameCol).value = r.name;
    ws.getCell(n, typeCol).value = r.type ?? null;
    ws.getCell(n, colorCol).value = colorFor(r) ?? null;
  }
}

type HolidayHeader = (typeof HOLIDAY_HEADERS)[number];

/**
 * Holidays (§4.5, §4.8): rows stay where they are. A row keeps its date while the app has it, and its Description is
 * written only when it changed; a date the app no longer has is emptied; new dates fill rows whose Date and
 * Description are blank, in date order, then go below the last row. Rows with an unreadable date are left alone.
 */
function writeHolidays(ws: Worksheet, holidays: readonly Holiday[], date1904: boolean) {
  if (holidaysWithoutDate(ws)) return; // the reader couldn't use this sheet (W_HOLIDAYS_NO_HEADER): left as it is
  const cols = headerColumns(ws, HOLIDAY_HEADERS);
  const column = (header: HolidayHeader) => {
    let c = cols.get(header);
    if (c === undefined) {
      c = lastUsedColumn(ws) + 1; // the user's columns may have no heading
      const cell = ws.getCell(1, c);
      cell.value = header;
      cell.style = headerStyle(false);
      cols.set(header, c);
    }
    return c;
  };
  const valueAt = (row: Row | undefined, header: HolidayHeader): CellValue => {
    const c = cols.get(header);
    return (c === undefined ? undefined : row?.findCell(c)?.value) ?? null;
  };

  let last = 1;
  ws.eachRow((_, n) => {
    last = n;
  });
  const wanted = [...holidays];
  const kept = new Set(holidays.map((h) => h.date));
  const totalsRow = totalsRowOf(ws, cols.get('Date'));
  const dates = Array.from({ length: last - 1 }, (_, i) => (i + 2 === totalsRow ? undefined : parseDate(valueAt(ws.findRow(i + 2), 'Date'), date1904).value));
  /** The Date cell of a row, when it holds a formula, and whether nobody has worked that out yet. */
  const formulaAt = (n: number) => {
    const cell = ws.findRow(n)?.findCell(cols.get('Date')!);
    return cell && isFormula(cell.value) ? { cell, waiting: isUncalculated(valueWithResult(cell)) } : undefined;
  };
  // A date counted from the row above (=A2+1) becomes a value once a date goes, so its row keeps its date.
  if (dates.some((date) => date !== undefined && !kept.has(date))) {
    for (let n = 2; n <= last; n++) {
      const formula = formulaAt(n);
      if (formula && !formula.waiting) formula.cell.value = plainValue(formula.cell.value);
    }
  }
  const free: number[] = [];
  for (let n = 2; n <= last; n++) {
    if (n === totalsRow) continue;
    const row = ws.findRow(n);
    const date = dates[n - 2];
    if (date === undefined) {
      if (isBlank(valueAt(row, 'Date')) && isBlank(valueAt(row, 'Description')) && !formulaAt(n)?.waiting) free.push(n);
      continue;
    }
    const i = wanted.findIndex((h) => h.date === date);
    if (i < 0) {
      if (kept.has(date)) continue; // a second row with the same date: the app has the date once
      // A date the app no longer has: its own cells are emptied; the row's other cells stay.
      for (const c of cols.values()) ownCell(ws, n, c).value = null;
      free.push(n);
      continue;
    }
    const holiday = wanted.splice(i, 1)[0]!;
    if (cellText(valueAt(row, 'Description')).trim() !== holiday.description) {
      ownCell(ws, n, column('Description')).value = holiday.description || null;
    }
  }

  for (const holiday of wanted.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
    const n = free.shift() ?? ++last;
    const cell = ownCell(ws, n, column('Date'));
    cell.value = excelDate(holiday.date);
    if (!isDateFormat(cell.numFmt)) cell.style = restyle(cell.style, { numFmt: DATE_FORMAT });
    if (holiday.description !== '') ownCell(ws, n, column('Description')).value = holiday.description;
  }
}

/** App resources, then the tasks' assignees not among them, by first appearance. */
function allResources(plan: Plan, summaries: ReadonlySet<number>): Resource[] {
  const list = plan.resources.map((r) => ({ ...r, name: cleanName(r.name) }));
  const seen = new Set(list.map((r) => r.name.toLowerCase()));
  for (const task of plan.tasks) {
    if (summaries.has(task.id)) continue;
    for (const name of task.assigned) {
      const key = cleanName(name).toLowerCase();
      if (isAssignee(key) && !seen.has(key)) {
        seen.add(key);
        list.push({ name: cleanName(name) });
      }
    }
  }
  return list;
}
