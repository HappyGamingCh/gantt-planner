// Hours plans in the workbook (SPEC §4.2, §4.7, §4.8, §5.14): the Project fields, times in dates, durations in hours.
import { describe, expect, it } from 'vitest';
import { computePlan } from '../../src/engine/compute';
import { validationsOf, type Cell, type CellValue, type Workbook } from '../../src/excel/exceljs';
import { findSheet, readTasksHeader } from '../../src/excel/schema';
import { calculatedChanges } from '../../src/excel/write';
import { editTask, setMode } from '../../src/store/edit';
import { confirmPlanMode } from '../../src/store/mode';
import { applySettings, resourceDrafts } from '../../src/store/settings';
import { useStore } from '../../src/store/store';
import { load, state } from '../store/editHelpers';
import { TODAY, bareTasks, raw, read, reload, save, savedBytes, taskCell, tasksSheet, templateWith } from './helpers';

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

/** The value cell of a Project field. */
function projectCell(wb: Workbook, field: string): Cell {
  const ws = findSheet(wb, 'Project')!;
  for (let n = 1; n <= ws.rowCount; n++) if (ws.getCell(n, 1).value === field) return ws.getCell(n, 2);
  throw new Error(`No field ${field}`);
}
const ONE = [{ ID: 1, Task: 'A', 'Planned Duration': 1 }];
const setFormat = (cell: Cell, numFmt: string) => (cell.style = { ...cell.style, numFmt }); // a new style object: ExcelJS shares them between cells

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

  it('a blank start is 08:00, or the latest one a longer day can have, and nothing to report; an unreadable one gives one message', async () => {
    for (const [hoursPerDay, start] of [[8, 8], [16, 8], [17, 7], [20, 4], [24, 0]] as const) {
      const wb = await reload(hoursPlan(ONE, { 'Hours per Day': hoursPerDay, 'Work Starts': null, Break: null }));
      for (const r of [read(wb), read(await save(wb))]) expect([r.plan.project.time?.workStart, r.issues]).toEqual([at(start), []]);
    }
    for (const [typed, hoursPerDay, used] of [['early', 20, '04:00'], [8, 17, '07:00'], ['19:00', 8, '16:00'], ['24:00', 24, '00:00']] as const) {
      const wb = await reload(hoursPlan(ONE, { 'Hours per Day': hoursPerDay, 'Work Starts': typed, Break: null }));
      const r = read(wb);
      expect(r.issues.map((i) => i.message)).toEqual([`Project sheet: Work Starts "${typed}" can't be read, so ${used} is used. Set it in Settings › General`]);
      expect(projectCell(await save(wb, r), 'Work Starts').value).toBe(typed);
    }
  });

  it('a unit called "constructor", a word every object has, is an unknown one', () => {
    const r = read(hoursPlan(ONE, { 'Duration Unit': 'constructor' }));
    expect(r.plan.project.time?.unit).toBe('Days');
    expect(r.issues.map((i) => i.message)).toEqual(['Project sheet: Duration Unit "constructor" can\'t be read, so Days is used. Set it in Settings › General']);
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

  it('Changes and the rule on Planned Duration name the unit of the plan, in days again too', async () => {
    const wb = hoursPlan([{ ID: 1, Task: 'A', 'Planned Start': day(MON), 'Planned Duration': 8 }]);
    const names = (r: ReturnType<typeof read>) => calculatedChanges(r.plan.tasks, r.layout, computePlan(r.plan)).map((c) => c.field).filter((name) => name.startsWith('Variance'));
    const rule = async (book: Workbook) => validationsOf(tasksSheet(await raw(await savedBytes(await reload(book))))).model.G2?.error;
    expect([names(read(wb)), await rule(wb)]).toEqual([['Variance (h)'], 'Enter whole hours (0 = milestone).']);
    projectCell(wb, 'Duration Unit').value = 'Days';
    expect([names(read(wb)), await rule(wb)]).toEqual([['Variance (d)'], 'Enter working days, in steps of 0.5 (0 = milestone).']);
  });

  it('a plan back in days after a Save in hours (undo) says so in the file, and its durations are days again', async () => {
    const wb = templateWith([{ ID: 1, Task: 'A', 'Planned Start': day(MON), 'Planned Duration': 3 }]);
    const days = read(wb);
    const hours = read(wb);
    hours.plan.project.time = { unit: 'Hours', hoursPerDay: 8, workStart: at(8) };
    hours.plan.tasks[0] = { ...hours.plan.tasks[0]!, plannedDuration: 24 };
    const saved = await save(wb, hours);
    expect(read(saved).plan.tasks[0]!.plannedDuration).toBe(24);
    const back = read(await save(saved, days));
    expect(back.plan.project.time?.unit).toBe('Days');
    expect(back.plan.tasks[0]!.plannedDuration).toBe(3);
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
    const again = read(saved).plan;
    expect(again.tasks[0]).toMatchObject({ plannedFinish: MON, plannedFinishTime: at(24) }); // read back as the day's end
    const result = computePlan(again);
    expect(result.tasks[0]).toMatchObject({ plannedFinish: MON, plannedFinishTime: at(24) });
    expect([result.changes, result.issues]).toEqual([[], []]); // so the file opens without a change
  });

  it('opened again, a day that runs to midnight says nothing of changes, whatever hour it starts', async () => {
    for (const [hoursPerDay, start] of [[24, '00:00'], [12, '12:00']] as const) {
      const rows = [
        { ID: 1, Task: 'A', 'Planned Start': day(MON), 'Planned Duration': hoursPerDay },
        { ID: 2, Task: 'B', Predecessors: '1', 'Planned Duration': 5 },
        { ID: 3, Task: 'C', Predecessors: '1', 'Planned Duration': 0 },
      ];
      const saved = await save(hoursPlan(rows, { 'Hours per Day': hoursPerDay, 'Work Starts': start, Break: null }));
      const r = read(saved);
      const result = computePlan(r.plan);
      expect([r.changes, result.changes, result.issues, calculatedChanges(r.plan.tasks, r.layout, result)]).toEqual([[], [], [], []]);
    }
  });

  it('a finish and a status time at 00:00 are the end of the day before, in the file and opened again', async () => {
    for (const [hoursPerDay, start] of [[24, '00:00'], [8, '08:00']] as const) {
      const rows = [
        { ID: 1, Task: 'Pump', 'Planned Start': day(MON), 'Planned Duration': hoursPerDay, 'Actual Start': day(MON), 'Progress (%)': 100 },
        { ID: 2, Task: 'Test run', Predecessors: '1', 'Planned Duration': 4 },
      ];
      const r = read(hoursPlan(rows, { Mode: 'Track', 'Hours per Day': hoursPerDay, 'Work Starts': start, Break: null }));
      const { plan } = r;
      Object.assign(plan.tasks[0]!, { actualFinish: '2026-11-03', actualFinishTime: 0 });
      Object.assign(plan.project, { statusDate: '2026-11-03', statusTime: 0, mode: 'Track' });
      const inTheApp = computePlan(plan);
      const saved = await save(hoursPlan(rows, { 'Hours per Day': hoursPerDay, 'Work Starts': start, Break: null }), r);
      expect([taskCell(saved, 2, 'actualFinish').value, projectCell(saved, 'Status Date').value]).toEqual([day(MON, 23, 59), day(MON, 23, 59)]);
      const again = computePlan(read(saved).plan);
      const facts = ({ tasks, summary }: typeof again) => [tasks.map((t) => [t.actualDuration, t.variance, t.status, t.forecastStart, t.forecastStartTime]), summary.plannedPct, summary.actualPct];
      expect(facts(again)).toEqual(facts(inTheApp));
      // The finish itself: after the last hour it is shown as it was given (§5.14), 3 Nov 00:00 in the app and 2 Nov 23:59
      // from the file; at the end of a day that runs to midnight, as that day's 24:00.
      const finish = ({ tasks: [t] }: typeof again) => [t!.forecastFinish, t!.forecastFinishTime];
      expect([inTheApp, again].map(finish)).toEqual(hoursPerDay === 24 ? [[MON, at(24)], [MON, at(24)]] : [['2026-11-03', 0], [MON, at(23, 59)]]);
    }
  });

  it('an actual time corrected inside its hour is saved; one the user didn’t change stays as it was typed', async () => {
    // [the cell as opened, the time in the app then, the cell saved]
    const corrections: [CellValue, number | undefined, Date][] = [
      [day(MON, 10), at(10, 45), day(MON, 10, 45)],
      [day(MON, 8, 20), at(8, 40), day(MON, 8, 40)],
      [day(MON), at(8, 30), day(MON, 8, 30)], // the date alone in the file
      [day(MON, 19), at(21), day(MON, 21)], // overtime
      [day(MON, 10, 45), undefined, day(MON)], // the date alone now
      [new Date(Date.UTC(2026, 10, 2, 10, 45, 20)), at(10, 45), new Date(Date.UTC(2026, 10, 2, 10, 45, 20))], // unchanged, with its seconds
    ];
    for (const [cell, time, saved] of corrections) {
      for (const field of ['actualStart', 'actualFinish'] as const) {
        const dates = { 'Actual Start': field === 'actualStart' ? cell : day(MON, 7), ...(field === 'actualFinish' ? { 'Actual Finish': cell } : {}) };
        const wb = await reload(hoursPlan([{ ID: 1, Task: 'Leak test', 'Planned Start': day(MON), 'Planned Duration': 8, 'Progress (%)': 100, ...dates }], { Mode: 'Track' }));
        const r = read(wb);
        Object.assign(r.plan.tasks[0]!, { [`${field}Time`]: time });
        const out = await save(wb, r);
        expect(taskCell(out, 2, field).value).toEqual(saved);
        expect(read(out).plan.tasks[0]![`${field}Time`]).toBe(time);
      }
    }
  });

  it('a major task’s row has no hour of its own: the roll-up replaces it, and the file opens with nothing to correct', async () => {
    const wb = hoursPlan(
      [
        { ID: 1, Level: 1, Task: 'Pump overhaul', 'Planned Start': day(MON, 10), 'Actual Start': day(MON, 10, 50) },
        { ID: 2, Level: 2, Task: 'Open', 'Planned Start': day(MON, 10), 'Planned Duration': 2, 'Actual Start': day(MON, 10, 20) },
      ],
      { Mode: 'Track', 'Status Date': day(MON, 17) },
    );
    const out = await save(wb);
    expect(taskCell(out, 2, 'actualStart').value).toEqual(day(MON, 10, 20));
    const again = read(out);
    const result = computePlan(again.plan);
    expect([...result.changes, ...calculatedChanges(again.plan.tasks, again.layout, result)]).toEqual([]);
  });

  it('work that ended at midnight: the finish cells of the task and its major task say the end of that day', async () => {
    const wb = hoursPlan(
      [
        { ID: 1, Level: 1, Task: 'Pump overhaul' },
        { ID: 2, Level: 2, Task: 'Open', 'Planned Start': day(MON), 'Planned Duration': 8, 'Actual Start': day(MON, 8), 'Actual Finish': day(MON, 17), 'Progress (%)': 100 },
        { ID: 3, Level: 2, Task: 'Opened', Predecessors: '2', 'Planned Duration': 0, 'Actual Start': day(MON, 17), 'Actual Finish': day(MON, 17), 'Progress (%)': 100 },
      ],
      { Mode: 'Track', 'Status Date': day('2026-11-03', 17) },
    );
    const r = read(wb);
    for (const t of r.plan.tasks.slice(1)) Object.assign(t, { actualFinish: '2026-11-03', actualFinishTime: 0 });
    Object.assign(r.plan.tasks[2]!, { actualStart: '2026-11-03', actualStartTime: 0 });
    const out = await save(wb, r);
    const end = [day(MON, 23, 59), 'dd-mmm-yy hh:mm'];
    for (const row of [2, 3, 4]) expect((['actualFinish', 'forecastFinish'] as const).map((f) => [taskCell(out, row, f).value, taskCell(out, row, f).numFmt])).toEqual([end, end]);
    expect((['actualStart', 'forecastStart'] as const).map((f) => taskCell(out, 4, f).value)).toEqual([end[0], end[0]]);
    const again = read(out);
    expect(calculatedChanges(again.plan.tasks, again.layout, computePlan(again.plan))).toEqual([]);
  });

  it('a duration typed as a time gets a number format, in a cell that shows hours only too', async () => {
    for (const format of ['h:mm', 'h', '[h]']) {
      const wb = await reload(hoursPlan([{ ID: 1, Task: 'Leak test', 'Planned Start': day(MON), 'Planned Duration': 8 / 24 }]));
      setFormat(taskCell(wb, 2, 'plannedDuration'), format);
      const out = await save(wb);
      expect([taskCell(out, 2, 'plannedDuration').value, taskCell(out, 2, 'plannedDuration').numFmt ?? 'General']).toEqual([8, 'General']);
      expect(read(out).plan.tasks[0]!.plannedDuration).toBe(8);
    }
  });

  it('a major task has the times of its tasks, also where its row had others', async () => {
    const wb = hoursPlan(
      [
        { ID: 1, Level: 1, Task: 'Pump overhaul', 'Actual Start': day(MON, 23), 'Actual Finish': day(MON, 23) },
        { ID: 2, Level: 2, Task: 'Open', 'Planned Start': day(MON), 'Planned Duration': 2, 'Actual Start': day(MON, 10), 'Actual Finish': day(MON, 12), 'Progress (%)': 100 },
        { ID: 3, Level: 2, Task: 'Close', Predecessors: '2', 'Planned Duration': 2, 'Actual Start': day(MON, 13), 'Actual Finish': day(MON, 16), 'Progress (%)': 100 },
      ],
      { Mode: 'Track', 'Status Date': day(MON, 17) },
    );
    const saved = await save(wb);
    expect((['actualStart', 'actualFinish'] as const).map((field) => taskCell(saved, 2, field)).map((cell) => [cell.value, cell.numFmt])).toEqual([
      [day(MON, 10), 'dd-mmm-yy hh:mm'],
      [day(MON, 16), 'dd-mmm-yy hh:mm'],
    ]);
  });
});

