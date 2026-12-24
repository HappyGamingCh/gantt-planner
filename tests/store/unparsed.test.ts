// Planned text Excel had that the app couldn't read survives the values the app derives after every edit (SPEC §4.8).
import { beforeEach, describe, expect, it } from 'vitest';
import { toArrayBuffer } from '../../scripts/fixtures';
import { loadWorkbook } from '../../src/excel/exceljs';
import { readPlan } from '../../src/excel/read';
import { editTask, setMode, setStatusDate } from '../../src/store/edit';
import { build } from '../../src/store/files';
import { problems } from '../../src/store/selectors';
import { applySettings, resourceDrafts } from '../../src/store/settings';
import { useStore } from '../../src/store/store';
import { undo } from '../../src/store/undo';
import { reload, taskCell, templateWith } from '../excel/helpers';
import { load, result, state, task } from './editHelpers';

const TODAY = '2026-10-30';

/** Plan mode: Planned Duration "สองวัน" on task 1, Planned Start "TBC" on task 2, task 3 untouched. */
beforeEach(async () => {
  const wb = await reload(
    templateWith([
      { ID: 1, Task: 'Erect scaffold', 'Planned Duration': 'สองวัน' },
      { ID: 2, Task: 'Open manhole', 'Planned Start': 'TBC', 'Planned Duration': 1 },
      { ID: 3, Task: 'Inspect', 'Planned Duration': 2 },
    ]),
  );
  const read = readPlan(wb, TODAY);
  load(read.plan);
  useStore.setState({ file: { name: 'plan.xlsx', workbook: wb, layout: read.layout, splits: false } });
});

/** Save, reopen: what the cells hold. */
async function saved() {
  const wb = await loadWorkbook(toArrayBuffer(await build()));
  return { duration: taskCell(wb, 2, 'plannedDuration').value, start: taskCell(wb, 3, 'plannedStart').value };
}

describe('unparsed planned text', () => {
  it('is kept after an edit of another task, a status date change or a switch to Track', async () => {
    editTask(3, 'name', 'Inspect coil');
    setStatusDate('2026-11-06');
    expect(task(1).plannedDuration).toBeDefined(); // settle() stored the derived value…
    expect(await saved()).toEqual({ duration: 'สองวัน', start: 'TBC' }); // …but Save keeps the text
    setMode('Track');
    expect(await saved()).toEqual({ duration: 'สองวัน', start: 'TBC' });
  });

  it('is replaced by a value the user sets: the cell, Planned Finish, a bar drag', async () => {
    editTask(1, 'plannedFinish', '2026-11-04');
    expect(task(1).unparsed).toBeUndefined();
    editTask(2, 'plannedStart', '2026-11-05'); // a drag or a typed date
    const cells = await saved();
    expect(typeof cells.duration).toBe('number');
    expect(cells.start).toEqual(new Date(Date.UTC(2026, 10, 5)));
  });

  it('a duration in hours is read once Settings counts in hours: screen, Problems and file agree (§4.7)', async () => {
    const wb = await reload(templateWith([{ ID: 1, Task: 'Isolate', 'Planned Duration': '4h' }, { ID: 2, Task: 'Leak test', Predecessors: '1', 'Planned Duration': '6h' }, { ID: 3, Task: 'Box up', 'Planned Duration': '1 wk' }]));
    const read = readPlan(wb, TODAY);
    load(read.plan);
    useStore.setState({ file: { name: 'plan.xlsx', workbook: wb, layout: read.layout, splits: false }, readIssues: read.issues.map((i) => ({ ...i, at: { row: read.plan.tasks.find((t) => t.id === i.taskId)?.source, id: i.taskId!, predecessors: '' } })) });
    const unread = () => problems(state()).list.filter((i) => i.code === 'W_BAD_NUMBER').map((i) => i.taskId);
    expect(unread()).toEqual([1, 2, 3]);
    const { project } = state().plan!;
    const drafts = resourceDrafts(state().plan!);
    applySettings({ ...project, moveRoots: false, workingDays: [0, 1, 2, 3, 4, 5, 6], holidays: [], initialResources: drafts, resources: drafts, time: { unit: 'Hours', hoursPerDay: 8, workStart: 480 } });
    expect([1, 2, 3].map((id) => [result(id).plannedDuration, result(id).plannedFinish, result(id).plannedFinishTime])).toEqual([[4, '2026-10-30', 720], [6, '2026-10-31', 600], [8, '2026-10-30', 960]]);
    expect(unread()).toEqual([3]);
    expect(problems(state()).list.filter((i) => i.code === 'W_NO_DURATION').map((i) => i.taskId)).toEqual([3]);
    expect(state().changes.filter((c) => c.reason === 'Read as hours').map((c) => [c.taskId, c.from, c.to])).toEqual([[1, '4h', 4], [2, '6h', 6]]);
    const again = await loadWorkbook(toArrayBuffer(await build()));
    expect([2, 3, 4].map((row) => taskCell(again, row, 'plannedDuration').value)).toEqual([4, 6, '1 wk']);
    expect(readPlan(again, TODAY).plan.tasks.map((t) => t.plannedDuration)).toEqual([4, 6, undefined]);
    undo();
    expect([unread(), result(1).plannedDuration]).toEqual([[1, 2, 3], 1]);
  });
});
