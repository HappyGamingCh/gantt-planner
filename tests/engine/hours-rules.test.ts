// Hours plans, the finer points (SPEC §5.5, §5.10, §5.12, §5.14): milestones are moments, actual times go by the clock,
// days off, frozen baselines outside the working hours, the curve and the quick fixes.
import { describe, expect, it } from 'vitest';
import { createCalendar } from '../../src/engine/calendar';
import { compute } from '../../src/engine/compute';
import type { ComputeResult, Project, QuickFix, Task, TimeSettings } from '../../src/engine/types';
import { issuesOf, makeProject, makeTask, taskOf } from './helpers';

const H8: TimeSettings = { unit: 'Hours', hoursPerDay: 8, workStart: 8 * 60, breakStart: 12 * 60, breakEnd: 13 * 60 };
const at = (h: number, m = 0) => h * 60 + m;
const [MON, TUE, FRI, SAT, SUN] = ['2026-11-02', '2026-11-03', '2026-11-06', '2026-11-07', '2026-11-08'];
const NEXT_MON = '2026-11-09';
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const MON_FRI = [1, 2, 3, 4, 5];
const MON_SAT = [1, 2, 3, 4, 5, 6];
const run = (tasks: Task[], project: Partial<Project> = {}, week = EVERY_DAY) =>
  compute(makeProject({ time: H8, statusDate: '2026-10-30', ...project }), tasks, createCalendar([], week, project.time ?? H8));
/** A task with a stored baseline from `start` to `finish`, on one day unless said otherwise. */
const planned = (id: number, start: number, finish: number, hours: number, fields: Partial<Task> = {}) =>
  makeTask(id, { plannedStart: MON, plannedStartTime: start, plannedFinish: MON, plannedFinishTime: finish, plannedDuration: hours, ...fields });
const startOf = (r: ComputeResult, id: number) => [taskOf(r, id).forecastStart, taskOf(r, id).forecastStartTime];
const finishOf = (r: ComputeResult, id: number) => [taskOf(r, id).forecastFinish, taskOf(r, id).forecastFinishTime];

