// Switching a plan's Duration Unit (SPEC §5.14, §8): conversion both ways, and Settings › Apply doing it as one step.
import { beforeEach, describe, expect, it } from 'vitest';
import type { Plan, TimeSettings } from '../../src/engine/types';
import { setStatusDate, setMode } from '../../src/store/edit';
import { applySettings, resourceDrafts, sortedHolidays, type SettingsDraft } from '../../src/store/settings';
import { useStore } from '../../src/store/store';
import { undo } from '../../src/store/undo';
import { convertPlan, unitChanges } from '../../src/store/units';
import { makeTask } from '../engine/helpers';
import { load, result, small, state, task } from './editHelpers';

// 8 hours from 08:00 with a 12:00–13:00 break: 08 09 10 11 · 13 14 15 16.
const H8: TimeSettings = { unit: 'Hours', hoursPerDay: 8, workStart: 480, breakStart: 720, breakEnd: 780 };
const H7: TimeSettings = { unit: 'Hours', hoursPerDay: 7, workStart: 480 };
const DAYS: TimeSettings = { ...H8, unit: 'Days' };

/** The small plan with half days, lags and an afternoon start. */
const halves = (): Plan => ({
  ...small(),
  tasks: [
    makeTask(1, { plannedStart: '2026-11-02', plannedDuration: 1.5, plannedStartPM: true }),
    makeTask(2, { plannedDuration: 2, predecessorsText: '1FS+2' }),
    makeTask(3, { plannedDuration: 0.5, predecessorsText: '2SS+0.5, 1' }),
    makeTask(4, { plannedDuration: 0 }),
    makeTask(5, { plannedDuration: 1, predecessorsText: '4, 9x' }), // an unreadable token stays as typed
  ],
});

describe('unitChanges', () => {
  it('a plan without hours fields is a days plan', () => {
    expect(unitChanges(undefined, DAYS)).toBe(false);
    expect(unitChanges(undefined, H8)).toBe(true);
    expect(unitChanges(H8, { ...H8, hoursPerDay: 6 })).toBe(false);
    expect(unitChanges(H8, DAYS)).toBe(true);
  });
});

describe('Days → Hours (§5.14)', () => {
  const { plan, changes } = convertPlan(halves(), H8);
  const t = (id: number) => plan.tasks.find((x) => x.id === id)!;

  it('multiplies durations by H; a milestone stays 0', () => {
    expect(plan.tasks.map((x) => x.plannedDuration)).toEqual([12, 16, 4, 0, 8]);
    expect(plan.project.time).toEqual(H8);
  });

  it('keeps a lag’s days with a d; leaves lags of 0 and unreadable tokens alone', () => {
    expect(t(2).predecessorsText).toBe('1FS+2d');
    expect(t(3).predecessorsText).toBe('2SS+0.5d, 1');
    expect(t(5).predecessorsText).toBe('4, 9x');
  });

  it('an afternoon start begins at the first hour of the day’s second half', () => {
    expect(t(1)).toMatchObject({ plannedStartTime: 13 * 60 });
    expect(t(1).plannedStartPM).toBeUndefined();
  });

  it('half a day of an odd H rounds up; a lag that isn’t whole hours becomes hours, rounded up', () => {
    const odd = convertPlan(halves(), H7).plan;
    expect(odd.tasks.map((x) => x.plannedDuration)).toEqual([11, 14, 4, 0, 7]);
    expect(odd.tasks.find((x) => x.id === 3)!.predecessorsText).toBe('2SS+4, 1');
    expect(odd.tasks.find((x) => x.id === 1)!.plannedStartTime).toBe(12 * 60); // the 5th of 7 hours from 08:00
  });

  it('lists every changed value in Changes', () => {
    expect(changes.filter((c) => c.taskId === 1)).toEqual([{ taskId: 1, field: 'Planned Duration', from: 1.5, to: 12, kind: 'corrected', reason: 'Converted to hours' }]);
    expect(changes.filter((c) => c.field === 'Predecessors').map((c) => [c.taskId, c.from, c.to])).toEqual([
      [2, '1FS+2', '1FS+2d'],
      [3, '2SS+0.5, 1', '2SS+0.5d, 1'],
    ]);
    expect(changes.some((c) => c.taskId === 4)).toBe(false); // a milestone: 0 stays 0
  });
});

