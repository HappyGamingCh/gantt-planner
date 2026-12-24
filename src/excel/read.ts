// Reading a plan workbook (SPEC §4.7, §5.3 steps 1–2). Never throws on cell content: problems become
// issues, and every value that differs from the file becomes a Change. Tasks are read in readTasks.ts, the other
// sheets in readSheets.ts.
import { makeIssue } from '../engine/issues';
import type { Change, ISODate, Issue, Plan } from '../engine/types';
import { mergesOf, openedSheet, type Workbook } from './exceljs';
import { readHolidays, readPlanTime, readProject, readResources, savedBefore } from './readSheets';
import { readTasks, type TasksLayout } from './readTasks';
import { SHEETS, findSheet, resourcesWithoutName } from './schema';

export type { SourceRow } from './readRows';
export { emptyLayout, type TasksLayout } from './readTasks';
export { UNTITLED } from './schema';

export interface ReadResult {
  plan: Plan;
  layout: TasksLayout;
  issues: Issue[];
  changes: Change[];
  /** Merged cells in Tasks that Save splits: asked about before the first Save (§3.5). */
  splits: boolean;
}

/** `today` (local date) fills a blank Status Date and, failing anything better, Project Start. */
export function readPlan(wb: Workbook, today: ISODate): ReadResult {
  const issues: Issue[] = [];
  const changes: Change[] = [];
  const date1904 = wb.properties.date1904 === true; // old Mac workbooks count serial numbers from 1904
  const tasksSheet = findSheet(wb, SHEETS.tasks);
  if (!tasksSheet) {
    const sheets = wb.worksheets.map((ws) => `"${ws.name}"`);
    issues.push(makeIssue('W_NO_TASKS_SHEET', { sheets: sheets.length > 0 ? sheets.join(', ') : 'no sheets' }));
  }
  // An hours plan's tasks carry times and durations in hours (§5.14): its unit comes first.
  const projectSheet = findSheet(wb, SHEETS.project);
  const { time } = readPlanTime(projectSheet);
  const { tasks, layout } = readTasks(tasksSheet, date1904, issues, changes, savedBefore(projectSheet), time?.unit === 'Hours' ? time : undefined);
  const project = readProject(projectSheet, tasks, today, date1904, changes, issues);
  const resourcesSheet = findSheet(wb, SHEETS.resources);
  const resources = readResources(resourcesSheet, issues);
  const unread = resourcesSheet !== undefined && resourcesWithoutName(resourcesSheet); // §4.4: Save adds nobody to it
  const holidays = readHolidays(findSheet(wb, SHEETS.holidays), date1904, issues);
  // §4.8: a merge over rows of tasks is split on Save, and rows a filter hid are shown again.
  const merges = tasksSheet ? mergesOf(tasksSheet).filter((m) => m.bottom >= 2 && m.top <= layout.lastRow) : [];
  if (tasksSheet && merges.length > 0) {
    const list = (cells: readonly string[]) => cells.slice(0, 3).join(', ') + (cells.length > 3 ? ', …' : '');
    const rowOf = (at: string) => Number(at.replace(/\D/g, ''));
    const hidden = (openedSheet(tasksSheet)?.hidden ?? []).filter((at) => rowOf(at) > 1 && rowOf(at) <= layout.lastRow);
    issues.push(makeIssue('W_MERGED_CELLS', { ranges: list(merges.map((m) => m.range)), hidden: hidden.length > 0 ? `. Text hidden under them is removed: ${list(hidden)}` : '' }));
  }
  if (tasksSheet && openedSheet(tasksSheet)?.filtered) {
    layout.filtered = true;
    issues.push(makeIssue('W_EXCEL_FILTER'));
  }
  return { plan: { project, tasks, resources, ...(unread ? { resourcesUnread: true } : {}), holidays }, layout, issues, changes, splits: merges.length > 0 };
}
