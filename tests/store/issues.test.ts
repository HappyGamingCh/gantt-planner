import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { toArrayBuffer } from '../../scripts/fixtures';
import { makeIssue } from '../../src/engine/issues';
import type { Issue } from '../../src/engine/types';
import { loadWorkbook, newWorkbook, workbookBytes } from '../../src/excel/exceljs';
import { emptyLayout } from '../../src/excel/read';
import { deleteTasks, editTask, moveSelected, renumber, setScope } from '../../src/store/edit';
import { reload, save, saveAnyway } from '../../src/store/files';
import { indentSelected, outdentSelected } from '../../src/store/outline';
import { changesUnsaved, problems } from '../../src/store/selectors';
import { applySettings, resourceDrafts, sortedHolidays, type SettingsDraft } from '../../src/store/settings';
import { CLOSED, useStore } from '../../src/store/store';
import { redo, undo } from '../../src/store/undo';
import { severityText } from '../../src/ui/issues/useProblems';
import { findSheet } from '../../src/excel/schema';
import { read, taskCell, templateWith } from '../excel/helpers';

// The Problems list (SPEC §7.11): reader problems stay only while they apply; the badge and the tab count the same.
const state = () => useStore.getState();
const shown = () => problems(state());
const find = (code: Issue['code']) => [...shown().list, ...shown().notes].find((i) => i.code === code);
/** What the reader finds in the file as the last Save left it. */
const savedCodes = async () => {
  const file = await state().file!.handle!.getFile();
  return read(await loadWorkbook(await file.arrayBuffer())).issues.map((i) => i.code);
};

/** A file handle over `bytes`, as the File System Access API gives one: Open reads it, Save writes into it (§3.5). */
function handleOver(name: string, bytes: ArrayBuffer): FileSystemFileHandle {
  let data = bytes;
  let lastModified = 100;
  const handle = {
    name,
    getFile: async () => new File([data], name, { lastModified }),
    createWritable: async () => ({
      write: async (written: Uint8Array<ArrayBuffer>) => {
        data = toArrayBuffer(written);
      },
      close: async () => {
        lastModified += 1;
      },
      abort: async () => undefined,
    }),
    queryPermission: async () => 'granted' as const,
  };
  return handle as unknown as FileSystemFileHandle;
}

/** Opens a workbook through the app's own open path (Reload uses it). */
async function open(name: string, bytes: ArrayBuffer) {
  useStore.setState({ ...CLOSED, file: { name, handle: handleOver(name, bytes), workbook: newWorkbook(), layout: emptyLayout(), splits: false } });
  await reload();
  expect(state().plan).not.toBeNull();
}

const fixture = (name: string) => toArrayBuffer(readFileSync(join(import.meta.dirname, '../fixtures', name)));

describe('problems — counts (§7.4, §7.11)', () => {
  beforeEach(() => open('messy.xlsx', fixture('messy.xlsx')));

  it('the badge and the Problems tab count errors and warnings; information is listed apart as notes', () => {
    const { list, notes } = shown();
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((i) => i.severity !== 'info')).toBe(true);
    expect(list.findIndex((i) => i.severity === 'warning')).toBe(list.filter((i) => i.severity === 'error').length); // errors first
    expect(notes.map((i) => i.code)).toContain('W_FORMULA');
    expect(notes.every((i) => i.severity === 'info')).toBe(true);
    // The load report counts the same problems.
    const errors = list.filter((i) => i.severity === 'error').length;
    expect(state().toast?.message).toContain(`${list.length - errors} warnings · ${errors} errors`);
  });

  it('the badge names the severities in words', () => {
    expect(severityText([makeIssue('E_CYCLE', { ids: '1, 2' }), makeIssue('W_NO_DURATION', { id: 3 }), makeIssue('W_100_NO_AF', { id: 4 })])).toBe(
      '1 error, 2 warnings',
    );
    expect(severityText([makeIssue('W_NO_DURATION', { id: 3 })])).toBe('1 warning');
  });
});

