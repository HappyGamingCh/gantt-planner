// Hours plans in the workbook (SPEC §4.2, §4.7, §4.8, §5.14): the Project fields, times in dates, durations in hours.
import { describe, expect, it } from 'vitest';
import { computePlan } from '../../src/engine/compute';
import type { CellValue } from '../../src/excel/exceljs';
import { findSheet, readTasksHeader } from '../../src/excel/schema';
import { bareTasks, read, save, taskCell, tasksSheet, templateWith } from './helpers';

const at = (h: number, m = 0) => h * 60 + m;
const day = (iso: string, h = 0, m = 0) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)), h, m));
const MON = '2026-11-02';

/** The template with the hours fields in its Project sheet. */
function hoursPlan(rows: Record<string, CellValue>[], fields: Record<string, CellValue> = {}) {
  const wb = templateWith(rows);
  const ws = findSheet(wb, 'Project')!;
  const all = { 'Duration Unit': 'Hours', 'Hours per Day': 8, 'Work Starts': '08:00', Break: '12:00-13:00', ...fields };
  for (const [field, value] of Object.entries(all)) ws.addRow([field, value]);
  return wb;
}

describe('reading an hours plan — §4.7', () => {
  it('the Project sheet’s unit and hours; a status time', () => {
    const wb = hoursPlan([{ ID: 1, Task: 'A', 'Planned Duration': 1 }]);
    findSheet(wb, 'Project')!.getCell('B5').value = day(MON, 13, 30); // Status Date
    const r = read(wb);
    expect(r.plan.project.time).toEqual({ unit: 'Hours', hoursPerDay: 8, workStart: at(8), breakStart: at(12), breakEnd: at(13) });
    expect(r.plan.project.statusTime).toBe(at(13, 30));
    expect(r.issues.map((i) => i.code)).toEqual([]);
  });

  it('times in dates; durations in hours, with h and d units', () => {
    const wb = hoursPlan([
      { ID: 1, Task: 'A', 'Planned Start': day(MON, 10, 30), 'Planned Duration': '5h' },
      { ID: 2, Task: 'B', 'Planned Start': day(MON), 'Planned Duration': '2d' },
      { ID: 3, Task: 'C', 'Planned Start': day(MON), 'Planned Duration': 2.4, 'Actual Start': day(MON, 9), 'Actual Finish': day(MON, 11) },
    ]);
    const r = read(wb);
    expect(r.plan.tasks.map((t) => [t.plannedStart, t.plannedStartTime, t.plannedDuration])).toEqual([
      [MON, at(10, 30), 5],
      [MON, undefined, 16],
      [MON, undefined, 2],
    ]);
    expect(r.plan.tasks[2]).toMatchObject({ actualStartTime: at(9), actualFinishTime: at(11) });
    expect(r.plan.tasks[0]!.plannedStartPM).toBeUndefined(); // the 12:00 rule is a days plan's
    expect(r.changes).toContainEqual(expect.objectContaining({ taskId: 3, field: 'Planned Duration', reason: 'Rounded to a whole hour' }));
  });

  it('unreadable fields: a warning, a fallback, the text kept', async () => {
    const wb = hoursPlan([{ ID: 1, Task: 'A', 'Planned Duration': 1 }], { 'Hours per Day': 'eight', Break: 'lunch' });
    const r = read(wb);
    expect(r.issues.map((i) => i.message)).toEqual([
      'Project sheet: Hours per Day "eight" can\'t be read, so 8 is used. Set it in Settings › General',
      'Project sheet: Break "lunch" can\'t be read, so no break is used. Set it in Settings › General',
    ]);
    expect(r.plan.project.time).toEqual({ unit: 'Hours', hoursPerDay: 8, workStart: at(8) });
    const values = (await save(wb)).getWorksheet('Project')!.getColumn(2).values;
    expect(values).toContain('eight');
    expect(values).toContain('lunch');
  });

  it('an unknown unit is Days; an unreadable start, or a day past midnight, starts early enough', () => {
    const unit = read(hoursPlan([{ ID: 1, Task: 'A', 'Planned Duration': 1 }], { 'Duration Unit': 'weeks' }));
    expect(unit.plan.project.time?.unit).toBe('Days');
    expect(unit.issues.map((i) => i.message)).toEqual(['Project sheet: Duration Unit "weeks" can\'t be read, so Days is used. Set it in Settings › General']);
    const start = read(hoursPlan([{ ID: 1, Task: 'A', 'Planned Duration': 1 }], { 'Work Starts': 'early' }));
    expect(start.plan.project.time?.workStart).toBe(at(8));
    expect(start.issues.map((i) => i.message)).toEqual(['Project sheet: Work Starts "early" can\'t be read, so 08:00 is used. Set it in Settings › General']);
    const late = read(hoursPlan([{ ID: 1, Task: 'A', 'Planned Duration': 1 }], { 'Hours per Day': 10, 'Work Starts': '16:00', Break: '' }));
    expect(late.plan.project.time).toMatchObject({ hoursPerDay: 10, workStart: at(14) });
    expect(late.issues.map((i) => i.message)).toEqual(['Project sheet: Work Starts "16:00" can\'t be read, so 14:00 is used. Set it in Settings › General']);
  });

  it('a file without Duration Unit is a days plan and gets no hours fields', async () => {
    const wb = templateWith([{ ID: 1, Task: 'A', 'Planned Duration': 1 }]);
    expect(read(wb).plan.project.time).toBeUndefined();
    const fields = (await save(wb)).getWorksheet('Project')!.getColumn(1).values;
    expect(fields).not.toContain('Duration Unit');
  });
});

