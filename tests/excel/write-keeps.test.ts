import { describe, expect, it } from 'vitest';
import { computePlan } from '../../src/engine/compute';
import type { Task } from '../../src/engine/types';
import type { CellValue, Style } from '../../src/excel/exceljs';
import { findSheet } from '../../src/excel/schema';
import { createTemplate } from '../../src/excel/template';
import { patched, raw, read, reload, sampleWorkbook, save, savedBytes, savedParts, taskCell, tasksSheet, templateWith } from './helpers';
import { TASKS, cell } from './parts';

const YELLOW = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } } as const;
const isYellow = (fill: unknown) => JSON.stringify(fill) === JSON.stringify(YELLOW);

describe('unparsed planned text — SPEC §4.8', () => {
  const wb = () =>
    templateWith([
      { ID: 1, Task: 'Erect scaffold', 'Planned Duration': 'สองวัน' },
      { ID: 2, Task: 'Open manhole', 'Planned Start': 'TBC', 'Planned Duration': 1 },
    ]);

  it('the reader records which planned fields it couldn’t read', () => {
    expect(read(wb()).plan.tasks.map((t) => t.unparsed)).toEqual([['plannedDuration'], ['plannedStart']]);
  });

  it('survives the planned values the app derives after an edit; a value the user sets replaces it', async () => {
    const file = await reload(wb());
    const r = read(file);
    // What settle() does after any edit in Plan mode: every task stores its derived planned values.
    const derived = computePlan(r.plan);
    r.plan.tasks = r.plan.tasks.map((t, i) => ({ ...t, plannedStart: derived.tasks[i]!.plannedStart, plannedDuration: derived.tasks[i]!.plannedDuration }));
    let saved = await save(file, r);
    expect([taskCell(saved, 2, 'plannedDuration').value, taskCell(saved, 3, 'plannedStart').value]).toEqual(['สองวัน', 'TBC']);

    const again = read(saved);
    again.plan.tasks[0] = { ...again.plan.tasks[0]!, plannedDuration: 2, unparsed: undefined }; // the user typed 2
    saved = await save(saved, again);
    expect([taskCell(saved, 2, 'plannedDuration').value, taskCell(saved, 3, 'plannedStart').value]).toEqual([2, 'TBC']);
  });
});