describe('problems the reader found stay only while they apply (§17)', () => {
  beforeEach(() => open('messy.xlsx', fixture('messy.xlsx')));

  it('the reader names the field it could not parse', () => {
    expect(find('W_BAD_DATE')).toMatchObject({ taskId: 17, field: 'actualStart' });
    expect(find('W_BAD_NUMBER')).toMatchObject({ taskId: 19, field: 'plannedDuration' });
  });

  it('go with their task when it is deleted; undo brings them back', () => {
    expect(find('W_UNTITLED')).toMatchObject({ taskId: 29 });
    deleteTasks([29], true);
    expect(find('W_UNTITLED')).toBeUndefined();
    undo();
    expect(find('W_UNTITLED')).toMatchObject({ taskId: 29 });
    redo();
    expect(find('W_UNTITLED')).toBeUndefined();
  });

  it('go when the user gives the field a value or names the task', () => {
    editTask(17, 'actualStart', '2026-09-28');
    expect(find('W_BAD_DATE')).toBeUndefined();
    editTask(29, 'name', 'Scaffold permit');
    expect(find('W_UNTITLED')).toBeUndefined();
    undo();
    expect(find('W_UNTITLED')).toBeDefined();
  });

  it('after Save: the duplicate ID, the untitled row and the formulas are fixed in the file; text the file keeps stays', async () => {
    expect(find('E_DUP_ID')).toBeDefined();
    expect(find('W_FORMULA')).toBeDefined();
    await save();
    expect(state().savedAt).not.toBeNull();
    expect(find('E_DUP_ID')).toBeUndefined();
    expect(find('W_UNTITLED')).toBeUndefined(); // saved as "(Untitled)"
    expect(find('W_FORMULA')).toBeUndefined(); // saved as values
    expect(find('W_BAD_DATE')).toMatchObject({ taskId: 17 }); // "next week" is written back
    expect(find('W_BAD_HOLIDAY')).toBeDefined(); // the app doesn't write Holidays
    expect(changesUnsaved(state())).toBe(false); // the file chip stops linking to Changes
  });
});

describe('reader problems follow their task (§17)', () => {
  it('Renumber: the message and the jump use the new ID; undo puts them back; a duplicate ID goes', async () => {
    const wb = templateWith([
      { ID: 5, Task: 'A', 'Actual Start': 'soon' },
      { ID: 2, Task: 'B' },
      { ID: 2, Task: 'C' },
    ]);
    await open('renumber.xlsx', toArrayBuffer(await workbookBytes(wb)));
    expect(find('W_BAD_DATE')).toMatchObject({ taskId: 5, message: 'Task 5: "soon" in Actual Start is not a date' });
    expect(find('E_DUP_ID')).toMatchObject({ taskId: 6 });
    renumber();
    expect(state().plan!.tasks.map((t) => [t.id, t.name])).toEqual([
      [1, 'A'],
      [2, 'B'],
      [3, 'C'],
    ]);
    expect(find('W_BAD_DATE')).toMatchObject({ taskId: 1, message: 'Task 1: "soon" in Actual Start is not a date' });
    expect(find('E_DUP_ID')).toBeUndefined();
    undo();
    expect(find('W_BAD_DATE')).toMatchObject({ taskId: 5, message: 'Task 5: "soon" in Actual Start is not a date' });
    expect(find('E_DUP_ID')).toMatchObject({ taskId: 6 });
  });

  it('Predecessors Excel made a number: listed while Save writes the cell back; retyped, it goes and the file agrees', async () => {
    const wb = templateWith([
      { ID: 1, Task: 'A' },
      { ID: 2, Task: 'B', Predecessors: 5120 },
    ]);
    taskCell(wb, 3, 'predecessors').numFmt = '#,##0'; // "5,120" typed in a General cell
    await open('pred.xlsx', toArrayBuffer(await workbookBytes(wb)));
    expect(find('W_PRED_NOT_TEXT')).toMatchObject({ taskId: 2 });
    await save(); // the number is written back as it is
    expect(find('W_PRED_NOT_TEXT')).toMatchObject({ taskId: 2 });
    expect(await savedCodes()).toContain('W_PRED_NOT_TEXT');
    editTask(2, 'predecessorsText', '1');
    expect(find('W_PRED_NOT_TEXT')).toBeUndefined();
    undo();
    expect(find('W_PRED_NOT_TEXT')).toMatchObject({ taskId: 2 });
    redo();
    await save();
    expect(find('W_PRED_NOT_TEXT')).toBeUndefined();
    expect(await savedCodes()).not.toContain('W_PRED_NOT_TEXT');
  });

  it('a bad Planned Finish (always recalculated) is listed until Save overwrites it', async () => {
    const wb = templateWith([{ ID: 1, Task: 'A', 'Planned Start': new Date(Date.UTC(2026, 10, 2)), 'Planned Duration': 2, 'Planned Finish': 'TBC' }]);
    await open('finish.xlsx', toArrayBuffer(await workbookBytes(wb)));
    expect(find('W_BAD_DATE')).toMatchObject({ taskId: 1, field: 'plannedFinish' });
    await save();
    expect(find('W_BAD_DATE')).toBeUndefined();
  });
});