describe('Hours → Days (§5.14)', () => {
  const hours: Plan = {
    ...small(),
    project: { ...small().project, time: H8, statusTime: 600 },
    tasks: [
      makeTask(1, { plannedDuration: 12, plannedStartTime: 13 * 60, actualStart: '2026-11-02', actualStartTime: 600 }),
      makeTask(2, { plannedDuration: 3, predecessorsText: '1FS+2d, 4FS+3' }),
      makeTask(3, { plannedDuration: 4, plannedStartTime: 9 * 60, plannedFinishTime: 12 * 60 }),
      makeTask(4, { plannedDuration: 1, predecessorsText: '3SS+0.25d' }),
    ],
  };
  const { plan } = convertPlan(hours, DAYS);
  const t = (id: number) => plan.tasks.find((x) => x.id === id)!;

  it('divides by H and rounds up to half days', () => {
    expect(plan.tasks.map((x) => x.plannedDuration)).toEqual([1.5, 0.5, 0.5, 0.5]);
  });

  it('lags become days in steps of half a day, rounded up; a d lag keeps its days', () => {
    expect(t(2).predecessorsText).toBe('1FS+2, 4FS+0.5');
    expect(t(4).predecessorsText).toBe('3SS+0.5');
  });

  it('times become half days; actual times and the status time go', () => {
    expect(t(1)).toMatchObject({ plannedStartPM: true });
    expect(t(1).actualStartTime).toBeUndefined();
    expect(t(3)).toMatchObject({ plannedFinishMidday: true });
    expect(t(3).plannedStartPM).toBeUndefined();
    expect(plan.project.statusTime).toBeUndefined();
    expect(plan.project.time).toEqual(DAYS);
  });

  it('a finish, a reached milestone or a status at 00:00 is the day before, listed in Changes', () => {
    const tasks = [
      makeTask(1, { plannedStart: '2026-11-03', plannedDuration: 8, actualStart: '2026-11-03', actualStartTime: 480, actualFinish: '2026-11-04', actualFinishTime: 0, progress: 100 }),
      makeTask(2, { plannedStart: '2026-11-03', plannedDuration: 0, actualStart: '2026-11-04', actualStartTime: 0, actualFinish: '2026-11-04', actualFinishTime: 0, progress: 100 }),
      makeTask(3, { plannedStart: '2026-11-03', plannedDuration: 8, actualStart: '2026-11-04', actualStartTime: 0 }), // a task started at 00:00 started that day
    ];
    const night = convertPlan({ ...small(), project: { ...small().project, mode: 'Track', time: H8, statusDate: '2026-11-05', statusTime: 0 }, tasks }, DAYS);
    expect(night.plan.tasks.map((x) => [x.actualStart, x.actualFinish])).toEqual([['2026-11-03', '2026-11-03'], ['2026-11-03', '2026-11-03'], ['2026-11-04', undefined]]);
    expect(night.plan.project.statusDate).toBe('2026-11-04');
    expect(night.changes.filter((c) => c.field.startsWith('Actual')).map((c) => [c.taskId, c.field, c.from, c.to, c.reason])).toEqual([
      [1, 'Actual Finish', '2026-11-04 00:00', '2026-11-03', 'Converted to days'],
      [2, 'Actual Start', '2026-11-04 00:00', '2026-11-03', 'Converted to days'],
      [2, 'Actual Finish', '2026-11-04 00:00', '2026-11-03', 'Converted to days'],
    ]);
  });

  it('back and forth gives the half-day plan again', () => {
    const there = convertPlan(halves(), H8).plan;
    const back = convertPlan(there, DAYS).plan;
    expect(back.tasks.map((x) => [x.plannedDuration, x.predecessorsText, !!x.plannedStartPM])).toEqual(halves().tasks.map((x) => [x.plannedDuration, x.predecessorsText, !!x.plannedStartPM]));
  });
});