describe('a milestone is a moment for the plan, its major task and the critical path', () => {
  const job = [
    makeTask(1, { level: 1 }),
    makeTask(2, { level: 2, plannedStart: MON, plannedDuration: 0 }), // "Shutdown", 08:00
    makeTask(3, { level: 2, plannedDuration: 2, predecessorsText: '2' }),
    makeTask(4, { level: 1, plannedDuration: 3, predecessorsText: '3' }),
  ];

  it('a start milestone brings no hours after it: the finish, the hours and the critical tasks are the work’s', () => {
    const r = run(job);
    expect(r.summary).toMatchObject({ plannedStart: MON, plannedStartTime: at(8), plannedFinish: MON, plannedFinishTime: at(14), durationDays: 5 });
    expect(taskOf(r, 1)).toMatchObject({ plannedStartTime: at(8), plannedFinishTime: at(10), plannedDuration: 2 });
    expect([2, 3, 4].map((id) => taskOf(r, id).critical)).toEqual([true, true, true]);
  });

  it('an end milestone brings no hours before it', () => {
    const r = run([
      makeTask(1, { level: 1 }),
      makeTask(2, { level: 2, plannedStart: MON, plannedStartTime: at(13), plannedDuration: 2 }),
      makeTask(3, { level: 2, plannedDuration: 0, predecessorsText: '2' }),
    ]);
    expect(taskOf(r, 1)).toMatchObject({ plannedStartTime: at(13), plannedFinishTime: at(15), plannedDuration: 2, forecastStartTime: at(13) });
    expect(r.summary).toMatchObject({ plannedStartTime: at(13), durationDays: 2 });
  });

  it('a start milestone on the last day has the float of what follows it', () => {
    const r = run([
      makeTask(1, { plannedStart: MON, plannedDuration: 8 }),
      makeTask(2, { plannedStart: MON, plannedStartTime: at(10), plannedDuration: 0 }),
      makeTask(3, { plannedDuration: 1, predecessorsText: '2' }),
    ]);
    expect([1, 2, 3].map((id) => taskOf(r, id).totalFloat)).toEqual([0, 5, 5]);
    expect(taskOf(r, 2).critical).toBe(false);
  });

  it('a days plan’s half-day start milestone has a float in whole days, never below 0', () => {
    const r = compute(makeProject({ statusDate: '2026-10-30' }), [makeTask(1, { plannedStart: MON, plannedStartPM: true, plannedDuration: 0 })], createCalendar([]));
    expect(taskOf(r, 1)).toMatchObject({ totalFloat: 0, critical: true });
  });

  it('a task linked SS to an end milestone doesn’t make its predecessor critical when that can slip', () => {
    // Purge 1h → milestone SS after it sits at the end of the day (§5.4): Purge can slip within the day.
    const r = run([
      makeTask(1, { plannedStart: MON, plannedDuration: 1 }),
      makeTask(2, { plannedDuration: 0, predecessorsText: '1SS' }),
    ]);
    expect(taskOf(r, 2)).toMatchObject({ plannedFinishTime: at(17) });
    expect(taskOf(r, 1)).toMatchObject({ totalFloat: 7, critical: false });
  });

  it('a start milestone before an end milestone can slip within its day, but not to the next one (§5.10)', () => {
    const job = (crane: Partial<Task>, hours: number) =>
      run([makeTask(1, { plannedDuration: 0, ...crane }), makeTask(2, { plannedStart: MON, plannedDuration: hours }), makeTask(3, { plannedDuration: 0, predecessorsText: '2, 1' })]);
    const floatAndFinish = (r: ComputeResult) => [taskOf(r, 1).totalFloat, taskOf(r, 1).critical, r.summary.plannedFinish, r.summary.plannedFinishTime];
    // "Area handed over" sits at the end of the crane's day whatever its hour: at 10:00 it has 5 hours, at 16:00 none.
    expect(floatAndFinish(job({ plannedStart: MON, plannedStartTime: at(10) }, 8))).toEqual([5, false, MON, at(17)]);
    expect(floatAndFinish(job({ plannedStart: MON, plannedStartTime: at(16) }, 8))).toEqual([0, true, MON, at(17)]);
    // The work ends on Tuesday 12:00: the crane on Monday 16:00 is critical, for an hour later is Tuesday and moves the finish.
    expect(floatAndFinish(job({ plannedStart: MON, plannedStartTime: at(16) }, 12))).toEqual([0, true, TUE, at(12)]);
    expect(floatAndFinish(job({ plannedStart: TUE, plannedStartTime: at(8) }, 12))).toEqual([7, false, TUE, at(17)]);
  });
});

