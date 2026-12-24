import { beforeEach, describe, expect, it } from 'vitest';
import type { Plan, Task, TimeSettings } from '../../src/engine/types';
import { parseTable } from '../../src/excel/clipboardText';
import { dateOrder } from '../../src/excel/pastedDates';
import { findHeading, guessColumns, readRows } from '../../src/excel/pastedTable';
import { addTask, deleteTasks, editTask } from '../../src/store/edit';
import { pasteContext } from '../../src/store/paste';
import { pasteRows } from '../../src/store/pasteTasks';
import { NO_FILTERS, useStore } from '../../src/store/store';
import { redo, undo } from '../../src/store/undo';
import { makeProject, makeTask } from '../engine/helpers';
import { ids, load, result, small, state, task } from './editHelpers';
import { copy, lines, paste, select, toast } from './pasteHelpers';

// Tasks copied and pasted (SPEC §7.15, §8).

/** 1 › 2, 3 · 4 › 5 · 6, one day each from Mon 2 Nov; 3 follows 2 and 6 follows 5. */
const grouped = (mode: 'Plan' | 'Track' = 'Plan'): Plan => {
  const t = (id: number, level: number, name: string, fields: Partial<Task> = {}) => makeTask(id, { level, name, plannedStart: '2026-11-02', plannedDuration: 1, ...fields });
  return {
    project: makeProject({ mode }),
    tasks: [t(1, 1, 'Pump overhaul'), t(2, 2, 'Replace seal'), t(3, 2, 'Align', { predecessorsText: '2' }), t(4, 1, 'Exchanger'), t(5, 2, 'Clean bundle'), t(6, 1, 'Start up', { predecessorsText: '5' })],
    resources: [],
    holidays: [],
  };
};
const outline = () => state().result!.tasks.map((r) => `${'· '.repeat(r.level - 1)}${r.id} ${task(r.id).name}`);
/** Pastes a table as the Paste dialog does when Enter is pressed at once. */
function pasteTable(text: string) {
  const { plan, file } = state();
  const rows = parseTable(text);
  const ctx = pasteContext(plan!, file, dateOrder(rows.flat(), plan!.project.projectStart).order);
  const heading = findHeading(rows, ctx);
  const read = readRows(rows, heading, guessColumns(rows, heading, ctx), ctx);
  pasteRows(read.rows, { seen: true, leftOut: read.nameless });
}

beforeEach(() => load(small()));

