import { describe, expect, it } from 'vitest';
import { computePlan } from '../../src/engine/compute';
import type { Task } from '../../src/engine/types';
import type { CellValue, Workbook } from '../../src/excel/exceljs';
import { findSheet, readTasksHeader } from '../../src/excel/schema';
import { calculatedChanges } from '../../src/excel/write';
import { bareTasks, patched, raw, read, reload, save, savedBytes, savedParts, taskCell, tasksSheet, templateWith } from './helpers';
import { TASKS, all, before, element } from './parts';
import { unzip, zip } from './zip';

// Major tasks (SPEC §4.7, §4.8, §5.12): the Level column, roll-ups written into major-task rows, the outline in Excel.

const outlined = () =>
  templateWith([
    { ID: 10, Level: 1, Task: 'Refractory', 'Planned Start': 'TBD', 'Planned Duration': 99, 'Progress (%)': 'n/a' },
    { ID: 11, Level: 2, Task: 'Arch Panel' },
    { ID: 1, Level: 3, Task: 'Remove modules', 'Planned Start': new Date(Date.UTC(2026, 10, 2)), 'Planned Duration': 2 },
    { ID: 2, Level: 3, Task: 'Install modules', Predecessors: '1', 'Planned Duration': 3 },
    { ID: 3, Level: 1, Task: 'Close out', Predecessors: '2', 'Planned Duration': 1 },
  ]);

describe('reading Levels — SPEC §4.7', () => {
  it('reads Level; a major task\'s own date, duration and progress cells are not inputs and not reported', () => {
    const r = read(outlined());
    expect(r.plan.tasks.map((t) => t.level)).toEqual([1, 2, 3, 3, 1]);
    expect(r.issues).toEqual([]); // "TBD" and "n/a" sit in a major task's calculated cells
    expect(r.plan.tasks[0]?.unparsed).toBeUndefined();
    const result = computePlan(r.plan);
    expect(result.tasks.filter((t) => t.summary).map((t) => [t.id, t.summary?.tasks])).toEqual([
      [10, 2],
      [11, 2],
    ]);
  });

  it('Level text that is not a number warns, counts as blank and is written back unchanged', async () => {
    const wb = templateWith([
      { ID: 1, Level: 1, Task: 'Group' },
      { ID: 2, Level: 'two', Task: 'A', 'Planned Duration': 1 },
      { ID: 3, Level: 2, Task: 'B', 'Planned Duration': 1 },
    ]);
    const r = read(wb);
    expect(r.issues.map((i) => i.message)).toEqual(['Task 2: "two" in Level is not a valid number']);
    expect(computePlan(r.plan).tasks.map((t) => t.level)).toEqual([1, 2, 2]); // blank → the row below's Level
    expect(taskCell(await save(wb, r), 3, 'level').value).toBe('two');
  });

  it('a file without a Level column is all Level 1, with nothing to report', () => {
    const inputs = ['ID', 'Task', 'Assigned', 'Predecessors', 'Planned Start', 'Planned Duration', 'Progress (%)', 'Actual Start', 'Actual Finish', 'Remarks'];
    const r = read(bareTasks([...inputs, 'Area'], [[1, 'A', '', '', '', 1, 0, '', '', '', 'North'], [2, 'B', '', '', '', 1, 0, '', '', '', 'South']]));
    expect(r.issues).toEqual([]); // no "columns not found: Level" (W_COLUMNS_NOT_FOUND)
    expect(computePlan(r.plan).tasks.map((t) => [t.level, t.summary])).toEqual([
      [1, undefined],
      [1, undefined],
    ]);
  });
});