describe('actual times (§5.5, §5.14)', () => {
  it('work after the working day: compared by the clock, so no untrue warnings', () => {
    const r = run([planned(1, at(8), at(9), 1, { actualStart: MON, actualStartTime: at(18), actualFinish: MON, actualFinishTime: at(20), progress: 100 })], { mode: 'Track', statusDate: MON });
    expect(issuesOf(r, 1)).toEqual([]);
    expect(taskOf(r, 1)).toMatchObject({ status: 'Completed', actualDuration: 1 });
    expect(finishOf(r, 1)[0]).toBe(MON);
  });

  it('at the status time is not after it; a minute later is', () => {
    const issues = (time: number, fields: Partial<Task> = { actualStart: MON, actualStartTime: time }) =>
      issuesOf(run([planned(1, at(13), at(17), 4, fields)], { mode: 'Track', statusDate: MON, statusTime: at(15, 30) }), 1);
    expect(issues(at(15, 30))).toEqual([]);
    expect(issues(at(15, 31))).toEqual(['W_FUTURE_ACTUAL']);
    expect(issues(0, { actualStart: MON, actualStartTime: at(13), actualFinish: MON, actualFinishTime: at(15, 30), progress: 100 })).toEqual([]);
  });

  it('a finish before the start on the clock is still one', () => {
    const r = run([planned(1, at(8), at(10), 2, { actualStart: MON, actualStartTime: at(10), actualFinish: MON, actualFinishTime: at(9), progress: 100 })], { mode: 'Track', statusDate: MON });
    expect(issuesOf(r, 1)).toEqual(['W_AF_BEFORE_AS']);
    expect(taskOf(r, 1).actualDuration).toBe(1);
  });

  it('a finish on a day off counts as the last working hour before it, for its variance and what follows', () => {
    // Mon–Sat. Planned to Saturday 17:00, finished on Sunday 10:00: on time, and the next task still starts Monday 08:00.
    const seal = makeTask(1, { plannedStart: FRI, plannedDuration: 16, plannedFinish: SAT, plannedFinishTime: at(17), actualStart: FRI, actualFinish: SUN, actualFinishTime: at(10), progress: 100 });
    const motor = makeTask(2, { plannedStart: NEXT_MON, plannedStartTime: at(8), plannedDuration: 2, plannedFinish: NEXT_MON, plannedFinishTime: at(10), predecessorsText: '1' });
    const status = { mode: 'Track', statusDate: NEXT_MON, statusTime: at(8) } as const;
    const r = run([seal, motor], status, MON_SAT);
    expect(taskOf(r, 1).variance).toBe(0);
    expect(startOf(r, 2)).toEqual([NEXT_MON, at(8)]);
    // Finished at Monday's opening hour: the same moment as Saturday's last hour, not a day later.
    const monday = run([{ ...seal, actualFinish: NEXT_MON, actualFinishTime: at(8) }, motor], status, MON_SAT);
    expect([taskOf(monday, 1).variance, ...startOf(monday, 2)]).toEqual([0, NEXT_MON, at(8)]);
  });

  it('a task started on a day off lets its SS successor start with the next working hour', () => {
    const r = run(
      [
        makeTask(1, { plannedStart: NEXT_MON, plannedDuration: 8, plannedFinish: NEXT_MON, plannedFinishTime: at(17), actualStart: SUN, actualStartTime: at(14), progress: 10 }),
        makeTask(2, { plannedStart: NEXT_MON, plannedStartTime: at(8), plannedDuration: 4, plannedFinish: NEXT_MON, plannedFinishTime: at(12), predecessorsText: '1SS' }),
      ],
      { mode: 'Track', statusDate: NEXT_MON, statusTime: at(8) },
      MON_FRI,
    );
    expect([...startOf(r, 2), taskOf(r, 2).variance]).toEqual([NEXT_MON, at(8), 0]);
  });

  it('progress without an Actual Start starts at the planned hour, not at 08:00', () => {
    const r = run([planned(1, at(13), at(17), 4, { progress: 50 })], { mode: 'Track', statusDate: MON, statusTime: at(15) });
    expect(startOf(r, 1)).toEqual([MON, at(13)]);
    expect(taskOf(r, 1).actualDuration).toBe(2);
    expect(r.issues.find((i) => i.code === 'W_PROGRESS_NO_AS')?.fix).toEqual({ kind: 'setActualStart', taskId: 1, value: MON, time: at(13) });
  });
});

describe('a milestone reached (§5.14)', () => {
  const track = { mode: 'Track', statusDate: MON, statusTime: at(11) } as const;
  const shutdown = planned(1, at(8), at(8), 0);
  const watch = planned(2, at(13), at(14), 1, { predecessorsText: '1SS+4' });

  it('is shown at the time it was reached, inside an hour too', () => {
    const r = run([{ ...shutdown, actualStart: MON, actualStartTime: at(9, 30), actualFinish: MON, actualFinishTime: at(9, 30), progress: 100 }], track);
    expect([...startOf(r, 1), ...finishOf(r, 1)]).toEqual([MON, at(9, 30), MON, at(9, 30)]);
    expect(r.summary).toMatchObject({ forecastFinish: MON, forecastFinishTime: at(9, 30) });
  });

  it('is one moment whichever cell its time is in', () => {
    const start = { actualStart: MON, actualStartTime: at(10) };
    const finish = { actualFinish: MON, actualFinishTime: at(10) };
    const results = [start, finish, { ...start, ...finish }].map((fields) => run([{ ...shutdown, ...fields, progress: 100 }, watch], track));
    for (const r of results) {
      expect([...startOf(r, 1), ...finishOf(r, 1)]).toEqual([MON, at(10), MON, at(10)]);
      expect(startOf(r, 2)).toEqual([MON, at(15)]); // 4 working hours after 10:00
    }
  });

  it('at the end of a Friday it stays on Friday', () => {
    const poured = makeTask(1, { plannedDuration: 0, plannedStart: FRI, plannedStartTime: at(17), plannedFinish: FRI, plannedFinishTime: at(17), predecessorsText: '3', actualStart: FRI, actualStartTime: at(17), actualFinish: FRI, actualFinishTime: at(17), progress: 100 });
    const work = makeTask(3, { plannedStart: FRI, plannedDuration: 8, plannedFinish: FRI, plannedFinishTime: at(17), actualStart: FRI, actualFinish: FRI, actualFinishTime: at(17), progress: 100 });
    const next = makeTask(2, { plannedStart: NEXT_MON, plannedStartTime: at(8), plannedDuration: 1, plannedFinish: NEXT_MON, plannedFinishTime: at(9), predecessorsText: '1SS+1d' });
    const r = run([work, poured, next], { mode: 'Track', statusDate: FRI }, MON_FRI);
    expect([...startOf(r, 1), ...finishOf(r, 1)]).toEqual([FRI, at(17), FRI, at(17)]);
    expect([...startOf(r, 2), taskOf(r, 2).variance]).toEqual([NEXT_MON, at(8), 0]);
  });

  it('1–99 % is not reached: no stand-in start, and no quick fix that would reach it', () => {
    const r = compute(
      makeProject({ mode: 'Track', statusDate: '2026-11-13' }),
      [
        makeTask(1, { plannedStart: '2026-11-13', plannedDuration: 4, plannedFinish: '2026-11-16' }),
        makeTask(2, { plannedStart: '2026-11-16', plannedDuration: 0, plannedFinish: '2026-11-16', predecessorsText: '1', progress: 50 }),
      ],
      createCalendar([]),
    );
    expect(taskOf(r, 2).forecastFinish).toBe('2026-11-17'); // with its predecessor, not on the day after the status date
    const issue = r.issues.find((i) => i.taskId === 2)!;
    expect([issue.code, issue.fix]).toEqual(['W_PROGRESS_NO_AS', undefined]);
  });
});

