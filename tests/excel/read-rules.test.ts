// Reading rules added after the audit (SPEC §4.4, §4.5, §4.7, §5.11): odd cells, odd sheets, Thai input.
import { describe, expect, it } from 'vitest';
import { MAX_ID } from '../../src/config';
import { computePlan } from '../../src/engine/compute';
import { isDateFormat } from '../../src/excel/cells';
import { newWorkbook, workbookBytes, type CellValue, type Worksheet } from '../../src/excel/exceljs';
import { findSheet, readTasksHeader } from '../../src/excel/schema';
import { createTemplate } from '../../src/excel/template';
import { calculatedChanges } from '../../src/excel/write';
import { bareTasks, patched, raw, read, reload, sampleWorkbook, save, savedBytes, taskCell, tasksSheet, templateWith } from './helpers';
import { TASKS } from './parts';
import { unzip } from './zip';

type Read = ReturnType<typeof read>;
const codes = (r: Read) => r.issues.map((i) => i.code);
const task = (r: Read, id: number) => r.plan.tasks.find((t) => t.id === id)!;
const utc = (y: number, m: number, d: number, h = 0) => new Date(Date.UTC(y, m - 1, d, h));
const WORK_ORDER = 4_500_123_456; // a 10-digit number pasted into a date column

describe('a huge number in a date cell is a warning, never a failed Open — SPEC §4.7', () => {
  it('in a task date: General format shows the number, a date format shows #####', async () => {
    const wb = templateWith([{ ID: 1, Task: 'A', 'Actual Start': WORK_ORDER }, { ID: 2, Task: 'B', 'Actual Start': WORK_ORDER }]);
    taskCell(wb, 3, 'actualStart').numFmt = 'dd-mmm-yy';
    const r = read(await reload(wb));
    expect(r.issues.map((i) => i.message)).toEqual([
      `Task 1: "${WORK_ORDER}" in Actual Start is not a date`,
      'Task 2: "#####" in Actual Start is not a date',
    ]);
    expect(r.plan.tasks.map((t) => t.actualStart)).toEqual([undefined, undefined]);
  });

  it('with a date format, in any sheet: Save leaves the number in the file, on its own row', async () => {
    const wb = templateWith([{ ID: 1, Task: 'A', 'Planned Duration': 1, 'Actual Start': WORK_ORDER }]);
    taskCell(wb, 2, 'actualStart').numFmt = 'dd-mmm-yy';
    const holiday = findSheet(wb, 'Holidays')!.getCell('A2');
    holiday.value = WORK_ORDER;
    holiday.numFmt = 'dd-mmm-yy';
    const other = wb.addWorksheet('Work orders').getCell('B2');
    other.value = { formula: '4500123456+0', result: WORK_ORDER };
    other.numFmt = 'd/m/yyyy';
    const before = unzip(await workbookBytes(wb));
    const file = await reload(wb);
    const r = read(file);
    r.plan.tasks.unshift({ ...task(read(wb), 1), id: 2, source: undefined, actualStart: undefined }); // task 1 is in row 3 now
    const after = unzip(await savedBytes(file, r));
    const sheets = [...after].filter(([name]) => name.startsWith('xl/worksheets/sheet'));
    expect(sheets.filter(([, xml]) => xml.includes('NaN')).map(([name]) => name)).toEqual([]); // Excel can't open <v>NaN</v>
    const cells = (address: string) => sheets.flatMap(([name, xml]) => new RegExp(`<c r="${address}"[^>]*>(?:<f>[^<]*</f>)?<v>${WORK_ORDER}</v>`).test(xml) ? [name] : []);
    expect(cells('J3')).toEqual(['xl/worksheets/sheet2.xml']); // Tasks
    expect(cells('A2')).toEqual(['xl/worksheets/sheet4.xml']); // Holidays
    expect(after.get('xl/worksheets/sheet6.xml')).toBe(before.get('xl/worksheets/sheet6.xml')); // Work orders
  });

  it('in Holidays, in the Project sheet and in a calculated column', async () => {
    const wb = templateWith([{ ID: 1, Task: 'A', 'Planned Duration': 1, 'Forecast Finish': WORK_ORDER }]);
    findSheet(wb, 'Holidays')!.getCell('A2').value = WORK_ORDER;
    const status = findSheet(wb, 'Project')!.getCell('B5');
    status.value = WORK_ORDER;
    status.numFmt = 'General';
    const r = read(await reload(wb));
    expect(r.issues).toEqual([expect.objectContaining({ code: 'W_BAD_HOLIDAY', message: `Holidays row 2: "${WORK_ORDER}" is not a date` })]);
    expect(r.changes).toContainEqual(expect.objectContaining({ field: 'Status Date', from: String(WORK_ORDER), to: '2026-10-30', kind: 'corrected' }));
    const changes = calculatedChanges(r.plan.tasks, r.layout, computePlan(r.plan));
    expect(changes).toContainEqual(expect.objectContaining({ field: 'Forecast Finish', from: String(WORK_ORDER), kind: 'corrected' }));
  });
});