describe('a days plan switched to hours — §5.14', () => {
  it('has the times its actual dates have in the file, and Save leaves those cells', async () => {
    const wb = templateWith([
      { ID: 1, Task: 'Leak test', 'Planned Start': day(MON), 'Planned Duration': 1, 'Actual Start': day(MON, 10, 15), 'Actual Finish': day(MON, 14, 30), 'Progress (%)': 100 },
      { ID: 2, Task: 'Box up', Predecessors: '1', 'Planned Duration': 1, 'Actual Start': day('2026-11-03', 9, 20) },
    ]);
    const r = read(wb);
    load(r.plan);
    useStore.setState({ file: { name: 'plan.xlsx', workbook: wb, layout: r.layout, splits: false } });
    setMode('Track');
    editTask(2, 'actualStart', '2026-11-04'); // another day than the file's: no time
    confirmPlanMode();
    const drafts = resourceDrafts(state().plan!);
    const { name, owner, projectStart } = state().plan!.project;
    applySettings({ name, owner, projectStart, moveRoots: false, workingDays: [0, 1, 2, 3, 4, 5, 6], holidays: [], initialResources: drafts, resources: drafts, time: { unit: 'Hours', hoursPerDay: 8, workStart: at(8), breakStart: at(12), breakEnd: at(13) } });
    expect(state().plan!.tasks.map((t) => [t.actualStartTime, t.actualFinishTime])).toEqual([[at(10, 15), at(14, 30)], [undefined, undefined]]);
    const out = await save(wb, { ...r, plan: state().plan! });
    expect((['actualStart', 'actualFinish'] as const).map((f) => taskCell(out, 2, f).value)).toEqual([day(MON, 10, 15), day(MON, 14, 30)]);
    expect(taskCell(out, 3, 'actualStart').value).toEqual(day('2026-11-04'));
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

describe('hours fields as Excel makes them of what was typed — §4.7, §4.8', () => {
  it('Work Starts: a time of day is one; a plain 8 is not, so it is warned about and stays in the file', async () => {
    for (const typed of [day('1899-12-30', 7, 30), 0.3125, '7:30']) {
      expect(read(await reload(hoursPlan(ONE, { 'Work Starts': typed }))).plan.project.time?.workStart).toBe(at(7, 30));
    }
    for (const typed of [8, 7, 800, 8.5]) {
      const wb = await reload(hoursPlan(ONE, { 'Work Starts': typed }));
      const r = read(wb);
      expect(r.plan.project.time?.workStart).toBe(at(8));
      expect(r.issues.map((i) => i.message)).toEqual([`Project sheet: Work Starts "${typed}" can't be read, so 08:00 is used. Set it in Settings › General`]);
      expect(projectCell(await save(wb, r), 'Work Starts').value).toBe(typed);
    }
  });

  it('a Break typed as 12-13 is a date in Excel, Hours per Day as 8:00 a time: warned about, and the cells stay as they are', async () => {
    const [date, time] = [day('2026-12-13'), day('1899-12-30', 8)];
    const wb = await reload(hoursPlan(ONE, { Break: date, 'Hours per Day': time }));
    const r = read(wb);
    expect(r.issues.map((i) => i.code)).toEqual(['W_BAD_HOURS', 'W_BAD_HOURS']);
    const saved = await save(wb, r);
    expect([projectCell(saved, 'Break').value, projectCell(saved, 'Hours per Day').value]).toEqual([date, time]);
    // Set in the app, they are written as the app writes them.
    delete r.plan.project.timeText;
    const set = await save(wb, r);
    expect([projectCell(set, 'Break').value, projectCell(set, 'Hours per Day').value]).toEqual([null, 8]);
  });

  it('a duration typed as a time (8:00) is that many hours, and written as a number', async () => {
    const wb = hoursPlan([8 / 24, 1.5 / 24, 1, 36 / 24].map((v, i) => ({ ID: i + 1, Task: `T${i + 1}`, 'Planned Duration': v })));
    [2, 3, 4, 5].forEach((row) => setFormat(taskCell(wb, row, 'plannedDuration'), row === 5 ? '[h]:mm' : 'h:mm'));
    const file = await reload(wb);
    const r = read(file);
    expect(r.plan.tasks.map((t) => t.plannedDuration)).toEqual([8, 2, 24, 36]);
    expect(r.changes.filter((c) => c.field === 'Planned Duration').map((c) => [c.from, c.to, c.reason])).toEqual([
      ['8:00', 8, 'Time read as hours'],
      [1.5, 2, 'Rounded to a whole hour'],
      ['24:00', 24, 'Time read as hours'],
      ['36:00', 36, 'Time read as hours'],
    ]);
    const saved = await save(file, r);
    expect([2, 3, 4, 5].map((row) => [taskCell(saved, row, 'plannedDuration').value, taskCell(saved, row, 'plannedDuration').numFmt])).toEqual([8, 2, 24, 36].map((v) => [v, undefined])); // General: not shown as a time
  });

  it('Status Date =NOW() is today without the time of Excel’s last calculation', () => {
    const wb = hoursPlan(ONE);
    projectCell(wb, 'Status Date').value = { formula: 'NOW()', result: day('2026-10-23', 15, 20) };
    expect(read(wb).plan.project).toMatchObject({ statusDate: TODAY });
    expect(read(wb).plan.project.statusTime).toBeUndefined(); // the end of the day
  });
});

describe('dates show a time only when they have one — §4.8', () => {
  it('Status Date', async () => {
    const wb = hoursPlan(ONE, {});
    projectCell(wb, 'Status Date').value = day(MON);
    const r = read(wb);
    let saved = await save(wb, r);
    expect(projectCell(saved, 'Status Date').numFmt).toBe('dd-mmm-yy');
    r.plan.project.statusTime = at(13);
    saved = await save(wb, r);
    expect([projectCell(saved, 'Status Date').value, projectCell(saved, 'Status Date').numFmt]).toEqual([day(MON, 13), 'dd-mmm-yy hh:mm']);
  });

  it('back in days the app’s dates show none; the user’s own format stays, and so does a time typed in the file', async () => {
    const wb = hoursPlan([{ ID: 1, Task: 'A', 'Planned Start': day(MON), 'Planned Duration': 8, 'Actual Start': day(MON, 10) }], { Mode: 'Track' });
    setFormat(taskCell(wb, 2, 'forecastStart'), 'd/m/yyyy hh:mm');
    projectCell(wb, 'Status Date').value = day(MON, 15);
    const formats = (book: Workbook) => [...(['plannedStart', 'plannedFinish', 'forecastStart', 'forecastFinish', 'actualStart'] as const).map((f) => taskCell(book, 2, f).numFmt), projectCell(book, 'Status Date').numFmt];
    const hours = await save(wb);
    expect(formats(hours)).toEqual(['dd-mmm-yy', 'dd-mmm-yy hh:mm', 'd/m/yyyy hh:mm', 'dd-mmm-yy hh:mm', 'dd-mmm-yy hh:mm', 'dd-mmm-yy hh:mm']);

    const { plan, ...rest } = read(hours);
    const { statusTime, ...project } = plan.project;
    const tasks = plan.tasks.map(({ actualStartTime, ...t }) => ({ ...t, plannedDuration: 1 }));
    expect([statusTime, plan.tasks[0]!.actualStartTime]).toEqual([at(15), at(10)]);
    const days = await save(hours, { ...rest, plan: { ...plan, tasks, project: { ...project, time: { ...project.time!, unit: 'Days' } } } });
    expect(formats(days)).toEqual(['dd-mmm-yy', 'dd-mmm-yy', 'd/m/yyyy hh:mm', 'dd-mmm-yy', 'dd-mmm-yy hh:mm', 'dd-mmm-yy']);
    expect(taskCell(days, 2, 'actualStart').value).toEqual(day(MON, 10));
  });
});
