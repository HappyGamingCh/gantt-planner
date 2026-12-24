import { describe, expect, it } from 'vitest';
import { sampleBytes, toArrayBuffer } from '../../scripts/fixtures';
import type { Task } from '../../src/engine/types';
import { loadWorkbook, mergesOf, validationsOf, type Workbook } from '../../src/excel/exceljs';
import { findSheet } from '../../src/excel/schema';
import { bareTasks, fixture, patched, raw, read, reload, save, savedBytes, savedParts, taskCell, tasksSheet, templateWith } from './helpers';
import { all, cell } from './parts';
import { patchZip, unzip } from './zip';

const TASKS = 'xl/worksheets/sheet2.xml'; // the sample's Tasks sheet
const newTask = (id: number, name = 'New task'): Task => ({ id, name, assigned: [], predecessorsText: '', plannedDuration: 1, progress: 0, remarks: '', extra: {} });
const open = (bytes: Uint8Array): Promise<Workbook> => loadWorkbook(toArrayBuffer(bytes));

describe('merged cells in Tasks — SPEC §4.7, §4.8', () => {
  /** Tasks 1–5; Assigned D3:D5 (tasks 2–4) merged as ACME, task 5 NDT2. */
  async function mergedAssigned(): Promise<Workbook> {
    const wb = templateWith(
      [1, 2, 3, 4, 5].map((id) => ({ ID: id, Task: `T${id}`, Assigned: id === 5 ? 'NDT2' : id >= 2 ? 'ACME' : null, 'Planned Duration': 1 })),
    );
    tasksSheet(wb).mergeCells('D3:D5');
    return reload(wb);
  }
  const assignedAfter = async (edit: (tasks: Task[]) => Task[]) => {
    const wb = await mergedAssigned();
    const r = read(wb);
    r.plan.tasks = edit(r.plan.tasks);
    const saved = await save(wb, r);
    expect(mergesOf(tasksSheet(saved)).filter((m) => m.bottom >= 2)).toEqual([]);
    return read(saved).plan.tasks.map((t) => [t.name, t.assigned.join(', ')]);
  };

  it('a value merged down belongs to every row; the load warns that Save splits it', async () => {
    const r = read(await mergedAssigned());
    expect(r.plan.tasks.map((t) => t.assigned)).toEqual([[], ['ACME'], ['ACME'], ['ACME'], ['NDT2']]);
    expect(r.issues.map((i) => i.message)).toEqual(['Merged cells in Tasks (D3:D5) will be split when you save; each task keeps its own value']);
    expect(r.splits).toBe(true); // the first Save asks (§3.5)
  });

  it('an edit, a delete or a move lands on its own task', async () => {
    const edited = await assignedAfter((tasks) => tasks.map((t) => (t.id === 3 ? { ...t, assigned: ['NDT'] } : t)));
    expect(edited).toEqual([['T1', ''], ['T2', 'ACME'], ['T3', 'NDT'], ['T4', 'ACME'], ['T5', 'NDT2']]);
    const deleted = await assignedAfter((tasks) => tasks.filter((t) => t.id !== 4));
    expect(deleted).toEqual([['T1', ''], ['T2', 'ACME'], ['T3', 'ACME'], ['T5', 'NDT2']]);
    const moved = await assignedAfter((tasks) => [tasks[0]!, tasks[4]!, ...tasks.slice(1, 4)]);
    expect(moved).toEqual([['T1', ''], ['T5', 'NDT2'], ['T2', 'ACME'], ['T3', 'ACME'], ['T4', 'ACME']]);
  });

  it('a heading merged across a row stays in its own cell: no bad dates, no made-up resource, no lost task', async () => {
    const wb = templateWith([
      { ID: 1, Task: 'Open manhole', Assigned: 'ACME', 'Planned Duration': 1 },
      { ID: 2, Task: 'Inspect', Assigned: 'ACME', 'Planned Duration': 1 },
      { Task: 'Mechanical works' },
      { ID: 3, Task: 'Box up', Assigned: 'NDT2', 'Planned Duration': 1 },
    ]);
    tasksSheet(wb).mergeCells('C4:S4'); // Task … Remarks
    const file = await reload(wb);
    const r = read(file);
    expect(r.plan.tasks.map((t) => [t.name, t.assigned.join(', ')])).toEqual([
      ['Open manhole', 'ACME'],
      ['Inspect', 'ACME'],
      ['Mechanical works', ''],
      ['Box up', 'NDT2'],
    ]);
    expect(r.issues.map((i) => i.code)).toEqual(['W_MERGED_CELLS']);
    r.plan.tasks = r.plan.tasks.filter((t) => t.id !== 1);
    const saved = await save(file, r);
    expect(read(saved).plan.tasks.map((t) => [t.name, t.assigned.join(', ')])).toEqual([
      ['Inspect', 'ACME'],
      ['Mechanical works', ''],
      ['Box up', 'NDT2'],
    ]);
    expect(findSheet(saved, 'Resources')!.getColumn(1).values.slice(2)).toEqual(['ACME', 'NDT2']);
  });

  it('a heading merged across the whole row from ID (Merge & Center) becomes a named task; Save keeps its text', async () => {
    const wb = templateWith([
      { ID: 1, Task: 'Open manhole', Assigned: 'ACME', 'Planned Duration': 1 },
      { ID: 2, Task: 'Inspect', Assigned: 'ACME', 'Planned Duration': 1 },
      { ID: 'Mechanical works' },
      { ID: 3, Task: 'Box up', Assigned: 'NDT2', 'Planned Duration': 1 },
    ]);
    tasksSheet(wb).mergeCells('A4:R4');
    const file = await reload(wb);
    const r = read(file);
    expect(r.plan.tasks.map((t) => [t.id, t.name, t.assigned.join(', ')])).toEqual([
      [1, 'Open manhole', 'ACME'],
      [2, 'Inspect', 'ACME'],
      [4, 'Mechanical works', ''],
      [3, 'Box up', 'NDT2'],
    ]);
    expect(r.issues.map((i) => i.code)).toEqual(['W_MERGED_CELLS']);
    expect(r.changes.filter((c) => c.taskId === 4).map((c) => [c.field, c.kind, c.reason])).toEqual([['ID', 'filled', 'Next free ID']]);
    const saved = await save(file, r);
    expect(mergesOf(tasksSheet(saved)).filter((m) => m.bottom >= 2)).toEqual([]);
    expect([taskCell(saved, 4, 'id').value, taskCell(saved, 4, 'name').value]).toEqual([4, 'Mechanical works']);
    expect(read(saved).plan.tasks.map((t) => [t.id, t.name])).toEqual([
      [1, 'Open manhole'],
      [2, 'Inspect'],
      [4, 'Mechanical works'],
      [3, 'Box up'],
    ]);
  });
});