describe('Track mode keeps the baseline (§5.4)', () => {
  const track = { mode: 'Track', statusDate: '2026-10-30' } as const;

  it('a stored start past the last hour is the next day’s first, listed as a change; the finish follows from the duration', () => {
    const r = run([planned(1, at(19), at(20), 2)], track); // a night shift in an 08:00–17:00 plan
    expect(taskOf(r, 1)).toMatchObject({ plannedStart: TUE, plannedStartTime: at(8), plannedFinish: TUE, plannedFinishTime: at(10) });
    expect(r.changes.map((c) => c.field)).toEqual(['Planned Start', 'Planned Finish']);
    expect(issuesOf(r, 1)).toEqual(['W_NONWORKDAY', 'W_FINISH_RECALC']);
  });

  it('a milestone keeps its moment when its predecessor goes, or comes back', () => {
    const [end, start] = [planned(1, at(17), at(17), 0), planned(1, at(8), at(8), 0)];
    const before = planned(2, at(8), at(17), 8);
    for (const predecessorsText of ['', '2']) {
      expect(taskOf(run([before, { ...end, predecessorsText }], track), 1)).toMatchObject({ plannedFinish: MON, plannedFinishTime: at(17) });
      expect(taskOf(run([before, { ...start, predecessorsText }], track), 1)).toMatchObject({ plannedFinish: MON, plannedFinishTime: at(8) });
    }
    expect(run([before, { ...end, predecessorsText: '' }], track).changes).toEqual([]);
  });

  it('what follows a milestone that lost its predecessor goes on from its moment', () => {
    const next = makeTask(3, { isNewThisSession: true, plannedDuration: 1, predecessorsText: '1' });
    expect(taskOf(run([planned(1, at(17), at(17), 0), next], track), 3)).toMatchObject({ plannedStart: TUE, plannedStartTime: at(8) });
    // Kept at 08:00 though it now has a predecessor that ends at 17:00: forecast for the next morning, not an hour early.
    const late = run([planned(2, at(8), at(17), 8), planned(1, at(8), at(8), 0, { predecessorsText: '2' })], track);
    expect(finishOf(late, 1)).toEqual([TUE, at(8)]);
  });
});