describe('a duration kept as text, which the old unit couldn’t read (§4.7)', () => {
  it('is the one it says once the new unit reads it, both ways, and Changes says so', () => {
    const texts = ['4.5h', '2 weeks', '1.3 d'];
    const kept = (project: Plan['project'], amount: number): Plan => ({
      ...small(),
      project,
      tasks: texts.map((_, i) => makeTask(i + 1, { plannedDuration: amount, durationMadeUp: true, unparsed: ['plannedStart', 'plannedDuration'] })),
    });
    const convert = (plan: Plan, to: TimeSettings) => {
      const converted = convertPlan(plan, to, (task) => texts[task.id - 1]!);
      return [converted.plan.tasks.map((t) => [t.plannedDuration, t.unparsed, t.durationMadeUp]), converted.changes.map((c) => [c.taskId, c.field, c.from, c.to, c.reason])];
    };
    const [read, unread] = [[['plannedStart'], undefined], [['plannedStart', 'plannedDuration'], true]];
    expect(convert(kept(small().project, 1), H8)).toEqual([
      [[5, ...read], [8, ...unread], [10, ...read]],
      [[1, 'Planned Duration', '4.5h', 5, 'Read as hours'], [2, 'Planned Duration', 1, 8, 'Converted to hours'], [3, 'Planned Duration', '1.3 d', 10, 'Read as hours']],
    ]);
    expect(convert(kept({ ...small().project, time: H8 }, 1), DAYS)).toEqual([
      [[0.5, ...unread], [0.5, ...unread], [1.5, ...read]],
      [[1, 'Planned Duration', 1, 0.5, 'Converted to days'], [2, 'Planned Duration', 1, 0.5, 'Converted to days'], [3, 'Planned Duration', '1.3 d', 1.5, 'Read as days']],
    ]);
  });
});