describe('results of formulas — SPEC §4.7, §4.8', () => {
  it('text the app can’t read stays, as if it had been typed', async () => {
    const f = (result: string) => ({ formula: 'X1', result });
    const wb = await reload(templateWith([{ ID: 1, Task: 'A', 'Planned Start': f('TBC'), 'Planned Duration': f('two days'), 'Progress (%)': f('half'), 'Actual Start': f('after hot work'), 'Actual Finish': { formula: 'X1', result: { error: '#REF!' } } }]));
    const saved = await save(wb);
    expect((['plannedStart', 'plannedDuration', 'progress', 'actualStart', 'actualFinish'] as const).map((field) => taskCell(saved, 2, field).value)).toEqual(['TBC', 'two days', 'half', 'after hot work', '#REF!']);
  });

  it('0 and FALSE are values in a number column and in the user’s own; in a date column 0 points at an empty cell', async () => {
    const formula = (address: string, v: string, type = '') => (xml: string) => xml.replace(cell(xml, address) ?? '', `<c r="${address}"${type}><f>Z99</f><v>${v}</v></c>`);
    const { wb } = await patched({
      [TASKS]: (xml) => [formula('G3', '0'), formula('F4', '0'), formula('U3', '0'), formula('U4', '0', ' t="b"')].reduce((x, edit) => edit(x), xml),
    });
    const r = read(wb);
    expect(r.plan.tasks[1]).toMatchObject({ plannedDuration: 0, extra: { Area: 0 } });
    expect(r.plan.tasks[2]).toMatchObject({ plannedStart: undefined, extra: { Area: false } });
    expect(r.issues.map((i) => i.code)).toEqual(['W_FORMULA']);
    const saved = (await savedParts(wb)).get(TASKS);
    expect(['G3', 'U3', 'U4'].map((address) => cell(saved, address)?.replace(/ s="\d+"/, ''))).toEqual(['<c r="G3"><v>0</v></c>', '<c r="U3"><v>0</v></c>', '<c r="U4" t="b"><v>0</v></c>']);
  });

  it('a formula is written as what it shows: a date with its time, a number, as the same cell typed', async () => {
    const [night, nextWeek, clock] = [new Date(Date.UTC(2026, 10, 3, 19)), new Date(Date.UTC(2026, 10, 9)), 'dd-mmm-yy hh:mm'];
    const row = (id: number, value: (v: Date | number) => CellValue) => ({ ID: id, Task: `Leak test ${id}`, 'Planned Start': value(night), 'Planned Duration': 1, 'Actual Start': value(night), 'Actual Finish': value(night), 'Progress (%)': 100 });
    const wb = templateWith([
      { ...row(1, (v) => v), Remarks: nextWeek },
      { ...row(2, (v) => ({ formula: 'X1', result: v }) as CellValue), Remarks: { formula: 'F2+7', result: nextWeek } },
      { ID: 3, Task: 'Box up', 'Planned Duration': 1, Remarks: { formula: 'G2*8', result: 8 } },
    ]);
    const dates = ['plannedStart', 'actualStart', 'actualFinish'] as const;
    for (const n of [2, 3]) for (const field of [...dates, 'remarks'] as const) taskCell(wb, n, field).style = { numFmt: field === 'remarks' ? 'dd-mmm-yy' : clock };
    const saved = await save(await reload(wb));
    for (const n of [2, 3]) {
      expect(dates.map((field) => [taskCell(saved, n, field).value, taskCell(saved, n, field).numFmt])).toEqual(dates.map(() => [night, clock]));
      expect([taskCell(saved, n, 'remarks').value, taskCell(saved, n, 'remarks').numFmt]).toEqual([nextWeek, 'dd-mmm-yy']);
    }
    expect(taskCell(saved, 4, 'remarks').value).toBe(8);
    expect(read(saved).issues).toEqual([]);
  });
});

describe('a formula Excel hasn’t calculated yet — SPEC §4.8', () => {
  const f = (formula: string) => ({ formula }) as CellValue;
  const book = async () => {
    const wb = templateWith([
      { ID: 1, Task: 'Isolate', 'Planned Start': new Date(Date.UTC(2026, 10, 2)), 'Planned Duration': 1 },
      { ID: 2, Task: 'Leak test', Assigned: f('X3'), 'Planned Start': f('F2+3'), 'Planned Duration': f('G2+1'), 'Actual Start': f('F3'), 'Progress (%)': f('X3/Y3'), Remarks: f('UPPER(C2)') },
      { ID: 3, Task: 'Box up', 'Planned Duration': 1 },
    ]);
    [tasksSheet(wb).getCell('U1').value, tasksSheet(wb).getCell('U3').value] = ['Manhours', f('G3*8')];
    return reload(wb);
  };
  const FORMULAS = { D3: 'X3', F3: 'F2+3', G3: 'G2+1', I3: 'X3/Y3', J3: 'F3', S3: 'UPPER(C2)', U3: 'G3*8' };
  /** The formulas of row 3's cells in the saved file, or its other values. */
  const cells = (xml: string | undefined, row = 3) => Object.fromEntries(Object.keys(FORMULAS).map((a) => [a, cell(xml, a.replace('3', String(row)))]).map(([a, c]) => [a, /<f>([^<]*)<\/f>/.exec(c ?? '')?.[1] ?? /<v>([^<]*)<\/v>/.exec(c ?? '')?.[1]]));
  const saved = async (change: (tasks: Task[]) => Task[]) => (await savedParts(await book(), change)).get(TASKS);

  it('stays in its cell while its task is in its row, whatever the app works out for the blank', async () => {
    expect(cells(await saved((tasks) => tasks))).toEqual(FORMULAS);
    // As after any edit: the values shown are stored, and count as the user's only where the user set them.
    const stored = await saved((tasks) => tasks.map((t) => (t.id === 2 ? { ...t, plannedStart: '2026-11-02', plannedDuration: 1 } : t)));
    expect(cells(stored)).toEqual(FORMULAS);
    const set = await saved((tasks) => tasks.map((t) => (t.id === 2 ? { ...t, plannedStart: '2026-11-05', unparsed: ['plannedDuration'], assigned: ['Crew A'], remarks: 'checked' } : t)));
    expect(cells(set)).toMatchObject({ F3: '46331', G3: 'G2+1', J3: 'F3', U3: 'G3*8' });
    expect(cell(set, 'D3')).not.toContain('<f>');
    expect(cell(set, 'S3')).not.toContain('<f>');
  });

  it('goes when its task moves to another row, where it would read other cells', async () => {
    const moved = await saved(([first, second, third]) => [first!, third!, second!]);
    expect(cells(moved, 4)).toEqual({ D3: undefined, F3: undefined, G3: undefined, I3: undefined, J3: undefined, S3: undefined, U3: undefined });
    expect(moved).not.toContain('<f>');
  });
});