describe('task names with line breaks — SPEC §4.7, §4.8', () => {
  it('are shown on one line; Save keeps the cell until the name is changed in the app', async () => {
    const wb = templateWith([
      { ID: 1, Task: 'เปิดหน้าแปลน\nE-101', Assigned: 'ACME\nNDT' },
      { ID: 2, Task: ' Pump \n overhaul ' },
    ]);
    const r = read(wb);
    expect(r.plan.tasks.map((t) => t.name)).toEqual(['เปิดหน้าแปลน E-101', 'Pump overhaul']);
    expect(r.changes.filter((c) => c.field === 'Task').map((c) => c.taskId)).toEqual([2]); // only the untidy one
    expect(task(r, 1).assigned).toEqual(['ACME NDT']); // Assigned is split on , and ; only
    expect(r.changes).toContainEqual(expect.objectContaining({ taskId: 1, field: 'Assigned', reason: 'Line break read as a space; separate names with ","' }));

    let saved = await save(wb, r);
    expect([taskCell(saved, 2, 'name').value, taskCell(saved, 3, 'name').value]).toEqual(['เปิดหน้าแปลน\nE-101', 'Pump\noverhaul']);
    expect(read(saved).changes.filter((c) => c.field === 'Task')).toEqual([]);

    const renamed = read(saved);
    renamed.plan.tasks[0]!.name = 'Open flange E-101';
    saved = await save(saved, renamed);
    expect(taskCell(saved, 2, 'name').value).toBe('Open flange E-101');
  });

  it('untidy lines are tidied and the line breaks kept; a line break after a comma in Assigned is only a space', async () => {
    const wb = templateWith([
      { ID: 1, Task: 'เปิดหน้าแปลน \nE-101', Assigned: 'ACME,\nNDT' }, // a space typed before Alt+Enter
      { ID: 2, Task: 'A\n\nB' },
      { ID: 3, Task: 'A \nB' },
    ]);
    const r = read(wb);
    expect(r.plan.tasks.map((t) => t.name)).toEqual(['เปิดหน้าแปลน E-101', 'A B', 'A B']);
    expect(r.changes.filter((c) => c.field === 'Task').map((c) => [c.from, c.to, c.reason])).toEqual([
      ['เปิดหน้าแปลน \nE-101', 'เปิดหน้าแปลน\nE-101', 'Spaces tidied'],
      ['A\n\nB', 'A\nB', 'Spaces tidied'],
      ['A \nB', 'A\nB', 'Spaces tidied'],
    ]);
    expect(task(r, 1).assigned).toEqual(['ACME', 'NDT']);
    expect(r.changes).toContainEqual(expect.objectContaining({ taskId: 1, field: 'Assigned', to: 'ACME, NDT', reason: 'Names separated with ", "' }));

    const saved = await save(wb, r);
    expect([2, 3, 4].map((row) => taskCell(saved, row, 'name').value)).toEqual(['เปิดหน้าแปลน\nE-101', 'A\nB', 'A\nB']);
    expect(read(saved).changes.filter((c) => c.field === 'Task')).toEqual([]);
  });

  it('a single assignee with extra spaces is "Spaces tidied"', () => {
    const r = read(templateWith([{ ID: 1, Task: 'A', Assigned: '  ACME ' }]));
    expect(r.changes).toContainEqual(expect.objectContaining({ field: 'Assigned', from: '  ACME ', to: 'ACME', reason: 'Spaces tidied' }));
  });
});

describe('formulas in the Project sheet — SPEC §4.7', () => {
  it('=TODAY() as Status Date means today; any other formula keeps its last value; Save writes values', async () => {
    const wb = createTemplate();
    const project = findSheet(wb, 'Project')!;
    project.getCell('B2').value = { formula: '"Turnaround "&"2026"', result: 'Turnaround 2026' };
    project.getCell('B4').value = { formula: 'B5-7', result: utc(2026, 10, 13) };
    project.getCell('B5').value = { formula: 'TODAY()', result: utc(2026, 10, 20) }; // last recalculated on 20 Oct
    const r = read(wb);
    expect(r.plan.project).toMatchObject({ name: 'Turnaround 2026', projectStart: '2026-10-13', statusDate: '2026-10-30' });
    expect(r.changes.map((c) => [c.field, c.from, c.to, c.reason])).toEqual([
      ['Status Date', '=TODAY()', '2026-10-30', "Formula: today's date is used, and Save writes it as a date"],
      ['Project Name', '="Turnaround "&"2026"', 'Turnaround 2026', 'Formula: Save writes its value'],
      ['Project Start', '=B5-7', '2026-10-13', 'Formula: Save writes its value'],
    ]);

    const saved = findSheet(await save(wb, r), 'Project')!;
    expect([saved.getCell('B2').value, saved.getCell('B4').value, saved.getCell('B5').value]).toEqual([
      'Turnaround 2026',
      utc(2026, 10, 13),
      utc(2026, 10, 30),
    ]);
  });

  it('=NOW() also means today', () => {
    const wb = createTemplate();
    findSheet(wb, 'Project')!.getCell('B5').value = { formula: 'now( )', result: utc(2026, 10, 1, 9) };
    expect(read(wb).plan.project.statusDate).toBe('2026-10-30');
  });
});

describe('Holidays and Resources without their header — SPEC §4.4, §4.5', () => {
  it('Holidays: a renamed "Date" header or a title row above it is reported; the dates are not used', () => {
    const renamed = createTemplate([{ date: '2026-12-31', description: 'New Year' }]);
    findSheet(renamed, 'Holidays')!.getCell('A1').value = 'Holiday Date';
    let r = read(renamed);
    expect(r.plan.holidays).toEqual([]);
    expect(r.issues).toEqual([
      expect.objectContaining({
        code: 'W_HOLIDAYS_NO_HEADER',
        severity: 'warning',
        message: 'Holidays sheet: no "Date" header in row 1; its dates (1) were not used, so they count as working days',
      }),
    ]);

    const titled = createTemplate();
    const ws = findSheet(titled, 'Holidays')!;
    ws.spliceRows(1, 1, ['Public holidays 2026'], ['Date', 'Description'], [utc(2026, 12, 5), 'Father’s Day'], [utc(2026, 12, 31), 'New Year']);
    r = read(titled);
    expect(r.issues.map((i) => i.message)).toEqual(['Holidays sheet: no "Date" header in row 1; its dates (2) were not used, so they count as working days']);
  });

  it('Holidays: no warning for an empty sheet, even without a header', () => {
    expect(read(createTemplate()).issues).toEqual([]);
    const wb = createTemplate();
    findSheet(wb, 'Holidays')!.getCell('A1').value = null;
    expect(read(wb).issues).toEqual([]); // only the template note in D2
  });

  it('Resources: a renamed "Name" header with rows is reported', () => {
    const wb = createTemplate();
    const ws = findSheet(wb, 'Resources')!;
    ws.getCell('A1').value = 'PIC';
    ws.addRow(['สมชาย', 'Team', '#FF0000']);
    const r = read(wb);
    expect(r.plan.resources).toEqual([]);
    expect(r.issues).toEqual([
      expect.objectContaining({
        code: 'W_RESOURCES_NO_HEADER',
        message:
          'Resources sheet: no "Name" header in row 1, so its types and colors were not read and Save leaves the sheet as it is (new assignees are not added). Rename the column with the names to "Name" in Excel and open the file again',
      }),
    ]);
  });

  it('Resources: Save leaves a sheet with a renamed "Name" header as it is, so the warning comes back on reopen', async () => {
    const wb = templateWith([{ ID: 1, Task: 'A', Assigned: 'ACME, NDT' }]);
    const ws = findSheet(wb, 'Resources')!;
    ws.getCell('A1').value = 'PIC';
    ws.addRow(['ACME', 'Contractor', '#112233']);
    const rows = (sheet: Worksheet) => {
      const values: CellValue[][] = [];
      sheet.eachRow((row) => values.push((row.values as CellValue[]).slice(1)));
      return values;
    };
    const before = rows(ws);
    const saved = await save(wb);
    expect(rows(findSheet(saved, 'Resources')!)).toEqual(before); // no Name column, no rows mixed into the user's columns
    const again = read(saved);
    expect(codes(again)).toContain('W_RESOURCES_NO_HEADER');
    // Nobody is added, so nobody is announced: the file opens with nothing to save.
    const result = computePlan(again.plan);
    expect([again.changes, result.changes, calculatedChanges(again.plan.tasks, again.layout, result), result.issues.map((i) => i.code)]).toEqual([[], [], [], []]);
  });

  it('Resources: no warning for an empty sheet or one with only the other headers', () => {
    expect(read(createTemplate()).issues).toEqual([]);
    const wb = createTemplate();
    findSheet(wb, 'Resources')!.getCell('A1').value = null;
    expect(read(wb).issues).toEqual([]);
  });
});