describe('activities copied from Excel (owner request)', () => {
  it('a table opens the Paste dialog and changes nothing yet', () => {
    paste(lines('Activity | Start | Days', 'Leak test | 09-11-26 | 2', 'Dry out | 11-11-26 | 1'), ['task', 2]);
    expect(state().dialog).toEqual({ kind: 'paste', rows: [['Activity', 'Start', 'Days'], ['Leak test', '09-11-26', '2'], ['Dry out', '11-11-26', '1']] });
    expect(ids()).toEqual([1, 2, 3, 4]);
  });

  it('its rows become new tasks below the selected one, in one undo step', () => {
    select(2);
    pasteTable(lines('No. | Activity | Crew | Start | Days | Predecessors', '1 | Leak test | ACME | 09-11-26 | 2 |', '2 | Dry out | | | 1 | 1', '3 | Box up | | | | 1FS+1, 7'));
    expect(ids()).toEqual([1, 2, 5, 6, 7, 3, 4]);
    expect(task(5)).toMatchObject({ name: 'Leak test', plannedStart: '2026-11-09', plannedDuration: 2, progress: 0 });
    expect([task(6).predecessorsText, task(7).predecessorsText]).toEqual(['5', '5FS+1']); // their own new IDs
    expect(result(7).plannedStart).toBe('2026-11-12');
    expect(toast()).toBe('3 tasks added. 1 link left out'); // 7 is nothing in the pasted list, though a task here
    expect(state()).toMatchObject({ selection: [6, 7, 5], anchor: 5, pinned: [5, 6, 7], dialog: null, maxIdEver: 7, drawerId: null });
    expect(state().undo).toHaveLength(1);
    undo();
    expect(ids()).toEqual([1, 2, 3, 4]);
  });

  it('a row without a Start begins as an added task does; with only a Finish it ends on it', () => {
    select(4);
    pasteTable(lines('Activity | Finish | Duration', 'Leak test | 12-11-26 | 3', 'Dry out | 12-11-26 |', 'Vendor on site | 12-11-26 | 0', 'Box up | |'));
    expect(state().result!.tasks.slice(4).map((r) => `${r.plannedStart} ${r.plannedDuration} ${r.plannedFinish}`)).toEqual(['2026-11-10 3 2026-11-12', '2026-11-12 1 2026-11-12', '2026-11-12 0 2026-11-12', '2026-11-02 1 2026-11-02']);
  });

  it('takes the duration from Start to Finish when there is none, and Duration when they disagree', () => {
    pasteTable(lines('Activity | Start | Finish | Days', 'Leak test | 09-11-26 | 11-11-26 |', 'Dry out | 09-11-26 | 20-11-26 | 2'));
    expect(state().result!.tasks.slice(4).map((r) => [r.plannedDuration, r.plannedFinish])).toEqual([[3, '2026-11-11'], [2, '2026-11-10']]);
  });

  it('a pasted outline keeps its major tasks, inside the one it is pasted into', () => {
    load(grouped());
    select(5);
    pasteTable(lines('Item | Description | Days', '1 | Column |', '1.1 | Open manway | 1', '1.2 | Clean trays | 3', '2 | Test | 1'));
    expect(outline()).toEqual(['1 Pump overhaul', '· 2 Replace seal', '· 3 Align', '4 Exchanger', '· 5 Clean bundle', '· 7 Column', '· · 8 Open manway', '· · 9 Clean trays', '· 10 Test', '6 Start up']);
  });

  it('keeps the plan’s own columns, and the plan’s spelling of names', () => {
    load({ ...small(), resources: [{ name: 'ACME' }], tasks: small().tasks.map((t) => (t.id === 1 ? { ...t, extra: { Area: 'North' } } : t)) });
    pasteTable(lines('Activity | Responsible | Area | Weather', 'Leak test | acme; New Crew | 12 | dry', 'Dry out | | South |'));
    expect([task(5), task(6)].map((t) => [t.assigned, t.extra])).toEqual([[['ACME', 'New Crew'], { Area: 12 }], [[], { Area: 'South' }]]);
  });

  it('nothing but dates and numbers is no task', () => {
    paste(lines('09-11-26 | 10-11-26', '11-11-26 | 12-11-26'), ['start', 1]);
    expect(toast()).toBe('No task names in the copied cells. To fill tasks already in the plan, copy one column at a time');
    expect(state().dialog).toBeNull();
  });

  it('refuses an empty clipboard and more than 500 rows', () => {
    for (const text of ['', '\r\n\r\n', '-\t\r\n']) {
      paste(text, ['task', 1]);
      expect(toast()).toBe('Nothing to paste: copy the cells again');
    }
    paste(lines(...Array.from({ length: 501 }, (_, i) => `Task ${i} | 1`)), ['task', 1]);
    expect(toast()).toBe('501 rows: at most 500 can be pasted at once');
    expect(state().dialog).toBeNull();
  });

  it('takes whole rows and columns copied in Excel', () => {
    const wide = (cells: string) => `${cells.replace(/ \| /g, '\t')}${'\t'.repeat(200)}\r\n`;
    paste(wide('Leak test | 2') + wide('Dry out | 1') + '\r\n'.repeat(200_000), ['id', 1]);
    expect(state().dialog).toEqual({ kind: 'paste', rows: [['Leak test', '2'], ['Dry out', '1']] });
  });
});

describe('a list of names', () => {
  it('adds one task per name on a Task cell, the ID, or without an active cell', () => {
    paste(lines('Leak test', '', '901A pump', 'Loop 3-4-26'), ['task', 4]);
    expect(state().plan!.tasks.slice(4).map((t) => t.name)).toEqual(['Leak test', '901A pump', 'Loop 3-4-26']);
    expect(toast()).toBe('3 tasks added');
    paste('Dry out', ['id', 1]);
    expect(ids()).toEqual([1, 8, 2, 3, 4, 5, 6, 7]);
    expect(toast()).toBe('1 task added');
    select();
    paste('Box up', null);
    expect(ids().at(-1)).toBe(9);
  });

  it('drops a heading, says which rows are left out and which names the plan has', () => {
    paste(lines('Activity', 'Task 1', '#REF!', 'Dry out'), ['task', 4]);
    expect(state().plan!.tasks.slice(4).map((t) => t.name)).toEqual(['Task 1', 'Dry out']);
    expect(toast()).toBe('2 tasks added. 1 of these names was already in the plan. 1 row without a name left out');
    paste('dry OUT', ['id', 4]);
    expect(toast()).toBe('1 task added. The plan already had a task with this name');
  });

  it('dates or numbers alone are meant for cells', () => {
    for (const text of [lines('09-11-26', '10-11-26'), '5', '50%', lines('1', '2')]) {
      paste(text, ['id', 1]);
      expect(toast()).toBe('Click the cell to paste into, then press Ctrl+V');
    }
    expect(ids()).toEqual([1, 2, 3, 4]);
  });

  it('one name on a Task cell renames that task', () => {
    select(1, 2);
    paste('Leak  test', ['task', 2]);
    expect(ids().map((id) => task(id).name)).toEqual(['Task 1', 'Leak test', 'Task 3', 'Task 4']);
    expect(toast()).toBe('“Task 2” renamed to “Leak test”');
  });
});