describe('text of which only spaces were tidied — SPEC §4.8', () => {
  const RED = { color: { argb: 'FFFF0000' } };
  const runs = async (field: 'name' | 'assigned', ...richText: { text: string; font?: Partial<Style['font']> }[]) => {
    const wb = templateWith([{ ID: 1, Task: 'Leak test', 'Planned Duration': 1 }]);
    taskCell(wb, 2, field).value = { richText } as CellValue;
    const { value } = taskCell(await raw(await savedBytes(await reload(wb))), 2, field);
    return typeof value === 'object' && value !== null && 'richText' in value ? value.richText.map((run) => [run.text, run.font?.color?.argb ?? '']) : value;
  };

  it('keeps its fonts with an emoji in it', async () => {
    expect(await runs('name', { text: 'Open 🔥  ' }, { font: RED, text: 'manhole  M-1 👷' })).toEqual([['Open 🔥 ', ''], ['manhole M-1 👷', 'FFFF0000']]);
  });

  it('keeps them where the app puts a space after a comma, or a comma for a semicolon, between names', async () => {
    const names = [['ACME, ', ''], ['NDT', 'FFFF0000']];
    expect(await runs('assigned', { text: 'ACME,' }, { font: RED, text: 'NDT' })).toEqual(names);
    expect(await runs('assigned', { text: 'ACME ;' }, { font: RED, text: '  NDT' })).toEqual(names);
    expect(await runs('assigned', { text: 'ACME' }, { font: RED, text: ',NDT' })).toEqual([['ACME', ''], [', NDT', 'FFFF0000']]);
    expect(await runs('assigned', { text: 'ACME,,' }, { font: RED, text: 'NDT' })).toBe('ACME, NDT'); // more than spaces
  });

  it('keeps its fonts and colours, and its link', async () => {
    const [red, bold] = [{ color: { argb: 'FFFF0000' } }, { bold: true }];
    const wb = templateWith([
      { ID: 1, Task: { richText: [{ text: 'Open  ', font: red }, { text: 'manhole ', font: bold }] }, 'Planned Duration': 1 },
      { ID: 2, Task: { text: 'Leak  test ', hyperlink: 'https://example.com/leak' }, 'Planned Duration': 1 },
      { ID: 3, Task: { richText: [{ text: 'Close ', font: red }, { text: 'out' }] }, 'Planned Duration': 1 },
    ]);
    const project = findSheet(wb, 'Project')!;
    project.getCell('B2').value = { richText: [{ text: 'Unit ', font: red }, { text: 'TA-12' }] }; // Project Name
    const file = await reload(wb);
    const r = read(file);
    r.plan.tasks[2] = { ...r.plan.tasks[2]!, name: 'Close up' }; // renamed: plain text
    const saved = await raw(await savedBytes(file, r));
    const text = (row: number) => taskCell(saved, row, 'name').value;
    expect(text(2)).toMatchObject({ richText: [{ text: 'Open ', font: red }, { text: 'manhole', font: bold }] });
    expect(text(3)).toMatchObject({ text: 'Leak test', hyperlink: 'https://example.com/leak' });
    expect(text(4)).toBe('Close up');
    expect(findSheet(saved, 'Project')!.getCell('B2').value).toMatchObject({ richText: [{ text: 'Unit ', font: red }, { text: 'TA-12' }] });
  });
});