describe('numbers shown with a date format — SPEC §4.7', () => {
  it('ID, Planned Duration and a Finish − Start formula are read as numbers, and stay numbers after Save', async () => {
    const wb = templateWith([
      { ID: 2, Task: 'A', 'Planned Start': '2026-11-02', 'Planned Duration': 5 },
      { ID: 1, Task: 'B', 'Planned Start': '2026-11-02', 'Planned Duration': { formula: 'G3-E3', result: 3 } },
    ]);
    for (const row of [2, 3]) {
      taskCell(wb, row, 'id').numFmt = 'd/m/yyyy';
      taskCell(wb, row, 'plannedDuration').numFmt = 'd-mmm-yy';
    }
    const file = await reload(wb);
    expect(taskCell(file, 2, 'plannedDuration').value).toEqual(utc(1900, 1, 4)); // what ExcelJS hands over
    const r = read(file);
    expect(r.plan.tasks.map((t) => [t.id, t.plannedDuration])).toEqual([[2, 5], [1, 3]]);
    expect(codes(r)).toEqual(['W_FORMULA']);
    expect(r.changes.filter((c) => c.taskId !== undefined)).toEqual([]);

    const saved = await save(file, r);
    for (const field of ['id', 'plannedDuration'] as const) {
      expect(isDateFormat(taskCell(saved, 2, field).numFmt)).toBe(false); // Excel shows 5, not 05-Jan-00
    }
    const again = read(saved);
    expect(again.plan.tasks.map((t) => [t.id, t.plannedDuration])).toEqual([[2, 5], [1, 3]]);
  });
});

describe('a time of day in an input date cell — SPEC §4.8', () => {
  it('stays while the day is unchanged; a new day is written as a date', async () => {
    const wb = await sampleWorkbook();
    const start = taskCell(wb, 3, 'actualStart'); // task 2: started 2026-09-28
    start.value = utc(2026, 9, 28, 19);
    start.numFmt = 'dd-mmm-yy hh:mm';
    const file = await reload(wb);
    const r = read(file);
    expect(task(r, 2).actualStart).toBe('2026-09-28');
    expect(r.changes).toEqual([]);

    let saved = await save(file, r);
    expect(taskCell(saved, 3, 'actualStart')).toMatchObject({ value: utc(2026, 9, 28, 19), numFmt: 'dd-mmm-yy hh:mm' });

    const moved = read(saved);
    task(moved, 2).actualStart = '2026-09-27';
    saved = await save(saved, moved);
    expect(taskCell(saved, 3, 'actualStart').value).toEqual(utc(2026, 9, 27));
  });
});

describe('1904 date system — SPEC §4.7', () => {
  it('a serial number in a 1904 workbook (old Mac files) counts from 1904', async () => {
    const wb = bareTasks(['ID', 'Task', 'Planned Start', 'Planned Duration'], [[1, 'A', 44834, 2]]);
    wb.properties.date1904 = true;
    const file = await reload(wb);
    expect(file.properties.date1904).toBe(true);
    expect(read(file).plan.tasks[0]).toMatchObject({ plannedStart: '2026-10-01', plannedDuration: 2 });
  });
});

describe('IDs — SPEC §4.7', () => {
  it('an ID of more than 12 digits gets the next free ID, so new IDs never repeat', () => {
    const r = read(bareTasks(['ID', 'Task'], [[1e20, 'A'], [null, 'B'], [null, 'C'], [4_500_123_456, 'D'], [MAX_ID + 1, 'E']]));
    expect(r.plan.tasks.map((t) => t.id)).toEqual([4_500_123_457, 4_500_123_458, 4_500_123_459, 4_500_123_456, 4_500_123_460]);
    const reason = 'Not a whole number from 1 to 999,999,999,999';
    expect(r.changes.filter((c) => c.field === 'ID').map((c) => [c.from, c.kind, c.reason])).toEqual([
      ['100000000000000000000', 'corrected', reason],
      [undefined, 'filled', 'Next free ID'],
      [undefined, 'filled', 'Next free ID'],
      ['1000000000000', 'corrected', reason],
    ]);
    expect(codes(r)).toEqual([]);
  });
});

describe('a formatted cell far to the right — SPEC §4.3', () => {
  it('is not a user column; Save stays fast and appends a missing column next to the real ones', async () => {
    const wb = templateWith(Array.from({ length: 150 }, (_, i) => ({ ID: i + 1, Task: `Task ${i + 1}`, 'Planned Duration': 1 })));
    const ws = tasksSheet(wb);
    ws.getCell(1, 18).value = 'Crit flag'; // "Critical" renamed: Save appends it again
    ws.getCell(2, 16384).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
    const file = await reload(wb);
    expect(tasksSheet(file).columnCount).toBe(16384);
    expect(readTasksHeader(tasksSheet(file))).toMatchObject({ lastCol: 20, extras: [{ key: 'Crit flag', col: 18 }] }); // Scope is T

    const started = performance.now();
    const saved = await save(file);
    expect(performance.now() - started).toBeLessThan(3000); // was about 6 s
    expect(tasksSheet(saved).getCell(1, 21).value).toBe('Critical');
  });

  it('a note in an empty, formatted cell right of the last column moves with its task, and makes no column', async () => {
    const wb = templateWith([1, 2, 3].map((id) => ({ ID: id, Task: `T${id}`, 'Planned Duration': 1 })));
    const cell = tasksSheet(wb).getCell(4, 22); // V4: task 3's row, right of Remarks (S)
    cell.note = 'Check with the vendor';
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
    const file = await reload(wb);
    expect(readTasksHeader(tasksSheet(file))).toMatchObject({ lastCol: 20, extras: [] });

    const r = read(file);
    r.plan.tasks = r.plan.tasks.filter((t) => t.id !== 2); // delete task 2: task 3 moves up to row 3
    const saved = tasksSheet(await raw(await savedBytes(file, r)));
    expect(saved.getCell(3, 3).value).toBe('T3'); // Task: column C
    expect(saved.getCell(3, 22).note).toBeDefined();
    expect(saved.getCell(3, 22).fill).toMatchObject({ pattern: 'solid' });
    expect(saved.getCell(4, 22).note).toBeUndefined();
    expect(saved.getCell(1, 22).value).toBeNull(); // no header added
  });

  it('a column without a header but with data is still a user column', () => {
    const wb = bareTasks(['ID', 'Task', '', ''], [[1, 'A', null, 'x']]);
    tasksSheet(wb).getCell(2, 30).numFmt = '0.00'; // formatting only
    expect(readTasksHeader(tasksSheet(wb)).extras).toEqual([
      { key: 'Column C', col: 3 },
      { key: 'Column D', col: 4 },
    ]);
  });
});