describe('Settings › Apply with a new unit (§7.14, §8)', () => {
  beforeEach(() => load(halves()));

  /** `time`: as the dialog sends it (draftTime): undefined while a plan without hours fields stays in days. */
  function apply(time: TimeSettings | undefined, fields: Partial<SettingsDraft> = {}): boolean {
    const plan = state().plan!;
    const drafts = resourceDrafts(plan);
    return applySettings({
      name: plan.project.name,
      owner: plan.project.owner,
      projectStart: plan.project.projectStart,
      moveRoots: true,
      workingDays: plan.project.workingDays ?? [0, 1, 2, 3, 4, 5, 6],
      holidays: sortedHolidays(plan.holidays),
      initialResources: drafts,
      resources: drafts,
      ...(time ? { time } : {}),
      ...fields,
    });
  }

  it('converts the plan in one undo step, and lists the conversions in Changes', () => {
    expect(apply(H8)).toBe(true);
    expect(state().plan!.project.time).toEqual(H8);
    expect(task(1)).toMatchObject({ plannedDuration: 12, plannedStartTime: 13 * 60 });
    expect(result(1)).toMatchObject({ plannedStart: '2026-11-02', plannedStartTime: 13 * 60, plannedFinish: '2026-11-03', plannedFinishTime: 17 * 60 });
    expect(result(2).predecessorsText).toBe('1FS+2d');
    expect(state().changes.filter((c) => c.reason === 'Converted to hours')).toHaveLength(6);
    undo();
    expect(state().plan!.project.time).toBeUndefined();
    expect(task(1).plannedDuration).toBe(1.5);
  });

  it('a new unit alone moves nothing; a date that moves with it is listed', () => {
    apply(H8);
    expect(state().changes.filter((c) => c.reason === 'Plan recalculated')).toEqual([]);
    expect(state().toast).toBeNull();
    // Three 2-hour tasks in a row, in one day; in days each takes half a day.
    load({ ...small(), project: { ...small().project, time: H8 }, tasks: [makeTask(1, { plannedDuration: 2 }), makeTask(2, { plannedDuration: 2, predecessorsText: '1' }), makeTask(3, { plannedDuration: 2, predecessorsText: '2' })] });
    apply(DAYS);
    expect(state().changes.filter((c) => c.reason === 'Plan recalculated').map((c) => [c.taskId, c.field, c.from, c.to])).toEqual([
      [3, 'Planned Start', '2026-11-02 13:00', '2026-11-03'],
      [3, 'Planned Finish', '2026-11-02 15:00', '2026-11-03 midday'],
    ]);
    expect(state().toast?.message).toBe('Plan recalculated — 1 task moved');
  });

  it('new working hours keep the unit and convert nothing; the dates that move are listed', () => {
    apply(H8);
    expect(apply({ ...H8, hoursPerDay: 6, breakStart: undefined, breakEnd: undefined })).toBe(true);
    expect(state().plan!.project.time).toEqual({ unit: 'Hours', hoursPerDay: 6, workStart: 480 });
    expect(task(1).plannedDuration).toBe(12);
    expect(state().changes.filter((c) => c.reason.startsWith('Converted'))).toHaveLength(6); // the first Apply's
    expect(state().changes.some((c) => c.reason === 'Plan recalculated' && c.taskId === 1)).toBe(true);
  });

  it('a status at 23:59 is the end of a day that now runs to midnight, as when it is typed there (§4.8)', () => {
    apply(H8);
    setStatusDate('2026-11-10', 23 * 60 + 59);
    expect(state().plan!.project.statusTime).toBe(23 * 60 + 59); // the day ends at 17:00: a minute like any other
    apply({ unit: 'Hours', hoursPerDay: 24, workStart: 0 });
    expect(state().plan!.project).toMatchObject({ statusDate: '2026-11-10', statusTime: 24 * 60 });
  });

  it('a status at 00:00 is the day before in a days plan', () => {
    apply(H8);
    setStatusDate('2026-11-10', 0);
    const before = state().result!.summary.plannedPct;
    apply(DAYS);
    expect(state().plan!.project).toMatchObject({ statusDate: '2026-11-09' });
    expect(state().result!.summary.plannedPct).toBe(before);
  });

  it('days again: the status date has no time, not even after another switch', () => {
    apply(H8);
    setStatusDate('2026-11-10', 600);
    apply(DAYS);
    expect(state().plan!.project.statusTime).toBeUndefined();
    apply(H8);
    expect(state().plan!.project.statusTime).toBeUndefined();
  });

  it('refuses another unit in Track mode, and working hours that can’t be', () => {
    setMode('Track');
    expect(apply(H8)).toBe(false);
    expect(state().toast?.message).toBe('Switch to Plan mode to change the unit');
    setMode('Plan');
    expect(apply({ ...H8, breakStart: 750, breakEnd: 780 })).toBe(false);
    expect(state().plan!.project.time).toBeUndefined();
  });

  it('a plan that stays in days gets no hours fields; back to days keeps the hours for next time', () => {
    expect(apply(undefined, { name: 'Renamed' })).toBe(true);
    expect(state().plan!.project).toMatchObject({ name: 'Renamed' });
    expect(state().plan!.project.time).toBeUndefined();
    apply(H8);
    expect(apply(DAYS)).toBe(true);
    expect(state().plan!.project.time).toEqual(DAYS);
    expect(task(1)).toMatchObject({ plannedDuration: 1.5, plannedStartPM: true });
  });
});

describe('the status time (§7.4)', () => {
  beforeEach(() => load({ ...small('Track'), project: { ...small('Track').project, time: H8 } }));

  it('sets the date and time in one step; the date alone keeps the time', () => {
    setStatusDate('2026-11-05', 600);
    expect(state().plan!.project).toMatchObject({ statusDate: '2026-11-05', statusTime: 600 });
    setStatusDate('2026-11-06');
    expect(state().plan!.project).toMatchObject({ statusDate: '2026-11-06', statusTime: 600 });
  });

  it('a days plan has no status time', () => {
    useStore.setState({ plan: { ...state().plan!, project: { ...state().plan!.project, time: undefined } } });
    setStatusDate('2026-11-05', 600);
    expect(state().plan!.project.statusTime).toBeUndefined();
  });
});