describe('cell formats — SPEC §4.8', () => {
  it("an existing task's blank cell doesn't take the first row's formatting; a new task still copies it", async () => {
    const wb = await sampleWorkbook();
    const ws = tasksSheet(wb);
    for (let c = 1; c <= 19; c++) {
      const cell = ws.getCell(2, c);
      cell.style = { ...cell.style, fill: YELLOW }; // a new style object: ExcelJS shares them between cells
    }
    const file = await reload(wb);
    const r = read(file);
    r.plan.tasks.push({ id: 26, name: 'New task', assigned: [], predecessorsText: '', plannedDuration: 1, progress: 0, remarks: 'New', extra: {} });
    const saved = await save(file, r);
    const yellowRows = new Set<number>();
    tasksSheet(saved).eachRow((row, n) => row.eachCell((cell) => isYellow(cell.fill) && yellowRows.add(n)));
    expect([...yellowRows]).toEqual([2, 27]);
    expect(isYellow(taskCell(saved, 27, 'remarks').fill)).toBe(true);
  });

  it('a date that takes the place of a time typed alone gets the date format: h:mm would show 0:00', async () => {
    const wb = templateWith([{ ID: 1, Task: 'Night work', 'Planned Duration': 1, 'Actual Start': 19.5 / 24, 'Actual Finish': new Date(Date.UTC(2026, 10, 2, 17)) }]);
    for (const field of ['actualStart', 'actualFinish'] as const) taskCell(wb, 2, field).style = { numFmt: 'h:mm' };
    const file = await reload(wb);
    const r = read(file);
    expect(r.issues.map((i) => i.message)).toEqual(['Task 1: "19:30" in Actual Start is not a date']);
    r.plan.tasks[0]!.actualStart = '2026-11-02';
    const saved = await save(file, r);
    expect(taskCell(saved, 2, 'actualStart')).toMatchObject({ value: new Date(Date.UTC(2026, 10, 2)), numFmt: 'dd-mmm-yy' });
    expect(taskCell(saved, 2, 'actualFinish').numFmt).toBe('h:mm'); // chosen for a date
  });

  it('a column the user calls "constructor", as every object has one, is a column like any other', async () => {
    const wb = templateWith([{ ID: 1, Task: 'Isolate', 'Planned Duration': 1 }, { ID: 2, Task: 'Leak test', 'Planned Duration': 1 }]);
    [tasksSheet(wb).getCell('U1').value, tasksSheet(wb).getCell('U2').value] = ['constructor', 'Crew A'];
    const saved = tasksSheet(await save(await reload(wb)));
    expect(['U1', 'U2', 'U3'].map((address) => saved.getCell(address).value)).toEqual(['constructor', 'Crew A', null]);
  });

  it('a format given to a whole column is used in the cells the app fills', async () => {
    const wb = templateWith([{ ID: 1, Task: 'A', 'Planned Duration': 1 }, { ID: 2, Task: 'B' }]);
    const column = (field: 'plannedStart' | 'plannedDuration') => tasksSheet(wb).getColumn(taskCell(wb, 1, field).col);
    column('plannedStart').style = { numFmt: 'd/m/yyyy' };
    column('plannedDuration').style = { alignment: { horizontal: 'center' } };
    const saved = await save(await reload(wb));
    expect([taskCell(saved, 3, 'plannedStart').numFmt, taskCell(saved, 3, 'plannedDuration').alignment?.horizontal]).toEqual(['d/m/yyyy', 'center']);
  });

  it('a format with a literal % (0"%") is not a percent format: 50 stays 50, and 1 means 1%', async () => {
    const wb = templateWith([
      { ID: 1, Task: 'A', 'Planned Duration': 1, 'Progress (%)': 50 },
      { ID: 2, Task: 'B', 'Planned Duration': 1, 'Progress (%)': 1 },
      { ID: 3, Task: 'C', 'Planned Duration': 1, 'Progress (%)': 0.4 },
    ]);
    taskCell(wb, 2, 'progress').numFmt = '0"%"';
    taskCell(wb, 3, 'progress').numFmt = '[Red]0"%"';
    taskCell(wb, 4, 'progress').numFmt = '0%';
    const file = await reload(wb);
    expect(read(file).plan.tasks.map((t) => t.progress)).toEqual([50, 1, 40]);
    const saved = await save(file);
    expect([2, 3, 4].map((n) => taskCell(saved, n, 'progress').value)).toEqual([50, 1, 0.4]);
  });

  it('Predecessors cells are Text, so Excel keeps "5,120" and "3-1" as typed', async () => {
    expect(findSheet(await reload(createTemplate()), 'Tasks')!.getColumn(5).numFmt).toBe('@'); // Predecessors: column E
    const saved = await save(templateWith([{ ID: 1, Task: 'A', 'Planned Duration': 1 }, { ID: 2, Task: 'B', 'Planned Duration': 1, Predecessors: 1 }]));
    expect([taskCell(saved, 2, 'predecessors').numFmt, taskCell(saved, 3, 'predecessors')]).toMatchObject(['@', { numFmt: '@', value: 1 }]);
    expect(taskCell(saved, 1, 'predecessors').numFmt).toBeUndefined(); // the header keeps its own style
  });

  it('warns when Excel already turned Predecessors into a number or a date', async () => {
    const wb = templateWith([
      { ID: 1, Task: 'A', 'Planned Duration': 1, Predecessors: 1234 },
      { ID: 2, Task: 'B', 'Planned Duration': 1, Predecessors: new Date(Date.UTC(2026, 2, 1)) },
      { ID: 3, Task: 'C', 'Planned Duration': 1, Predecessors: 1 },
    ]);
    taskCell(wb, 2, 'predecessors').numFmt = '#,##0';
    taskCell(wb, 3, 'predecessors').numFmt = 'dd-mmm';
    const r = read(await reload(wb));
    expect(r.issues.map((i) => i.message)).toEqual([
      'Task 1: Excel changed the Predecessors you typed into the number 1,234. Retype them with a space after each comma (5, 120), or write a lead as 3FS-1',
      'Task 2: Excel changed the Predecessors you typed into the date 2026-03-01. Retype them with a space after each comma (5, 120), or write a lead as 3FS-1',
    ]);
  });
});

describe('Resources — SPEC §4.4, §4.7', () => {
  it('a name typed with a double or non-breaking space is not listed again', async () => {
    const wb = templateWith([{ ID: 1, Task: 'A', 'Planned Duration': 1, Assigned: 'Somchai  K., ทีม ช่าง' }]);
    const resources = findSheet(wb, 'Resources')!;
    resources.addRow(['Somchai  K.', 'Person', '#112233']);
    resources.addRow(['ทีม ช่าง', 'Team', '#445566']);
    const saved = await save(await reload(wb));
    expect(findSheet(saved, 'Resources')!.getColumn(1).values.slice(2)).toEqual(['Somchai  K.', 'ทีม ช่าง']);
  });
});