describe('a file whose tasks are not where the app looks — SPEC §4.1, §4.3', () => {
  it('no Tasks sheet: one warning naming the sheets', () => {
    const wb = newWorkbook();
    wb.addWorksheet('Schedule').addRow(['ID', 'Task']);
    wb.addWorksheet('Sheet1');
    const r = read(wb);
    expect(r.plan.tasks).toEqual([]);
    expect(r.issues).toEqual([
      expect.objectContaining({
        code: 'W_NO_TASKS_SHEET',
        severity: 'warning',
        message: 'No sheet named "Tasks": this file has "Schedule", "Sheet1". Rename the sheet with your tasks to Tasks (headers in row 1) and open the file again',
      }),
    ]);
  });

  it('a title row above the headers: one error naming the header row instead of a warning per row; every value kept', () => {
    const wb = bareTasks(['Furnace turnaround 2026'], [['ID', 'Task', 'Planned Duration'], [1, 'Erect scaffold', 5], [2, 'Open manhole', 3]]);
    const r = read(wb);
    expect(r.issues).toEqual([
      expect.objectContaining({
        code: 'E_NO_TASK_HEADER',
        severity: 'error',
        message: 'Tasks sheet: row 1 has no "Task" header; the headers seem to be in row 2. Delete the rows above them in Excel and open the file again',
      }),
    ]);
    expect(r.plan.tasks.map((t) => t.name)).toEqual(['(Untitled)', '(Untitled)', '(Untitled)']);
    expect(r.plan.tasks[1]?.extra).toEqual({ 'Furnace turnaround 2026': 1, 'Column B': 'Erect scaffold', 'Column C': 5 });
  });

  it('other header names: the error lists what row 1 has', () => {
    const r = read(bareTasks(['No', 'Activity', 'PIC'], [[10, 'Survey', 'ACME']]));
    expect(r.issues.map((i) => i.message)).toEqual([
      'Tasks sheet: row 1 has no "Task" header; it has "No", "Activity", "PIC". Rename the column with the task names to "Task" in Excel and open the file again',
    ]);
    expect(task(r, 10)).toMatchObject({ name: '(Untitled)', assigned: ['ACME'], extra: { Activity: 'Survey' } });
  });

  it('missing input columns next to user columns: one warning listing both', () => {
    const r = read(bareTasks(['ID', 'Task', 'Start Date', 'Progress %', 'Duration'], [[1, 'A', '2026-11-02', 50, 3]]));
    expect(r.issues).toEqual([
      expect.objectContaining({
        code: 'W_COLUMNS_NOT_FOUND',
        severity: 'warning',
        message:
          'Tasks sheet: columns not found: "Assigned", "Predecessors", "Planned Start", "Progress (%)", "Actual Start" and 2 more. Kept as your own columns: "Start Date", "Progress %". If one of them is meant to be a planner column, rename its header in Excel and open the file again',
      }),
    ]);
  });

  it('the sample, the template and a sheet without user columns report none of these', async () => {
    expect(read(await sampleWorkbook()).issues).toEqual([]);
    expect(read(createTemplate()).issues).toEqual([]);
    expect(read(bareTasks(['ID', 'Task', 'Duration'], [[1, 'A', 2]])).issues).toEqual([]);
  });
});

describe('W_FORMULA says where the formulas are — SPEC §4.7', () => {
  it('each column with its header and cells, in column order', () => {
    const wb = templateWith([
      { ID: 1, Task: { formula: '"Pump"&" A"', result: 'Pump A' }, 'Planned Duration': { formula: '1+1', result: 2 } },
      { ID: 2, Task: 'B', 'Planned Start': { sharedFormula: 'E2', result: utc(2026, 11, 2) } },
    ]);
    const [issue] = read(wb).issues;
    expect(issue).toMatchObject({ code: 'W_FORMULA', severity: 'info', message: 'Formulas in Tasks will be saved as values: Task C2, Planned Start F3, Planned Duration G2' });
    expect(issue?.taskId).toBeUndefined();
  });

  it('points to the task when every formula is in its row (a "Total" row)', () => {
    const r = read(templateWith([
      { ID: 1, Task: 'A', 'Planned Duration': 2 },
      { ID: 2, Task: 'B', 'Planned Duration': 3 },
      { Task: 'Total', 'Planned Duration': { formula: 'SUM(F2:F3)', result: 5 } },
    ]));
    expect(r.issues).toEqual([expect.objectContaining({ code: 'W_FORMULA', taskId: 3, message: 'Formulas in Tasks will be saved as values: Planned Duration G4' })]);
  });

  it('ranges of rows, user columns by header, and at most 3 columns', () => {
    const f = (result: number) => ({ formula: '1+1', result });
    let r = read(templateWith([1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => ({ ID: i, Task: `T${i}`, 'Planned Duration': [1, 2, 3, 5, 7, 9].includes(i) ? f(i) : i }))));
    expect(r.issues[0]?.message).toBe('Formulas in Tasks will be saved as values: Planned Duration G2:G4, G6, G8, …');

    r = read(bareTasks(['ID', 'Task', 'Manhours'], [[1, 'A', f(6)]]));
    expect(r.issues.find((i) => i.code === 'W_FORMULA')?.message).toBe('Formulas in Tasks will be saved as values: Manhours C2');

    r = read(templateWith([{ ID: 1, Task: f(1), Assigned: f(2), Predecessors: f(3), 'Progress (%)': f(4), Remarks: f(5) }]));
    expect(r.issues.find((i) => i.code === 'W_FORMULA')?.message).toBe(
      'Formulas in Tasks will be saved as values: Task C2, Assigned D2, Predecessors E2, and 2 more columns',
    );
    r = read(templateWith([{ ID: 1, Task: f(1), Assigned: f(2), Predecessors: f(3), Remarks: f(5) }]));
    expect(r.issues.find((i) => i.code === 'W_FORMULA')?.message).toBe('Formulas in Tasks will be saved as values: Task C2, Assigned D2, Predecessors E2, and 1 more column');
  });
});