describe('the S-curve and this week in hours (§5.9)', () => {
  it('a job done exactly to plan has the same planned and actual line', () => {
    const done = (id: number, start: number, days: string, finish: number, hours: number) =>
      makeTask(id, { plannedStart: MON, plannedStartTime: start, plannedDuration: hours, plannedFinish: days, plannedFinishTime: finish, actualStart: MON, actualStartTime: start, actualFinish: days, actualFinishTime: finish, progress: 100 });
    const r = run([done(1, at(8), TUE, at(9), 9), done(2, at(13), MON, at(15), 2)], { mode: 'Track', statusDate: TUE });
    expect(r.sCurve.map((p) => p.actual)).toEqual(r.sCurve.map((p) => p.planned));
    expect(r.summary.weekActualDelta).toBe(r.summary.weekPlannedDelta);
  });

  it('the status date has a second point at its end while working hours are left, so both lines reach 100', () => {
    const task = planned(1, at(8), at(17), 8, { actualStart: MON, actualStartTime: at(8), progress: 25 });
    const r = run([task], { mode: 'Track', statusDate: MON, statusTime: at(10) });
    expect(r.sCurve).toEqual([
      { date: MON, planned: 25, actual: 25, forecast: 25 },
      { date: MON, planned: 100, actual: null, forecast: 100 },
    ]);
    expect(run([task], { mode: 'Track', statusDate: MON }).sCurve.filter((p) => p.date === MON)).toHaveLength(1); // the end of the day: one
  });

  it('this week goes from the same time 7 days earlier (§5.8), so work done to plan is 7 days’ whatever the hour', () => {
    // 240 hours around the clock from 1 Nov, done exactly to plan: 7 days are 168 hours, 70 %.
    const night: TimeSettings = { unit: 'Hours', hoursPerDay: 24, workStart: 0 };
    const task = makeTask(1, { plannedStart: '2026-11-01', plannedStartTime: 0, plannedDuration: 240, actualStart: '2026-11-01', actualStartTime: 0 });
    for (const hour of [0, 6, 10, 18, 24]) {
      const r = run([{ ...task, progress: Math.round(((9 * 24 + hour) / 240) * 100) }], { time: night, projectStart: '2026-11-01', statusDate: '2026-11-10', statusTime: at(hour) });
      expect(r.summary.weekPlannedDelta).toBeCloseTo(70, 10);
      expect(Math.abs(r.summary.weekActualDelta - 70)).toBeLessThan(0.5); // Progress is a whole percent
    }
  });
});

describe('a quick fix changes no number (§5.5)', () => {
  const apply = (t: Task, fix: QuickFix): Task => {
    if (fix.kind === 'setActualStart') return { ...t, actualStart: fix.value, actualStartTime: fix.time };
    if (fix.kind !== 'setActualFinish') return t;
    return { ...t, actualFinish: fix.value, actualFinishTime: fix.time, ...(fix.actualStart ? { actualStart: fix.actualStart, actualStartTime: fix.actualStartTime } : {}) };
  };
  const cases: [string, Task][] = [
    ['100 % without a finish', planned(1, at(8), at(12), 4, { progress: 100, actualStart: MON, actualStartTime: at(9) })],
    ['100 % without dates', planned(1, at(9), at(12), 3, { progress: 100 })],
    ['progress without a start', planned(1, at(9), at(17), 7, { progress: 40 })],
    ['a finish without a start', planned(1, at(8), at(12), 4, { actualFinish: MON, actualFinishTime: at(11) })],
    ['a milestone at 100 % without dates', planned(1, at(8), at(8), 0, { progress: 100 })],
    ['a milestone with a start only', planned(1, at(8), at(8), 0, { actualStart: MON, actualStartTime: at(10) })],
  ];
  it.each(cases)('%s', (_, task) => {
    const next = planned(2, at(14), at(16), 2, { predecessorsText: '1' });
    for (const statusTime of [at(14), at(14, 30), undefined]) {
      const project = { mode: 'Track', statusDate: MON, statusTime } as const;
      const before = run([task, next], project);
      const fixes = before.issues.filter((i) => i.taskId === 1 && i.fix);
      expect(fixes.length).toBeGreaterThan(0);
      for (const { fix } of fixes) {
        const after = run([apply(task, fix!), next], project);
        const numbers = (r: ComputeResult) => ({
          tasks: r.tasks.map(({ actualStart: _s, actualStartTime: _t, actualFinishTime: _f, ...rest }) => rest),
          summary: r.summary,
          curve: r.sCurve,
        });
        expect(numbers(after)).toEqual(numbers(before));
        expect(issuesOf(after, 1)).not.toContain('W_FUTURE_ACTUAL');
      }
    }
  });
});