describe('text that a merge hides — SPEC §4.7, §4.8', () => {
  it('is removed with the merge, and the load says so; a copy of what the merge shows is no such text', async () => {
    const text = (address: string, value: string) => `<c r="${address}" t="inlineStr"><is><t>${value}</t></is></c>`;
    const { wb } = await patched({
      [TASKS]: (xml) =>
        ['D3', 'D4', 'S3', 'S4', 'S5'] // Assigned merged over two tasks that both had their crew; Remarks over three, one had a text
          .reduce((x, address) => x.replace(cell(x, address) ?? /$^/, ''), xml)
          .replace(/(<c r="C3"[\s\S]*?<\/c>)/, `$1${text('D3', 'Crew A')}`)
          .replace(/(<c r="C4"[\s\S]*?<\/c>)/, `$1${text('D4', 'Crew A')}`)
          .replace(/(<c r="R4"[\s\S]*?<\/c>)/, `$1${text('S4', 'Ask for the old valve')}`)
          .replace('<autoFilter', '<mergeCells count="2"><mergeCell ref="D3:D4"/><mergeCell ref="S3:S5"/></mergeCells><autoFilter'),
    });
    const shown = (r: ReturnType<typeof read>) => r.plan.tasks.slice(1, 3).map((t) => `${t.assigned.join()} / ${t.remarks}`);
    const r = read(wb);
    const again = read(await open(await savedBytes(wb, r)));
    expect([r.issues.map((i) => i.message), shown(r), shown(again)]).toEqual([
      ['Merged cells in Tasks (D3:D4, S3:S5) will be split when you save; each task keeps its own value. Text hidden under them is removed: S4'],
      ['Crew A / ', 'Crew A / '],
      ['Crew A / ', 'Crew A / '],
    ]);
  });
});