describe('durations the app made up (§5.11)', () => {
  const missing = () => shown().list.filter((i) => i.code === 'W_NO_DURATION').map((i) => i.message);

  it('stay listed after another edit, until one is entered or the file is saved', async () => {
    const wb = templateWith([{ ID: 1, Task: 'A' }, { ID: 2, Task: 'B' }, { ID: 3, Task: 'C', 'Planned Duration': 2 }]);
    await open('blank.xlsx', toArrayBuffer(await workbookBytes(wb)));
    editTask(3, 'remarks', 'Checked');
    expect(missing()).toEqual(['Task 1: no duration, set to 1 day', 'Task 2: no duration, set to 1 day']);
    editTask(1, 'plannedDuration', 3);
    expect(missing()).toEqual(['Task 2: no duration, set to 1 day']);
    editTask(2, 'plannedFinish', state().result!.tasks[1]!.plannedFinish); // the finish it has: the user's now
    expect(missing()).toEqual([]);
    undo();
    undo();
    expect(missing()).toHaveLength(2);
    await save(); // the file has the durations shown
    expect(missing()).toEqual([]);
    expect(await savedCodes()).not.toContain('W_NO_DURATION');
  });

  it('made up after a save, they are listed until the next one: a heading that becomes a task', async () => {
    const wb = templateWith([{ ID: 1, Level: 1, Task: 'Pump P-1' }, { ID: 2, Level: 2, Task: 'Isolate', 'Planned Start': new Date(Date.UTC(2026, 10, 2)), 'Planned Duration': 3 }]);
    await open('heading.xlsx', toArrayBuffer(await workbookBytes(wb)));
    await save();
    useStore.setState({ selection: [2] });
    outdentSelected();
    expect(missing()).toEqual(['Task 1: no duration, set to 1 day']);
    await save();
    expect(missing()).toEqual([]);
    undo(); // the heading again
    redo();
    expect(missing()).toEqual([]); // the file has it since the last save
    useStore.setState({ selection: [2] });
    moveSelected(-1);
    renumber(); // the heading is task 2 now
    expect(state().plan!.tasks.map((t) => t.name)).toEqual(['Isolate', 'Pump P-1']);
    expect(missing()).toEqual([]);
  });
});

describe('a progress outside 0–100, which counts as the nearer end (§5.11)', () => {
  it('is listed until the file is saved, which writes that value', async () => {
    const wb = templateWith([{ ID: 1, Task: 'A', 'Planned Duration': 2, 'Progress (%)': 150 }, { ID: 2, Task: 'B', 'Planned Duration': 2, 'Progress (%)': 40 }]);
    await open('progress.xlsx', toArrayBuffer(await workbookBytes(wb)));
    editTask(2, 'progress', 50);
    expect(find('W_PROGRESS_CLAMPED')).toMatchObject({ taskId: 1 });
    await save();
    expect(find('W_PROGRESS_CLAMPED')).toBeUndefined();
    expect(await savedCodes()).toEqual([]);
    editTask(2, 'progress', 60);
    expect(find('W_PROGRESS_CLAMPED')).toBeUndefined();
  });
});