describe('formulas Excel hasn’t calculated yet — SPEC §4.7, §5.11', () => {
  /** A formula as a script writes it: `result` left out. */
  const f = (formula: string, result?: string | number | Date) => ({ formula, result }) as CellValue;
  const messages = (r: Read) => r.issues.map((i) => i.message);
  const OPEN_IN_EXCEL = 'Open the file in Excel and save it once, then open it here again';

  it('count as blank and are named in a warning; a result that is empty, and a calculated column, are not', async () => {
    const wb = await reload(
      templateWith([
        { ID: 1, Task: 'Isolate', 'Planned Start': utc(2026, 11, 2), 'Planned Duration': 1 },
        { ID: f('A2+1'), Task: 'Leak test', 'Planned Start': f('F2+3'), 'Planned Duration': 1, 'Planned Finish': f('F3+1'), Remarks: f('IF(1=2,"x","")', '') },
        { ID: 3, Task: 'Box up', 'Planned Start': f('F3+3'), 'Planned Duration': f('1+1', 2), Remarks: f('"after "&C3') },
      ]),
    );
    const r = read(wb);
    expect(r.issues.map((i) => i.severity)).toEqual(['info', 'warning']);
    expect(messages(r)).toEqual([
      'Formulas in Tasks will be saved as values: Planned Duration G4, Planned Finish H3, Remarks S3',
      // Its ID too: the task gets the next free one, and a link typed as a number may mean another task.
      `Formulas in Tasks that Excel hasn't calculated yet count as blank: ID A3, Planned Start F3:F4, Remarks S4. ${OPEN_IN_EXCEL}`,
    ]);
    expect(r.plan.tasks.map((t) => [t.id, t.plannedStart, t.remarks])).toEqual([[1, '2026-11-02', ''], [4, undefined, ''], [3, undefined, '']]);
  });

  it('as openpyxl writes them (an empty value) and as text without one', async () => {
    const book = templateWith([{ ID: 1, Task: 'Isolate', 'Planned Start': f('F9+3'), 'Planned Duration': 1, Remarks: f('"x"&1', 'x1') }]);
    const { wb } = await patched({ [TASKS]: (xml) => xml.replace('<f>F9+3</f>', '<f>F9+3</f><v></v>').replace('<v>x1</v>', '') }, await workbookBytes(book));
    expect(messages(read(wb))).toEqual([`Formulas in Tasks that Excel hasn't calculated yet count as blank: Planned Start F2, Remarks S2. ${OPEN_IN_EXCEL}`]);
  });

  it('a whole sheet of them: no task, but a reason; a major task’s dates are the app’s own', async () => {
    const rows = [1, 2].map((id) => ({ ID: id, Task: f(`Data!B${id}`), 'Planned Duration': f(`Data!C${id}`) }));
    const r = read(await reload(templateWith(rows)));
    expect(r.plan.tasks).toEqual([]);
    expect(messages(r)).toEqual([`Formulas in Tasks that Excel hasn't calculated yet count as blank: Task C2:C3, Planned Duration G2:G3. ${OPEN_IN_EXCEL}`]);
    const major = read(await reload(templateWith([{ ID: 1, Level: 1, Task: 'Pump P-1', 'Planned Start': f('MIN(F3:F9)') }, { ID: 2, Level: 2, Task: 'Isolate', 'Planned Start': utc(2026, 11, 2), 'Planned Duration': 1 }])));
    expect(messages(major)).toEqual(['Formulas in Tasks will be saved as values: Planned Start F2']);
  });

  it('dates in Holidays and names in Resources that are left out for this reason are named too', async () => {
    const wb = createTemplate();
    const [resources, holidays] = [findSheet(wb, 'Resources')!, findSheet(wb, 'Holidays')!];
    [resources.getCell('A2').value, resources.getCell('A3').value] = ['Crew A', f('Data!B2')];
    [holidays.getCell('A2').value, holidays.getCell('A3').value, holidays.getCell('A4').value] = [utc(2026, 12, 5), f('A2+1'), f('A3+1')];
    const r = read(await reload(wb));
    expect(messages(r)).toEqual([`Formulas in Resources that Excel hasn't calculated yet count as blank: Name A3. ${OPEN_IN_EXCEL}`, `Formulas in Holidays that Excel hasn't calculated yet count as blank: Date A3:A4. ${OPEN_IN_EXCEL}`]);
    expect([r.plan.resources.map((x) => x.name), r.plan.holidays.map((h) => h.date)]).toEqual([['Crew A'], ['2026-12-05']]);
  });
});

describe('Planned Duration with a day unit — SPEC §4.7', () => {
  it('"5 days", "3d", "4 วัน" are read as numbers (corrected) and saved as numbers', async () => {
    const wb = templateWith([
      { ID: 1, Task: 'A', 'Planned Start': '2026-11-02', 'Planned Duration': '5 days' },
      { ID: 2, Task: 'B', Predecessors: '1', 'Planned Duration': '3d' },
      { ID: 3, Task: 'C', Predecessors: '2', 'Planned Duration': '4.2 วัน' },
    ]);
    const r = read(wb);
    expect(r.plan.tasks.map((t) => t.plannedDuration)).toEqual([5, 3, 4]);
    expect(codes(r)).toEqual([]);
    expect(r.changes.filter((c) => c.field === 'Planned Duration').map((c) => [c.from, c.to, c.reason])).toEqual([
      ['5 days', 5, 'Unit removed'],
      ['3d', 3, 'Unit removed'],
      ['4.2 วัน', 4, 'Unit removed, rounded to half a day'],
    ]);
    expect(computePlan(r.plan).tasks.at(-1)?.plannedFinish).toBe('2026-11-13');
    const saved = await save(wb, r);
    expect([2, 3, 4].map((row) => taskCell(saved, row, 'plannedDuration').value)).toEqual([5, 3, 4]);
  });

  it('more than 3650 days is a warning, blank for calculation, and the cell is written back unchanged', async () => {
    const wb = templateWith([{ ID: 1, Task: 'A', 'Planned Duration': 46000 }]);
    const r = read(wb);
    expect(r.issues.map((i) => i.message)).toEqual(['Task 1: "46000" in Planned Duration is not a valid number']);
    expect(task(r, 1).plannedDuration).toBeUndefined();
    expect(taskCell(await save(wb, r), 2, 'plannedDuration').value).toBe(46000);
  });
});