describe('an Excel filter — SPEC §3.5, §4.8', () => {
  /** The sample saved by Excel while filtered on Assigned: rows 3 and 4 hidden by the filter. */
  const filteredBytes = async () =>
    patchZip(await sampleBytes(), {
      [TASKS]: (xml) =>
        xml
          .replace('<sheetFormatPr', '<sheetPr filterMode="1"/><sheetFormatPr')
          .replace(/<autoFilter ref="[^"]+"\/>/, '<autoFilter ref="A1:U26"><filterColumn colId="2"><filters><filter val="ACME"/></filters></filterColumn></autoFilter>')
          .replace(/<row r="(3|4)"/g, '<row r="$1" hidden="1"'),
    });

  it('Save clears it and shows the rows it hid, and the app says so at load', async () => {
    const wb = await open(await filteredBytes());
    expect(tasksSheet(wb).getRow(3).hidden).toBe(true);
    const r = read(wb);
    expect(r.issues.map((i) => [i.code, i.severity])).toEqual([['W_EXCEL_FILTER', 'info']]);
    expect(r.splits).toBe(false);
    const xml = unzip(await savedBytes(wb, r)).get(TASKS)!;
    expect(/<autoFilter[^>]*>/.exec(xml)?.[0]).toBe('<autoFilter ref="A1:U26"/>'); // the filter buttons stay
    expect(xml).not.toMatch(/filterColumn|filterMode|<row [^>]*hidden/);
  });

  it.each([
    ['the filter of a custom view', '', '<customSheetViews><customSheetView guid="{0A}" filter="1"><autoFilter ref="A1:U26"><filterColumn colId="13"><filters><filter val="Late"/></filters></filterColumn></autoFilter></customSheetView></customSheetViews>'],
    ['a filter arrow that is only hidden', '<filterColumn colId="0" hiddenButton="1"/>', ''],
  ])('%s is none: it stays, and so do the rows hidden by hand', async (_, arrow, views) => {
    const { wb } = await patched({ [TASKS]: (xml) => xml.replace(/<autoFilter ref="[^"]+"\/>/, `<autoFilter ref="A1:U26">${arrow}</autoFilter>${views}`).replace('<row r="5"', '<row r="5" hidden="1"') });
    const { issues } = read(wb);
    const xml = (await savedParts(wb, (tasks) => [...tasks, newTask(26)])).get(TASKS);
    expect([issues, all(xml, /<row r="(\d+)"[^>]*hidden="1"/g), xml!.includes(`${arrow ? `<autoFilter ref="A1:U27">${arrow}</autoFilter>` : '<autoFilter ref="A1:U27"/>'}${views}`)]).toEqual([[], ['5'], true]);
  });

  it('a row hidden by hand in a sheet without a filter stays hidden, with its task', async () => {
    const wb = await raw(await sampleBytes());
    tasksSheet(wb).getRow(3).hidden = true; // task 2
    const file = await reload(wb);
    const r = read(file);
    r.plan.tasks.unshift(newTask(26));
    const saved = await save(file, r);
    expect([3, 4].map((n) => tasksSheet(saved).getRow(n).hidden)).toEqual([false, true]);
  });
});

describe('notes and row groups travel with their task — SPEC §4.8', () => {
  const hasNote = (wb: Workbook, row: number) => taskCell(wb, row, 'name').note !== undefined;

  it('a note stays on its task when tasks move, are added or deleted', async () => {
    const wb = await fixture('excel-saved.xlsx'); // note "Check with QC" on B10, task 9
    const first = read(wb);
    const swapped = [...first.plan.tasks];
    [swapped[7], swapped[8]] = [swapped[8]!, swapped[7]!];
    const bytes = await savedBytes(wb, { ...first, plan: { ...first.plan, tasks: swapped } });
    let saved = await raw(bytes);
    expect([9, 10].map((n) => [taskCell(saved, n, 'id').value, hasNote(saved, n)])).toEqual([
      [9, true],
      [8, false],
    ]);

    const file = await open(bytes);
    const r = read(file);
    r.plan.tasks = [newTask(27), ...r.plan.tasks.filter((t) => t.id !== 9)];
    saved = await raw(await savedBytes(file, r));
    expect(Array.from({ length: 27 }, (_, i) => i + 2).filter((n) => hasNote(saved, n))).toEqual([]);
  });

  it('a row keeps its outline level with its hidden state; a new task joins the group above it', async () => {
    const wb = await raw(await sampleBytes());
    const ws = tasksSheet(wb);
    for (let n = 16; n <= 20; n++) Object.assign(ws.getRow(n), { outlineLevel: 1, hidden: true });
    ws.properties.outlineLevelRow = 1;
    const file = await reload(wb);
    const r = read(file);
    const at = r.plan.tasks.findIndex((t) => t.id === 15); // row 16, the first of the group
    r.plan.tasks.splice(at + 1, 0, newTask(26));
    r.plan.tasks.unshift(newTask(27));
    const saved = await save(file, r);
    const rows = Array.from({ length: 8 }, (_, i) => tasksSheet(saved).getRow(i + 16));
    expect(rows.map((row) => [row.number, row.outlineLevel, row.hidden])).toEqual([
      [16, 0, false],
      [17, 1, true], // task 15
      [18, 1, false], // new task 26
      [19, 1, true],
      [20, 1, true],
      [21, 1, true],
      [22, 1, true], // task 19
      [23, 0, false],
    ]);
  });
});

describe('ranges over the task rows follow them — SPEC §4.8', () => {
  it('conditional formats and the print area grow and shrink with the tasks; other ranges stay', async () => {
    const wb = await raw(await savedBytes(await fixture('excel-saved.xlsx'))); // 26 tasks: rows 2–27, a conditional format on P2:P27
    tasksSheet(wb).pageSetup.printArea = 'A1:R27';
    const ranges = async (bytes: Uint8Array) => [
      ...[...unzip(bytes).get(TASKS)!.matchAll(/<conditionalFormatting sqref="([^"]*)"/g)].map((m) => m[1]),
      tasksSheet(await raw(bytes)).pageSetup.printArea,
    ];
    const file = await reload(wb);
    const r = read(file);
    r.plan.tasks.splice(3, 0, newTask(27), newTask(28), newTask(29));
    expect(await ranges(await savedBytes(file, r))).toEqual(['P2:P30', 'A1:R30']);

    r.plan.tasks = r.plan.tasks.slice(0, 22).map((t) => ({ ...t, predecessorsText: '' })); // the second Save of the session
    expect(await ranges(await savedBytes(file, r))).toEqual(['P2:P23', 'A1:R23']);

    tasksSheet(wb).pageSetup.printArea = 'A1:R1000';
    expect((await ranges(await savedBytes(await reload(wb), r))).at(-1)).toBe('A1:R1000');
  });

  it('the header filter widens to columns added on the right, but a filter the user removed stays removed', async () => {
    const filterOf = async (wb: Workbook, r = read(wb)) => tasksSheet(await raw(await savedBytes(wb, r))).autoFilter;
    const made = templateWith([{ ID: 1, Task: 'A', 'Planned Duration': 1 }]);
    for (const wb of [made, await reload(made)]) {
      const r = read(wb);
      r.plan.tasks[0]!.extra = { Area: 'Furnace' };
      expect(await filterOf(wb, r)).toBe('A1:U1');
    }
    expect(await filterOf(await reload(bareTasks(['ID', 'Task'], [[1, 'A']])))).toBeFalsy();
  });

  it('a drop-down that covered every task row reaches the new ones', async () => {
    const wb = bareTasks(['ID', 'Task', 'Assigned'], [[1, 'A', 'X'], [2, 'B', 'Y']]);
    validationsOf(tasksSheet(wb)).add('C2:C3', { type: 'list', allowBlank: true, formulae: ['"X,Y"'] });
    const file = await reload(wb);
    const r = read(file);
    r.plan.tasks.push(newTask(3), newTask(4));
    const saved = await raw(await savedBytes(file, r));
    expect(['C4', 'C5', 'C6'].map((a) => validationsOf(tasksSheet(saved)).model[a]?.type)).toEqual(['list', 'list', undefined]);
  });
});