describe('writing an hours plan — §4.8', () => {
  it('dates with their time and a date-time format; Variance (h); the hours fields; read back the same', async () => {
    const wb = hoursPlan([
      { ID: 1, Task: 'A', 'Planned Start': day(MON, 11), 'Planned Duration': 3 },
      { ID: 2, Task: 'B', Predecessors: '1+1d', 'Planned Duration': 2 },
    ]);
    const first = read(wb);
    const saved = await save(wb, first);
    const ws = tasksSheet(saved);
    expect(taskCell(saved, 2, 'plannedFinish').value).toEqual(day(MON, 15));
    expect(taskCell(saved, 2, 'plannedFinish').numFmt).toBe('dd-mmm-yy hh:mm');
    expect(taskCell(saved, 3, 'plannedStart').value).toEqual(day('2026-11-03', 15)); // one working day (8 h) after 15:00
    expect(taskCell(saved, 3, 'predecessors').value).toBe('1FS+1d');
    expect(ws.getCell(1, readTasksHeader(ws).known.get('variance')!).value).toBe('Variance (h)');
    const project = saved.getWorksheet('Project')!;
    const rows = new Map<CellValue, CellValue>();
    project.eachRow((row) => rows.set(row.getCell(1).value, row.getCell(2).value));
    expect([rows.get('Duration Unit'), rows.get('Hours per Day'), rows.get('Work Starts'), rows.get('Break')]).toEqual(['Hours', 8, '08:00', '12:00-13:00']);

    const again = read(saved);
    expect(again.plan.tasks.map((t) => [t.plannedStart, t.plannedStartTime, t.plannedDuration])).toEqual([
      [MON, at(11), 3],
      ['2026-11-03', at(15), 2],
    ]);
    expect(computePlan(again.plan).tasks.map((t) => [t.plannedFinish, t.plannedFinishTime])).toEqual(computePlan(first.plan).tasks.map((t) => [t.plannedFinish, t.plannedFinishTime]));
  });

  it('keeps an input time while its hour is the same (10:30 stays in the 10:00 hour)', async () => {
    const wb = hoursPlan([{ ID: 1, Task: 'A', 'Planned Start': day(MON, 10, 30), 'Planned Duration': 1 }]);
    expect(taskCell(await save(wb), 2, 'plannedStart').value).toEqual(day(MON, 10, 30));
  });

  it('a day that runs to midnight ends at 23:59 on its own date', async () => {
    const wb = bareTasks(['ID', 'Task', 'Planned Start', 'Planned Duration'], [[1, 'A', day(MON), 24]]);
    const ws = wb.addWorksheet('Project');
    ws.addRow(['Duration Unit', 'Hours']);
    ws.addRow(['Hours per Day', 24]);
    const saved = await save(wb);
    expect(taskCell(saved, 2, 'plannedFinish').value).toEqual(day(MON, 23, 59));
    expect(read(saved).plan.tasks[0]).toMatchObject({ plannedFinish: MON, plannedFinishTime: at(23, 59) });
    expect(computePlan(read(saved).plan).tasks[0]).toMatchObject({ plannedFinish: MON, plannedFinishTime: at(24) });
  });
});

describe('date-only input dates in an hours plan — §4.8', () => {
  it('stay plain dates: Excel shows no 00:00 the app doesn’t use', async () => {
    const wb = hoursPlan([{ ID: 1, Task: 'A', 'Planned Start': day(MON), 'Planned Duration': 3, 'Actual Start': day(MON), 'Progress (%)': 50 }], { Mode: 'Track', 'Status Date': day(MON, 17) });
    const saved = await save(wb);
    expect(taskCell(saved, 2, 'actualStart').numFmt).toBe('dd-mmm-yy');
    expect(taskCell(saved, 2, 'plannedFinish').numFmt).toBe('dd-mmm-yy hh:mm');
  });
});

describe('date columns in an hours plan — §4.8', () => {
  it('are widened to show the time, never narrowed', async () => {
    const wb = hoursPlan([{ ID: 1, Task: 'A', 'Planned Start': day(MON), 'Planned Duration': 3 }]);
    const ws = tasksSheet(wb);
    const col = (f: 'plannedStart' | 'plannedFinish') => readTasksHeader(ws).known.get(f)!;
    ws.getColumn(col('plannedFinish')).width = 22;
    const saved = tasksSheet(await save(wb));
    expect(saved.getColumn(col('plannedStart')).width).toBe(16);
    expect(saved.getColumn(col('plannedFinish')).width).toBe(22);
  });
});