describe('Buddhist-era years — SPEC §4.7', () => {
  it('in Tasks: converted with a Change, and saved as a Western date', async () => {
    const wb = templateWith([{ ID: 1, Task: 'A', 'Planned Start': '2/11/2569', 'Actual Start': '2 พ.ย. 69' }]);
    const r = read(wb);
    expect(task(r, 1)).toMatchObject({ plannedStart: '2026-11-02', actualStart: '2026-11-02' });
    expect(codes(r)).toEqual([]);
    expect(r.changes.filter((c) => c.taskId === 1).map((c) => [c.field, c.from, c.to, c.reason])).toEqual([
      ['Planned Start', '2/11/2569', '2026-11-02', 'Buddhist-era year converted'],
      ['Actual Start', '2 พ.ย. 69', '2026-11-02', 'Buddhist-era year converted'],
    ]);
    expect(taskCell(await save(wb, r), 2, 'plannedStart').value).toEqual(utc(2026, 11, 2));
  });

  it('in the Project sheet: converted with a Change; in Holidays: kept quietly (that sheet is never written)', () => {
    const wb = createTemplate();
    findSheet(wb, 'Project')!.getCell('B5').value = '15/10/2569';
    findSheet(wb, 'Holidays')!.addRow([utc(2569, 12, 5), 'วันพ่อ']).getCell(1).numFmt = 'dd-mmm-yy';
    findSheet(wb, 'Holidays')!.addRow(['13 เม.ย. 2569', 'สงกรานต์']);
    const r = read(wb);
    expect(r.plan.project.statusDate).toBe('2026-10-15');
    expect(r.changes).toContainEqual({ field: 'Status Date', from: '15/10/2569', to: '2026-10-15', kind: 'corrected', reason: 'Buddhist-era year converted' });
    expect(r.plan.holidays).toEqual([
      { date: '2026-12-05', description: 'วันพ่อ' },
      { date: '2026-04-13', description: 'สงกรานต์' },
    ]);
    expect(r.issues).toEqual([]);
    expect(r.changes.filter((c) => c.field.startsWith('Holidays'))).toEqual([]);
  });
});