describe('a new, empty task is filled in', () => {
  it('by the first pasted row, which keeps its ID', () => {
    select(2);
    addTask();
    expect(ids()).toEqual([1, 2, 5, 3, 4]);
    paste(lines('Leak test', 'Dry out'), ['task', 5]);
    expect(ids()).toEqual([1, 2, 5, 6, 3, 4]);
    expect([task(5).name, task(6).name]).toEqual(['Leak test', 'Dry out']);
    undo();
    expect(task(5).name).toBe('New task');
  });

  it('not once it has a value of its own, a link to it, or a copy of it is pasted', () => {
    addTask(); // 5, at the end
    editTask(5, 'remarks', 'Ask the vendor');
    paste(lines('Leak test', 'Dry out'), ['task', 5]);
    expect(ids()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    load(small());
    addTask();
    editTask(1, 'predecessorsText', '5');
    paste(lines('Leak test', 'Dry out'), ['task', 5]);
    expect(ids()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    load(small());
    addTask();
    paste(copy(['id', 5]), ['id', 5]);
    expect(ids()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('is the only task of a new plan', () => {
    load({ ...small(), tasks: [makeTask(1, { name: 'New task', plannedDuration: 1 })] });
    select();
    paste(lines('Leak test', 'Dry out'), null);
    expect(ids().map((id) => task(id).name)).toEqual(['Leak test', 'Dry out']);
  });

  it('in Track mode only when it was added this session', () => {
    load({ ...small('Track'), tasks: [...small().tasks, makeTask(5, { name: 'New task', plannedStart: '2026-11-02', plannedDuration: 1 })] });
    paste(lines('Leak test', 'Dry out'), ['task', 5]);
    expect(ids()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
});

describe('tasks copied in the plan', () => {
  it('are pasted at once, with new IDs, their links following the copies', () => {
    select(1, 2, 3);
    const text = copy(['id', 3]);
    expect(toast()).toBe('3 tasks copied');
    paste(text, ['id', 3]);
    expect(state().dialog).toBeNull();
    expect(ids()).toEqual([1, 2, 3, 5, 6, 7, 4]);
    expect([5, 6, 7].map((id) => task(id).predecessorsText)).toEqual(['', '5', '6']);
    expect([5, 6, 7].map((id) => result(id).plannedStart)).toEqual([1, 2, 3].map((id) => result(id).plannedStart));
    expect(toast()).toBe('3 tasks added');
    paste(text, ['id', 4]); // again, elsewhere
    expect(ids()).toEqual([1, 2, 3, 5, 6, 7, 4, 8, 9, 10]);
  });

  it('keep a link to a task that wasn’t copied, and lose one to a task that is gone', () => {
    select(2, 3);
    const text = copy(['id', 3]);
    paste(text, ['id', 3]);
    expect([5, 6].map((id) => task(id).predecessorsText)).toEqual(['1', '5']);
    deleteTasks([1], true);
    paste(text, ['id', 4]);
    expect([7, 8].map((id) => task(id).predecessorsText)).toEqual(['', '7']);
    expect(toast()).toBe('2 tasks added. 1 link to other tasks left out');
  });

  it('never bring progress, actual dates or Scope', () => {
    load({ ...small('Track'), tasks: [makeTask(1, { plannedStart: '2026-11-16', plannedDuration: 2, plannedFinish: '2026-11-17', progress: 50, actualStart: '2026-11-12', scope: 'Addition', assigned: ['ACME'], remarks: 'Permit', extra: { Area: 'North' } })] });
    paste(copy(['id', 1]), ['id', 1]);
    expect(task(2)).toMatchObject({ name: 'Task 1', assigned: ['ACME'], remarks: 'Permit', extra: { Area: 'North' }, plannedStart: '2026-11-16', plannedDuration: 2, progress: 0, isNewThisSession: true });
    expect(task(2)).not.toHaveProperty('actualStart');
    expect(task(2)).not.toHaveProperty('scope');
    expect(task(2).extra).not.toBe(task(1).extra);
    expect(toast()).toBe('1 task added, without progress and actual dates');
  });

  it('Track mode: they move together to the first day after the status date', () => {
    load({ ...small('Track'), project: makeProject({ mode: 'Track', workingDays: [1, 2, 3, 4, 5] }) }); // status date Fri 13 Nov
    select(1, 2, 4);
    paste(copy(['id', 4]), ['id', 4]);
    // 1 (2 Nov, 5d) and 2 (9 Nov, 2d) keep their distance: 5 working days.
    expect([5, 6, 7].map((id) => result(id).plannedStart)).toEqual(['2026-11-16', '2026-11-23', '2026-11-16']);
    expect(toast()).toBe('3 tasks added. They start from 16 Nov 26, after the status date');
  });

  it('Track mode: a link to older work that would start a copy in the past is left out', () => {
    load(small('Track'));
    select(2);
    paste(copy(['id', 2]), ['id', 4]);
    expect(task(5).predecessorsText).toBe('');
    expect(result(5).plannedStart).toBe('2026-11-14');
    expect(toast()).toBe('1 task added. It starts from 14 Nov 26, after the status date. 1 link to other tasks left out');
  });

  it('a group goes after itself, not into itself', () => {
    load(grouped());
    select(1, 2, 3);
    paste(copy(['id', 3]), ['id', 3]);
    expect(outline()).toEqual(['1 Pump overhaul', '· 2 Replace seal', '· 3 Align', '7 Pump overhaul', '· 8 Replace seal', '· 9 Align', '4 Exchanger', '· 5 Clean bundle', '6 Start up']);
    expect(task(9).predecessorsText).toBe('8');
  });

  it('a collapsed major task brings its tasks', () => {
    load(grouped());
    useStore.setState({ collapsed: [1] });
    select(1);
    const text = copy(['id', 1]);
    expect(toast()).toBe('3 tasks copied');
    paste(text, ['id', 1]);
    expect(outline().slice(0, 6)).toEqual(['1 Pump overhaul', '· 2 Replace seal', '· 3 Align', '7 Pump overhaul', '· 8 Replace seal', '· 9 Align']);
  });

  it('go through the dialog again once the clipboard, the IDs or the unit changed', () => {
    select(1, 2);
    const text = copy(['id', 2]);
    paste(text.replace('Task 2', 'Task two'), ['id', 2]);
    expect(state().dialog?.kind).toBe('paste');
    useStore.setState({ dialog: null });
    paste(text.replace(/\r\n/g, '\n'), ['id', 2]); // the browser's line ends don't matter
    expect(state().dialog).toBeNull();
    copy(['start', 1]);
    expect(state().copied).toBeNull();
  });

  it('stay shown under a search, selected, with the drawer left alone', () => {
    useStore.setState({ filters: { ...NO_FILTERS, text: 'task 4' }, drawerId: 4 });
    select(4);
    paste(copy(['id', 4]), ['id', 4]);
    expect(state()).toMatchObject({ selection: [5], pinned: [5], drawerId: 4 });
    undo();
    redo();
    expect(ids()).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('an hours plan', () => {
  const H8: TimeSettings = { unit: 'Hours', hoursPerDay: 8, workStart: 480, breakStart: 720, breakEnd: 780 };
  const hours = (): Plan => ({ project: makeProject({ time: H8 }), tasks: [makeTask(1, { plannedStart: '2026-11-02', plannedStartTime: 780, plannedDuration: 6 }), makeTask(2, { plannedDuration: 4, predecessorsText: '1' })], resources: [], holidays: [] });

  it('copies keep their times', () => {
    load(hours());
    select(1, 2);
    paste(copy(['id', 2]), ['id', 2]);
    expect(result(3)).toMatchObject({ plannedStart: '2026-11-02', plannedStartTime: 780, plannedDuration: 6, plannedFinish: '2026-11-03', plannedFinishTime: 600 });
    expect(result(4)).toMatchObject({ plannedStart: '2026-11-03', plannedStartTime: 600 });
  });

  it('a table’s hours and days are read by their unit', () => {
    load(hours());
    select(2);
    pasteTable(lines('Activity | Start | Duration', 'Leak test | 03-11-26 10:00 | 2 days', 'Dry out | 03-11-26 | 3'));
    expect(result(3)).toMatchObject({ plannedStart: '2026-11-03', plannedStartTime: 600, plannedDuration: 16 });
    expect(result(4)).toMatchObject({ plannedStart: '2026-11-03', plannedStartTime: 480, plannedDuration: 3 });
  });

  it('a finish at noon ends the morning', () => {
    load(hours());
    pasteTable(lines('Activity | Finish | Duration', 'Leak test | 03-11-26 12:00 | 2', 'Dry out | 03-11-26 | 2'));
    expect(result(3)).toMatchObject({ plannedStart: '2026-11-03', plannedStartTime: 600, plannedFinishTime: 720 });
    expect(result(4)).toMatchObject({ plannedStartTime: 900, plannedFinishTime: 1020 });
  });

  it('hours copied here can’t become days in a days plan', () => {
    load(hours());
    select(1, 2);
    const text = copy(['id', 2]);
    load(small());
    pasteTable(text);
    expect([task(5).plannedDuration, task(6).plannedDuration]).toEqual([2, 1]); // from its dates: 2 to 3 Nov
  });
});