describe('writing major tasks — SPEC §4.8', () => {
  it('writes the roll-up into a major task\'s row, Level on every row', async () => {
    const saved = await save(outlined());
    const row = (n: number) => ({
      level: taskCell(saved, n, 'level').value,
      start: taskCell(saved, n, 'plannedStart').value,
      days: taskCell(saved, n, 'plannedDuration').value,
      progress: taskCell(saved, n, 'progress').value,
      successors: taskCell(saved, n, 'successors').value,
    });
    expect(row(2)).toEqual({ level: 1, start: new Date(Date.UTC(2026, 10, 2)), days: 5, progress: 0, successors: null });
    expect(row(3)).toMatchObject({ level: 2, days: 5 });
    expect(row(4)).toMatchObject({ level: 3, days: 2 });
    expect(read(saved).issues).toEqual([]);
  });

  it('a value in a major task’s row that differs from the roll-up is a Change, its Planned Finish too', async () => {
    const rows = (finish: CellValue) => [
      { ID: 1, Level: 1, Task: 'Pump P-1', 'Planned Duration': 77, 'Planned Finish': finish },
      { ID: 2, Level: 2, Task: 'Isolate', 'Planned Start': new Date(Date.UTC(2026, 10, 2)), 'Planned Duration': 2 },
    ];
    for (const [finish, from] of [[new Date(Date.UTC(2026, 11, 25)), '2026-12-25'], ['see note', 'see note'], [null, undefined]] as const) {
      const wb = await reload(templateWith(rows(finish)));
      const planned = (r: ReturnType<typeof read>) => calculatedChanges(r.plan.tasks, r.layout, computePlan(r.plan)).filter((c) => c.taskId === 1 && /^Planned [DF]/.test(c.field));
      const r = read(wb);
      expect(planned(r).map((c) => [c.field, c.from, c.to])).toEqual([['Planned Duration', 77, 2], ['Planned Finish', from, '2026-11-03']]);
      expect(planned(read(await save(wb, r)))).toEqual([]);
    }
  });

  it('a major task’s Assigned stays as typed and adds nobody to Resources; a resource renamed in the app is renamed there', async () => {
    const book = (assigned: CellValue) =>
      reload(
        templateWith([
          { ID: 1, Level: 1, Task: 'Pump P-1', Assigned: assigned },
          { ID: 2, Level: 2, Task: 'Isolate', Assigned: 'Crew A;Crew B', 'Planned Duration': 1 },
        ]),
      );
    const names = (wb: Workbook) => findSheet(wb, 'Resources')!.getColumn(1).values.slice(2);
    for (const typed of ['Crew A;Site Lead', 'Crew A ,  Site  Lead', 'Crew A\nSite Lead']) {
      const wb = await book(typed);
      const r = read(wb);
      const result = computePlan(r.plan);
      expect([...r.changes, ...result.changes].filter((c) => c.field === 'Assigned' || c.field === 'Resources').map((c) => [c.taskId, c.to])).toEqual([[2, 'Crew A, Crew B'], [2, 'Crew A'], [2, 'Crew B']]);
      const saved = await save(wb, r);
      expect([2, 3].map((n) => taskCell(saved, n, 'assigned').value)).toEqual([typed, 'Crew A, Crew B']);
      expect(names(saved)).toEqual(['Crew A', 'Crew B']);
      expect(read(saved).changes).toEqual([]);
    }
    const wb = await book('Crew A;Site Lead');
    const r = read(wb);
    r.plan.tasks = r.plan.tasks.map((t) => ({ ...t, assigned: t.assigned.map((a) => (a === 'Crew A' ? 'Crew C' : a)) })); // as Settings › Resources does
    expect(taskCell(await save(wb, r), 2, 'assigned').value).toBe('Crew C, Site Lead');
  });

  it('shows the outline in Excel: bold major tasks, names indented by Level, rows grouped with summaries above', async () => {
    const saved = await raw(await savedBytes(await reload(outlined())));
    const ws = tasksSheet(saved);
    expect([2, 3, 4, 5, 6].map((n) => [taskCell(saved, n, 'name').font?.bold ?? false, taskCell(saved, n, 'name').alignment?.indent ?? 0])).toEqual([
      [true, 0],
      [true, 1],
      [false, 2],
      [false, 2],
      [false, 0],
    ]);
    expect([2, 3, 4, 5, 6].map((n) => ws.getRow(n).outlineLevel ?? 0)).toEqual([0, 1, 2, 2, 0]);
    expect(ws.properties.outlineProperties).toMatchObject({ summaryBelow: false });
  });

  it('a sheet without Level gets the column once a row is below Level 1, and only then', async () => {
    const flat = bareTasks(['ID', 'Task'], [[1, 'A'], [2, 'B']]);
    const flatSaved = await save(flat);
    expect(readTasksHeader(tasksSheet(flatSaved)).known.has('level')).toBe(false);

    const wb = bareTasks(['ID', 'Task'], [[1, 'Group'], [2, 'A']]);
    const r = read(wb);
    r.plan.tasks = r.plan.tasks.map((t) => ({ ...t, level: t.id === 2 ? 2 : 1, plannedDuration: 1 }));
    const saved = await save(wb, r);
    const header = readTasksHeader(tasksSheet(saved));
    expect(header.known.get('level')).toBe(3); // appended right of the file's own columns (ID, Task)
    expect(read(saved).plan.tasks.map((t) => t.level)).toEqual([1, 2]);
  });

  it('a plan without major tasks keeps the file\'s own row grouping and Task formatting', async () => {
    const wb = templateWith([
      { ID: 1, Task: 'A', 'Planned Duration': 1 },
      { ID: 2, Task: 'B', 'Planned Duration': 1 },
    ]);
    const ws = tasksSheet(wb);
    ws.getRow(3).outlineLevel = 1;
    taskCell(wb, 3, 'name').font = { bold: true };
    const saved = await save(wb);
    expect(tasksSheet(saved).getRow(3).outlineLevel).toBe(1);
    expect(taskCell(saved, 3, 'name').font?.bold).toBe(true);
  });

  it('once the last major task is ungrouped, the grouping, bold and indents the app gave the rows are gone', async () => {
    const file = await reload(outlined());
    const saved = await save(file);
    const r = read(saved);
    r.plan.tasks = r.plan.tasks.map((t) => ({ ...t, level: 1 }));
    const flat = await raw(await savedBytes(saved, r));
    expect([2, 3, 4, 5, 6].map((n) => [tasksSheet(flat).getRow(n).outlineLevel ?? 0, taskCell(flat, n, 'name').font?.bold ?? false, taskCell(flat, n, 'name').alignment?.indent ?? 0])).toEqual(Array(5).fill([0, false, 0]));
  });

  describe('where Excel’s +/− stand', () => {
    /** Of rows: above a major task's row, or as Excel has it, below; and the rows that are in a group. */
    const facts = (parts: Map<string, string>) => [/<outlinePr [^>]*summaryBelow="0"/.test(parts.get(TASKS)!) ? 'above' : 'below', all(parts.get(TASKS), /<row r="(\d+)"[^>]*outlineLevel="1"/g).join(' ')];
    const indent = (id: number) => (tasks: Task[]) => tasks.map((t) => (t.id === id ? { ...t, level: 2 } : t));
    const flat = (tasks: Task[]) => tasks.map((t) => ({ ...t, level: 1 }));

    it('is the app’s while there are major tasks: undone or ungrouped, the planner’s own groups have their total below again', async () => {
      const { wb } = await patched({ [TASKS]: (xml) => xml.replace(/<row r="([456])"/g, '<row r="$1" outlineLevel="1"') });
      const major = await savedParts(wb, indent(9));
      expect(facts(major)).toEqual(['above', '10']);
      expect(facts(await savedParts(wb))).toEqual(['below', '4 5 6']); // Ctrl+Z
      expect(facts(await savedParts((await patched({}, zip(major))).wb, flat))).toEqual(['below', '']);
    });

    it('in a new plan too, which has no opened file', async () => {
      const made = outlined();
      const r = read(made);
      const saved = async (tasks: Task[]) => unzip(await savedBytes(made, { ...r, plan: { ...r.plan, tasks } }));
      expect(facts(await saved(r.plan.tasks))[0]).toBe('above');
      expect(facts(await saved(flat(r.plan.tasks)))[0]).toBe('below');
    });

    it('for groups of columns stays the planner’s', async () => {
      for (const side of ['', ' summaryRight="0"']) {
        const { wb } = await patched({ [TASKS]: before('<dimension', `<sheetPr><outlinePr applyStyles="0"${side}/><pageSetUpPr fitToPage="1"/></sheetPr>`) });
        expect(element((await savedParts(wb, indent(9))).get(TASKS), 'sheetPr')).toBe(`<sheetPr><outlinePr applyStyles="0"${side} summaryBelow="0"/><pageSetUpPr fitToPage="1"/></sheetPr>`);
      }
    });
  });

  it('tasks that Excel hid with their collapsed group show once they have left it, and stay hidden while they are in it', async () => {
    const level = (levels: number[]) => (tasks: Task[]) => tasks.map((t, i) => ({ ...t, level: levels[i] ?? 1 }));
    const file = zip(await savedParts((await patched({})).wb, level([1, 2, 3, 3, 2, 1, 2])));
    // Closed in Excel at task 1, in rows: 2 [3 [4 5] 6] 7 [8]. A row hidden by hand, in no group: 20.
    const open = async (plus = [2]) =>
      (await patched({ [TASKS]: (xml) => [3, 4, 5, 6, 20].reduce((x, n) => x.replace(`<row r="${n}"`, `<row r="${n}" hidden="1"`), plus.reduce((x, n) => x.replace(`<row r="${n}"`, `<row r="${n}" collapsed="1"`), xml)) }, file)).wb;
    /** The rows that are hidden, and the ones with Excel's mark for a +. */
    const facts = (parts: Map<string, string>) => ['hidden', 'collapsed'].map((name) => all(parts.get(TASKS), new RegExp(`<row r="(\\d+)"[^>]*${name}="1"`, 'g')).join(' '));
    expect(facts(await savedParts(await open()))).toEqual(['3 4 5 6 20', '2']); // the group in it is open, and has no mark: Excel's + at 2 shows all of them
    expect(facts(await savedParts(await open([2, 3])))).toEqual(['3 4 5 6 20', '2 3']);
    expect(facts(await savedParts(await open(), level([1, 1, 1, 1, 1, 1, 2])))).toEqual(['20', '']); // ungrouped
    expect(facts(await savedParts(await open(), level([1, 2, 3, 3, 1, 1, 2])))).toEqual(['3 4 5 20', '2']); // its last task taken out
    expect(facts(await savedParts(await open([2, 3]), level([1, 1, 2, 2, 2, 1, 2])))).toEqual(['20', '']); // the group inside it, with its tasks
    expect(facts(await savedParts(await open(), level([1, 2, 2, 2, 2, 1, 2])))).toEqual(['3 4 5 6 20', '2']); // another order within it
    expect(facts(await savedParts(await open(), ([a, b, c, d, e, f, g, ...rest]) => [f!, g!, a!, b!, c!, d!, e!, ...rest]))).toEqual(['5 6 7 8 20', '4']); // moved as a whole
    expect(facts(await savedParts(await open([2, 7])))).toEqual(['3 4 5 6 20', '2']); // a + where nothing is hidden goes
  });

  it('a Progress column shown as % opens unchanged: a major task’s 0.4 is 40', async () => {
    const wb = templateWith([
      { ID: 1, Level: 1, Task: 'Group' },
      { ID: 2, Level: 2, Task: 'A', 'Planned Start': new Date(Date.UTC(2026, 10, 2)), 'Planned Duration': 2, 'Progress (%)': 0.5 },
      { ID: 3, Level: 2, Task: 'B', 'Planned Start': new Date(Date.UTC(2026, 10, 2)), 'Planned Duration': 2, 'Progress (%)': 0.3 },
    ]);
    [2, 3, 4].forEach((n) => (taskCell(wb, n, 'progress').style = { numFmt: '0%' }));
    const saved = await save(await reload(wb));
    expect(taskCell(saved, 2, 'progress').value).toBe(0.4);
    const r = read(saved);
    const result = computePlan(r.plan);
    expect([r.changes, result.changes, calculatedChanges(r.plan.tasks, r.layout, result)]).toEqual([[], [], []]);
  });
});