describe('columns: the app’s own headers come before their other names — SPEC §4.3', () => {
  it('a column "No", "Notes" or "Duration" left of the real one is one of the user’s own', async () => {
    const wb = bareTasks(
      ['No', 'ID', 'Notes', 'Task', 'Duration', 'Planned Duration', 'Predecessors', 'Remarks'],
      [[1, 4, 'n1', 'Pump', 9, 2, null, 'r1'], [2, 5, 'n2', 'Leak test', 9, 1, '4', 'r2']],
    );
    const r = read(await reload(wb));
    expect(r.plan.tasks.map((t) => [t.id, t.name, t.plannedDuration, t.predecessorsText, t.remarks, t.extra])).toEqual([
      [4, 'Pump', 2, '', 'r1', { 'No (A)': 1, 'Notes (C)': 'n1', 'Duration (E)': 9 }],
      [5, 'Leak test', 1, '4', 'r2', { 'No (A)': 2, 'Notes (C)': 'n2', 'Duration (E)': 9 }],
    ]);
    expect(r.issues.filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('of two other names the first one is used', () => {
    const r = read(bareTasks(['No', '#', 'Name'], [[7, 1, 'A']]));
    expect(r.plan.tasks.map((t) => [t.id, t.name, t.extra])).toEqual([[7, 'A', { '# (B)': 1 }]]);
  });
});

describe('text in the ID column — SPEC §4.3', () => {
  const book = (first: string, rows: CellValue[][]) => reload(bareTasks([first, 'Task', 'Planned Duration', 'Status'], rows));

  it('a heading or a remark typed there becomes a task with that name, so Save keeps it', async () => {
    const wb = await book('ID', [['PHASE 1 - PREPARATION'], [1, 'Erect scaffold', 2], ['งานรื้อถอน'], [2, 'Open manhole', 1], ['Note: all times are local']]);
    const r = read(wb);
    const names = ['PHASE 1 - PREPARATION', 'Erect scaffold', 'งานรื้อถอน', 'Open manhole', 'Note: all times are local'];
    expect(r.plan.tasks.map((t) => [t.id, t.name])).toEqual([[3, names[0]], [1, names[1]], [4, names[2]], [2, names[3]], [5, names[4]]]);
    expect(codes(r)).toEqual([]);
    expect(r.changes.filter((c) => c.field === 'ID').map((c) => [c.from, c.to, c.kind])).toEqual([[undefined, 3, 'filled'], [undefined, 4, 'filled'], [undefined, 5, 'filled']]);
    const saved = await save(wb, r);
    expect([2, 3, 4, 5, 6].map((row) => taskCell(saved, row, 'name').value)).toEqual(names);
  });

  const named = (r: Read) => r.plan.tasks.map((t) => [t.id, t.name]);
  /** A task of one day. */
  const item = (id: CellValue, name: string): CellValue[] => [id, name, 1];

  it('numbers are rows numbered ahead: no tasks', async () => {
    const r = read(await book('ID', [item(1, 'Isolate'), [2], ['4.'], ['1.1'], ['1.1.26'], ['1000'], ['-']]));
    expect([named(r), codes(r)]).toEqual([[[1, 'Isolate']], []]);
  });

  it('a code alone in its row is the tag of what the tasks below it are about, and a task with that name', async () => {
    const tags = await book('ID', [['P-201'], item(1, 'Isolate'), ['E-101'], item(2, 'Leak test'), ['K-7']]);
    expect(named(read(tags))).toEqual([[3, 'P-201'], [1, 'Isolate'], [4, 'E-101'], [2, 'Leak test'], [5, 'K-7']]);
    const saved = await save(tags);
    expect([2, 4, 6].map((row) => taskCell(saved, row, 'name').value)).toEqual(['P-201', 'E-101', 'K-7']);
    // One task with a tag for its ID doesn't make tags the plan's IDs.
    expect(named(read(await book('ID', [item(null, 'Isolate'), item('P-201', 'Overhaul'), ['P-202'], item(null, 'Leak test')])))).toEqual([[1, 'Isolate'], [2, 'Overhaul'], [3, 'P-202'], [4, 'Leak test']]);
    // Tags without work below them yet, and a list of nothing but tags.
    expect(named(read(await book('ID', [item(1, 'Isolate'), ['P-201'], ['P-202']])))).toEqual([[1, 'Isolate'], [2, 'P-201'], [3, 'P-202']]);
    expect(named(read(await book('ID', [['E-101'], ['P-201'], ['P-202']])))).toEqual([[1, 'E-101'], [2, 'P-201'], [3, 'P-202']]);
  });

  it('nor is it one of the tasks’ codes where those have another form: numbered under the tag, or E1 beside the exchanger E-101', async () => {
    const wb = await book('ID', [['P-201'], item('P-201-01', 'Isolate'), ['P-201-02'], ['P-202'], item('P-202-01', 'Leak test'), ['A1'], item('A1.1', 'Box up')]);
    const r = read(wb);
    expect(named(r)).toEqual([[1, 'P-201'], [2, 'Isolate'], [3, 'P-202'], [4, 'Leak test'], [5, 'A1'], [6, 'Box up']]);
    expect(named(read(await save(wb, r)))).toEqual(named(r));
    expect(named(read(await book('ID', [item('E1', 'Isolate'), ['E-101'], item('E2', 'Leak test'), ['E3']])))).toEqual([[1, 'Isolate'], [2, 'E-101'], [3, 'Leak test']]);
  });

  it('but a row numbered ahead where the tasks have such codes for IDs, also below them once Save has given those numbers', async () => {
    const wb = await book('ID', [item('T-01', 'Isolate'), ['T-02'], ['P-201'], item('T-03', 'Leak test'), ['T-04'], ['T-05']]);
    const r = read(wb);
    expect(named(r)).toEqual([[1, 'Isolate'], [2, 'P-201'], [3, 'Leak test']]);
    const saved = await save(wb, r);
    expect([2, 3, 4, 5, 6, 7].map((row) => taskCell(saved, row, 'id').value)).toEqual([1, 2, 3, null, 'T-04', 'T-05']);
    expect(named(read(saved))).toEqual(named(r));
    // The last one left is the next number; any other code there is a tag.
    const left = await save(await book('ID', [item('T-01', 'Isolate'), item('T-02', 'Leak test'), ['T-03']]));
    expect(named(read(left))).toEqual([[1, 'Isolate'], [2, 'Leak test']]);
    taskCell(left, 4, 'id').value = 'P-203';
    expect(named(read(left))).toEqual([[1, 'Isolate'], [2, 'Leak test'], [3, 'P-203']]);
  });

  it('one row numbered ahead stays out after Save too, with headings above it (they have no number of their own) and after a task is deleted', async () => {
    const tasks = [item('T-01', 'Isolate'), item('T-02', 'Open'), item('T-03', 'Clean'), item('T-04', 'Leak test')];
    const heads: CellValue[][] = [['PHASE 1 - OPEN'], ['PHASE 2 - CLOSE']];
    for (const rows of [[heads[0]!, ...tasks], [heads[0]!, ...tasks.slice(0, 2), heads[1]!, ...tasks.slice(2)]]) {
      const wb = await book('ID', [...rows, ['T-05']]);
      const r = read(wb);
      expect(named(r)).toHaveLength(rows.length);
      expect(named(read(await save(wb, r)))).toEqual(named(r));
    }
    // Its row is what it was: the deleted task's row is left blank above it.
    const wb = await book('ID', [...tasks, ['T-05']]);
    const r = read(wb);
    const deleted = await save(wb, { ...r, plan: { ...r.plan, tasks: r.plan.tasks.slice(0, 3) } });
    expect(named(read(deleted))).toEqual([[1, 'Isolate'], [2, 'Open'], [3, 'Clean']]);
    // A number below that of the tasks for sure (each has a crew), or above its row's, is a tag.
    const crew = (n: number): CellValue[] => [n, `Task ${n}`, 'Crew A'];
    const saved = await save(await reload(bareTasks(['ID', 'Task', 'Assigned'], [crew(1), crew(2), crew(3)])));
    for (const [tag, tasks] of [['T-04', 3], ['T-03', 4], ['P-7', 4]] as const) {
      taskCell(saved, 5, 'id').value = tag;
      expect([tag, named(read(saved)).length]).toEqual([tag, tasks]);
    }
  });

  it('a heading with a number in it, a date or a time is one too, and Save writes it as text', async () => {
    const heads: [CellValue, string][] = [['Day 1', 'Day 1'], ['กะ 2', 'กะ 2'], ['โซน 1', 'โซน 1'], ['Bay 4', 'Bay 4'], [utc(2026, 11, 2), '2026-11-02'], [new Date(Date.UTC(2026, 10, 2, 19)), '2026-11-02 19:00'], ['3/11/2026', '3/11/2026'], ['05.11.2026', '05.11.2026'], ['7/11', '7/11'], [new Date(Date.UTC(1899, 11, 30, 19)), '19:00']];
    for (const [head, text] of heads) {
      const wb = await book('ID', [[head], item(1, 'Isolate')]);
      const r = read(wb);
      expect(named(r)).toEqual([[2, text], [1, 'Isolate']]);
      const saved = await save(wb, r);
      expect(taskCell(saved, 2, 'name').value).toBe(text);
      expect(named(read(saved))).toEqual(named(r));
    }
  });

  it('an Excel error is no name: IDs by formula below a deleted row', async () => {
    const wb = await book('ID', [item(1, 'Isolate'), item(2, 'Leak test'), [{ formula: '#REF!+1', result: { error: '#REF!' } }], [{ error: '#N/A' }], ['#REF!']]);
    expect(named(read(wb))).toEqual([[1, 'Isolate'], [2, 'Leak test']]);
  });

  it('beside dates or a crew it is still the task’s name; an ID of the plan’s own kind isn’t', async () => {
    const wb = await reload(bareTasks(['ID', 'Task', 'Assigned', 'Planned Start', 'Planned Finish'], [['PHASE 1 - PREPARATION', null, null, utc(2026, 11, 2), utc(2026, 11, 6)], [1, 'Isolate', 'Crew A'], ['งานปิดฝา', null, 'Crew A'], ['P-201', null, 'Crew A'], [5, null, 'Crew A']]));
    const r = read(wb);
    expect(named(r)).toEqual([[6, 'PHASE 1 - PREPARATION'], [1, 'Isolate'], [7, 'งานปิดฝา'], [8, 'P-201'], [5, '(Untitled)']]);
    expect(r.changes.filter((c) => c.field === 'ID').map((c) => [c.from, c.to, c.kind])).toEqual([[undefined, 6, 'filled'], [undefined, 7, 'filled'], [undefined, 8, 'filled']]);
    expect(r.issues.map((i) => i.message)).toEqual(['Row 6 has data but no task name']);
    const saved = await save(wb, r);
    expect([2, 4, 5].map((row) => [taskCell(saved, row, 'name').value, taskCell(saved, row, 'assigned').value])).toEqual([['PHASE 1 - PREPARATION', null], ['งานปิดฝา', 'Crew A'], ['P-201', 'Crew A']]);
    const coded = read(await reload(bareTasks(['ID', 'Task', 'Assigned'], [['T-01', 'Isolate', 'Crew A'], ['T-02', null, 'Crew A']])));
    expect(named(coded)).toEqual([[1, 'Isolate'], [2, '(Untitled)']]);
  });

  it('text alone in its row in the Level column is a heading too; a number beside it stays the ID', async () => {
    const wb = await reload(bareTasks(['ID', 'Level', 'Task', 'Planned Duration'], [[null, 'MECHANICAL WORKS'], [1, 1, 'Isolate', 1], [7, 'โซน 2'], [2, 1, 'Leak test', 1], [null, 2]]));
    const r = read(wb);
    expect(named(r)).toEqual([[8, 'MECHANICAL WORKS'], [1, 'Isolate'], [7, 'โซน 2'], [2, 'Leak test']]);
    expect(codes(r)).toEqual([]);
    const saved = await save(wb, r);
    expect([2, 4].map((row) => [taskCell(saved, row, 'level').value, taskCell(saved, row, 'name').value])).toEqual([[1, 'MECHANICAL WORKS'], [1, 'โซน 2']]);
    // Levels typed as L1 and L2 are codes of the tasks: alone they are a row prepared ahead.
    expect(named(read(await reload(bareTasks(['ID', 'Level', 'Task'], [[1, 'L1', 'Isolate'], [2, 'L2', 'Leak test'], [null, 'L1']]))))).toEqual([[1, 'Isolate'], [2, 'Leak test']]);
  });

  it('without a Task column the text is the name as well, so Save keeps it', async () => {
    const wb = await reload(bareTasks(['ID', 'Activity', 'Planned Duration'], [['PHASE 1 - PREPARATION'], [1, 'Isolate', 1], ['PHASE 2', null, 2], [2, 'Leak test', 1]]));
    const r = read(wb);
    expect(codes(r)).toEqual(['E_NO_TASK_HEADER']);
    expect(named(r)).toEqual([[3, 'PHASE 1 - PREPARATION'], [1, '(Untitled)'], [4, 'PHASE 2'], [2, '(Untitled)']]);
    const saved = await save(wb, r);
    expect([2, 3, 4].map((row) => taskCell(saved, row, 'name').value)).toEqual(['PHASE 1 - PREPARATION', '(Untitled)', 'PHASE 2']);
    expect(tasksSheet(saved).getCell('B3').value).toBe('Isolate');
  });
});

describe('headings two rows high — SPEC §4.3, §4.8', () => {
  it('cells merged over rows 1 and 2 are headings; Save parts them and row 2 gets the first task', async () => {
    const wb = bareTasks(['ID', 'Task', 'Planned Duration', 'Area'], [[], [1, 'A', 2, 'North'], [2, 'B', 3, 'South']]);
    for (let c = 1; c <= 4; c++) tasksSheet(wb).mergeCells(1, c, 2, c);
    const file = await reload(wb);
    const r = read(file);
    expect(r.plan.tasks.map((t) => [t.id, t.name, t.plannedDuration, t.extra])).toEqual([[1, 'A', 2, { Area: 'North' }], [2, 'B', 3, { Area: 'South' }]]);
    expect(r.issues.find((i) => i.code === 'W_MERGED_CELLS')?.message).toContain('A1:A2');
    expect(r.splits).toBe(true); // asked about before the first Save
    const saved = tasksSheet(await save(file, r));
    expect([1, 2, 3, 4].map((n) => [saved.getCell(n, 1).value, saved.getCell(n, 2).value, saved.getCell(n, 4).value])).toEqual([['ID', 'Task', 'Area'], [1, 'A', 'North'], [2, 'B', 'South'], [null, null, null]]);
  });

  it('so are they on Resources and Holidays, whose merges stay: no resource called "Name", no date called "Date"', async () => {
    const wb = createTemplate();
    const [resources, holidays] = [findSheet(wb, 'Resources')!, findSheet(wb, 'Holidays')!];
    for (const ws of [resources, holidays]) for (let c = 1; c <= 3; c++) if (ws.getCell(1, c).value !== null) ws.mergeCells(1, c, 2, c);
    [resources.getCell('A3').value, resources.getCell('B3').value] = ['Crew A', 'Team'];
    [holidays.getCell('A3').value, holidays.getCell('B3').value] = [utc(2026, 12, 5), 'Company day'];
    const file = await reload(wb);
    const r = read(file);
    expect(r.issues).toEqual([]);
    expect(r.plan.resources.map((x) => [x.name, x.type])).toEqual([['Crew A', 'Team']]);
    expect(r.plan.holidays).toEqual([{ date: '2026-12-05', description: 'Company day' }]);
    r.plan.resources.push({ name: 'Crew B' });
    r.plan.holidays.push({ date: '2026-12-10', description: '' });
    const saved = await save(file, r);
    const cells = (name: string) => [1, 2, 3, 4].map((n) => findSheet(saved, name)!.getCell(n, 1)).map((cell) => [cell.value, cell.isMerged]);
    expect(cells('Resources')).toEqual([['Name', true], ['Name', true], ['Crew A', false], ['Crew B', false]]);
    expect(cells('Holidays')).toEqual([['Date', true], ['Date', true], [utc(2026, 12, 5), false], [utc(2026, 12, 10), false]]);
    expect(read(saved).issues).toEqual([]);
  });
});
