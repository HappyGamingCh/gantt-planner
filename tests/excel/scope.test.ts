// The Scope column (SPEC §4.3, §4.7, §4.8, §5.13): read, written, kept, added only when a task has a Scope.
import { describe, expect, it } from 'vitest';
import { computePlan } from '../../src/engine/compute';
import { validationsOf, workbookBytes } from '../../src/excel/exceljs';
import { readTasksHeader, TASK_COLUMNS } from '../../src/excel/schema';
import { parseScope } from '../../src/excel/scope';
import { createTemplate } from '../../src/excel/template';
import { bareTasks, raw, read, save, taskCell, tasksSheet, templateWith } from './helpers';

describe('reading Scope — §4.7', () => {
  it('reads Cancelled, Addition and their other words; other text is kept and reported', () => {
    expect(['Cancelled', ' cancel ', 'CANCELED', 'ยกเลิก'].map(parseScope)).toEqual(['Cancelled', 'Cancelled', 'Cancelled', 'Cancelled']);
    expect(['Addition', 'added', 'Add-on', 'เพิ่ม', 'งานเพิ่ม'].map(parseScope)).toEqual(['Addition', 'Addition', 'Addition', 'Addition', 'Addition']);
    expect(parseScope('  ')).toBeUndefined();
    expect(parseScope('Mechanical')).toBe('bad');
    expect(['Constructor', '__proto__'].map(parseScope)).toEqual(['bad', 'bad']); // words every object has
  });

  it('a task gets its Scope; another word is rewritten; unreadable text is a warning and stays', async () => {
    const wb = templateWith([
      { ID: 1, Task: 'A', 'Planned Duration': 1, Scope: 'Cancelled' },
      { ID: 2, Task: 'B', 'Planned Duration': 1, Scope: 'ยกเลิก' },
      { ID: 3, Task: 'C', 'Planned Duration': 1, Scope: 'maybe' },
      { ID: 4, Task: 'D', 'Planned Duration': 1 },
    ]);
    const r = read(wb);
    expect(r.plan.tasks.map((t) => t.scope)).toEqual(['Cancelled', 'Cancelled', undefined, undefined]);
    expect(r.changes).toContainEqual(expect.objectContaining({ taskId: 2, field: 'Scope', from: 'ยกเลิก', to: 'Cancelled', kind: 'corrected', reason: 'Written as Cancelled' }));
    expect(r.issues).toContainEqual(expect.objectContaining({ code: 'W_BAD_SCOPE', taskId: 3, field: 'scope', message: 'Task 3: "maybe" in Scope is not Cancelled or Addition' }));
    expect(r.plan.tasks[2]!.unparsed).toEqual(['scope']);

    const saved = await save(wb);
    expect([2, 3, 4].map((row) => taskCell(saved, row, 'scope').value)).toEqual(['Cancelled', 'Cancelled', 'maybe']);
    expect(taskCell(saved, 5, 'scope').value).toBeNull();
  });

  it('a file without the column has no Scope, reports nothing and isn’t missing a column', () => {
    // Every input column but Scope (and the optional Level), and a user column: nothing is missing.
    const headers = TASK_COLUMNS.filter((c) => !c.calc && c.field !== 'scope' && c.field !== 'level').map((c) => c.header);
    const wb = bareTasks([...headers, 'Area'], [[1, 'A', ...headers.slice(2).map(() => null), 'North']]);
    const r = read(wb);
    expect(r.plan.tasks[0]!.scope).toBeUndefined();
    expect(r.issues.map((i) => i.code)).toEqual([]);
  });
});

describe('writing Scope — §4.8', () => {
  it('a file gets the column only once a task has a Scope', async () => {
    const wb = bareTasks(['ID', 'Task', 'Planned Duration'], [[1, 'A', 1], [2, 'B', 1]]);
    expect(readTasksHeader(tasksSheet(await save(wb))).known.has('scope')).toBe(false);
    const r = read(wb);
    r.plan.tasks[1] = { ...r.plan.tasks[1]!, scope: 'Addition' };
    const saved = await save(wb, r);
    expect(taskCell(saved, 3, 'scope').value).toBe('Addition');
    expect(read(saved).plan.tasks.map((t) => t.scope)).toEqual([undefined, 'Addition']);
  });

  it('unreadable text goes once the user has chosen Original', async () => {
    const wb = templateWith([{ ID: 1, Task: 'A', 'Planned Duration': 1, Scope: 'maybe' }]);
    const r = read(wb);
    r.plan.tasks[0] = { ...r.plan.tasks[0]!, unparsed: undefined }; // as setScope leaves it
    expect(taskCell(await save(wb, r), 2, 'scope').value).toBeNull();
  });

  it('a cancelled task: Status Cancelled (grey), no forecast, variance or critical flag', async () => {
    const wb = templateWith([
      { ID: 1, Task: 'A', 'Planned Start': new Date(Date.UTC(2026, 10, 2)), 'Planned Duration': 2 },
      { ID: 2, Task: 'B', Predecessors: '1', 'Planned Duration': 2, Scope: 'Cancelled' },
    ]);
    const saved = await save(wb);
    expect(taskCell(saved, 3, 'status').value).toBe('Cancelled');
    expect(taskCell(saved, 3, 'status').fill).toMatchObject({ fgColor: { argb: 'FFF1F5F9' } });
    expect(['forecastStart', 'forecastFinish', 'variance', 'critical'].map((f) => taskCell(saved, 3, f as 'variance').value)).toEqual([null, null, null, null]);
    expect(taskCell(saved, 3, 'plannedStart').value).toBeInstanceOf(Date); // its plan stays
    expect(taskCell(saved, 2, 'forecastStart').value).toBeInstanceOf(Date);
  });

  it('a major task’s Scope is its roll-up', async () => {
    const wb = templateWith([
      { ID: 1, Level: 1, Task: 'Group', Scope: 'Addition' }, // typed on a major task: calculated, not read
      { ID: 2, Level: 2, Task: 'A', 'Planned Duration': 1, Scope: 'Cancelled' },
      { ID: 3, Level: 2, Task: 'B', 'Planned Duration': 1, Scope: 'Cancelled' },
    ]);
    const r = read(wb);
    expect(computePlan(r.plan).tasks[0]).toMatchObject({ status: 'Cancelled', scope: 'Cancelled' });
    expect(taskCell(await save(wb, r), 2, 'scope').value).toBe('Cancelled');
  });

  it('the template has the column after Remarks, with a drop-down', async () => {
    const ws = tasksSheet(await raw(await workbookBytes(createTemplate())));
    const { known } = readTasksHeader(ws);
    expect(known.get('scope')).toBe(known.get('remarks')! + 1);
    expect(validationsOf(ws).model.T2).toMatchObject({ type: 'list', formulae: ['"Cancelled,Addition"'] });
  });
});