describe('reader problems the app has answered (§17)', () => {
  const settings = (fields: Partial<SettingsDraft>) => {
    const { project, holidays } = state().plan!;
    const drafts = resourceDrafts(state().plan!);
    return applySettings({
      name: project.name,
      owner: project.owner,
      projectStart: project.projectStart,
      moveRoots: false,
      workingDays: project.workingDays ?? [0, 1, 2, 3, 4, 5, 6],
      holidays: sortedHolidays(holidays),
      initialResources: drafts,
      resources: drafts,
      ...(project.time ? { time: project.time } : {}),
      ...fields,
    });
  };

  it('a Scope chosen, Original too, and a Level the app set', async () => {
    const wb = templateWith([
      { ID: 1, Task: 'A', 'Planned Duration': 1, Scope: 'extra work' },
      { ID: 2, Task: 'B', 'Planned Duration': 1, Scope: 'maybe' },
      { ID: 3, Task: 'C', 'Planned Duration': 1, Level: 'two' },
    ]);
    await open('text.xlsx', toArrayBuffer(await workbookBytes(wb)));
    setScope(1, 'Addition');
    expect(find('W_BAD_SCOPE')).toMatchObject({ taskId: 2 });
    setScope(2, undefined);
    expect(find('W_BAD_SCOPE')).toBeUndefined();
    expect(find('W_BAD_NUMBER')).toMatchObject({ taskId: 3, field: 'level' });
    useStore.setState({ selection: [3] });
    indentSelected();
    expect(find('W_BAD_NUMBER')).toBeUndefined();
    await save();
    expect(await savedCodes()).toEqual([]);
  });

  it('Working Days and the hours fields set in Settings; other changes there leave their text and its warning', async () => {
    const wb = templateWith([{ ID: 1, Task: 'A', 'Planned Duration': 1 }]);
    const project = findSheet(wb, 'Project')!;
    project.eachRow((row) => {
      if (row.getCell(1).value === 'Working Days') row.getCell(2).value = 'most days';
    });
    project.addRow(['Duration Unit', 'Hours']);
    project.addRow(['Break', 'lunch']);
    await open('days.xlsx', toArrayBuffer(await workbookBytes(wb)));
    settings({ owner: 'Planning' });
    expect([find('W_BAD_WORKING_DAYS'), find('W_BAD_HOURS')]).toEqual([expect.anything(), expect.anything()]);
    settings({ workingDays: [1, 2, 3, 4, 5] });
    expect(find('W_BAD_WORKING_DAYS')).toBeUndefined();
    expect(find('W_BAD_HOURS')).toBeDefined();
    settings({ time: { ...state().plan!.project.time!, breakStart: 720, breakEnd: 780 } });
    expect(find('W_BAD_HOURS')).toBeUndefined();
    await save();
    expect(await savedCodes()).toEqual([]);
  });

  it('the hours fields that can’t be read are listed while the plan is in hours: the unit switched in Settings brings them and takes them away (§4.7)', async () => {
    const wb = templateWith([{ ID: 1, Task: 'A', 'Planned Duration': 1 }]);
    const project = findSheet(wb, 'Project')!;
    for (const row of [['Duration Unit', 'Days'], ['Hours per Day', 'eight'], ['Work Starts', '8 am'], ['Break', 'noon']]) project.addRow(row);
    await open('units.xlsx', toArrayBuffer(await workbookBytes(wb)));
    const unread = () => shown().list.filter((i) => i.code === 'W_BAD_HOURS').map((i) => /"([^"]*)"/.exec(i.message)![1]);
    expect(unread()).toEqual([]);
    settings({ time: { unit: 'Hours', hoursPerDay: 8, workStart: 480 } });
    expect(unread()).toEqual(['eight', '8 am', 'noon']);
    settings({ time: { ...state().plan!.project.time!, unit: 'Days' } });
    expect(unread()).toEqual([]);
  });

  it('the value the app uses already, set in Settings, is an answer too: field by field, and Save writes it', async () => {
    const wb = templateWith([{ ID: 1, Task: 'A', 'Planned Duration': 1 }]);
    const project = findSheet(wb, 'Project')!;
    project.eachRow((row) => {
      if (row.getCell(1).value === 'Working Days') row.getCell(2).value = '7 days a week';
    });
    for (const row of [['Duration Unit', 'Hours'], ['Hours per Day', 'eight'], ['Work Starts', 8]]) project.addRow(row);
    await open('answers.xlsx', toArrayBuffer(await workbookBytes(wb)));
    const unread = () => shown().list.filter((i) => /^W_BAD_(HOURS|WORKING)/.test(i.code)).map((i) => /"([^"]*)"/.exec(i.message)![1]);
    const file = async () => {
      const sheet = findSheet(await loadWorkbook(await (await state().file!.handle!.getFile()).arrayBuffer()), 'Project')!;
      return ['Working Days', 'Hours per Day', 'Work Starts'].map((field) => sheet.getCell(sheet.getColumn(1).values.indexOf(field), 2).value);
    };
    expect(unread()).toEqual(['7 days a week', 'eight', '8']);
    settings({ set: new Set(['workStart']) });
    expect(unread()).toEqual(['7 days a week', 'eight']);
    await save();
    expect(await file()).toEqual(['7 days a week', 'eight', '08:00']);
    settings({ set: new Set(['workingDays', 'hoursPerDay']) });
    expect(unread()).toEqual([]);
    await save();
    expect(await file()).toEqual(['Mon, Tue, Wed, Thu, Fri, Sat, Sun', 8, '08:00']);
    expect(await savedCodes()).toEqual([]);
  });
});

describe('merged cells, which Save splits (§3.5)', () => {
  it('the warning goes once the user saves anyway; a file with a chart is saved without a question', async () => {
    const wb = templateWith([1, 2].map((id) => ({ ID: id, Task: `T${id}`, Assigned: 'ACME', 'Planned Duration': 1 })));
    findSheet(wb, 'Tasks')!.mergeCells('D2:D3');
    await open('merged.xlsx', toArrayBuffer(await workbookBytes(wb)));
    expect(find('W_MERGED_CELLS')).toBeDefined();
    await save();
    expect(state().dialog?.kind).toBe('splits');
    expect(find('W_MERGED_CELLS')).toBeDefined();
    await saveAnyway();
    expect(state().savedAt).not.toBeNull();
    expect(find('W_MERGED_CELLS')).toBeUndefined();

    await open('excel-chart.xlsx', fixture('excel-chart.xlsx'));
    expect(problems(state())).toEqual({ list: [], notes: [] });
    await save();
    expect([state().dialog, state().savedAt === null]).toEqual([null, false]);
  });
});
