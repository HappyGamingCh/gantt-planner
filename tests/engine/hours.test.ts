// Hours plans (SPEC §5.14): the working day's hours, scheduling in hours, the status time, actual times.
import { describe, expect, it } from 'vitest';
import { createCalendar } from '../../src/engine/calendar';
import { compute } from '../../src/engine/compute';
import { dayFraction, finishIndexAt, hourEnd, hourStart, hoursProblem, startIndexAt } from '../../src/engine/hours';
import { formatLinks, parsePredecessors } from '../../src/engine/links';
import type { Project, Task, TimeSettings } from '../../src/engine/types';
import { issuesOf, makeProject, makeTask, taskOf } from './helpers';

// 8 hours from 08:00 with a 12:00–13:00 break: 08 09 10 11 · 13 14 15 16. Every day of the week works.
const H8: TimeSettings = { unit: 'Hours', hoursPerDay: 8, workStart: 8 * 60, breakStart: 12 * 60, breakEnd: 13 * 60 };
const at = (h: number, m = 0) => h * 60 + m;
const MON = '2026-11-02';
const TUE = '2026-11-03';
const run = (tasks: Task[], project: Partial<Project> = {}, holidays: string[] = []) =>
  compute(makeProject({ time: H8, statusDate: '2026-10-30', ...project }), tasks, createCalendar(holidays, undefined, project.time ?? H8));

describe('the working day’s hours', () => {
  it('hour k starts at Work Starts + k hours, after the break', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((k) => hourStart(k, H8))).toEqual([at(8), at(9), at(10), at(11), at(13), at(14), at(15), at(16)]);
    expect(hourEnd(7, H8)).toBe(at(17));
  });

  it('a start time picks the hour it falls in, or the next working one', () => {
    expect(startIndexAt(at(10, 30), H8)).toBe(2);
    expect(startIndexAt(at(12, 30), H8)).toBe(4); // in the break: 13:00
    expect(startIndexAt(at(6), H8)).toBe(0);
    expect(startIndexAt(at(17, 30), H8)).toBe(8); // after the last hour: the next day's first
  });

  it('a finish time picks the hour that ends by it, or the one it falls in', () => {
    expect(finishIndexAt(at(15), H8)).toBe(5); // 14:00–15:00
    expect(finishIndexAt(at(15, 30), H8)).toBe(6);
    expect(finishIndexAt(at(12, 30), H8)).toBe(3); // in the break: 11:00–12:00
    expect(finishIndexAt(at(8), H8)).toBe(-1); // before the first hour ends: the previous day's last
  });

  it('draws a time at its share of the working day', () => {
    expect([at(8), at(12), at(12, 30), at(13), at(17)].map((m) => dayFraction(m, H8))).toEqual([0, 0.5, 0.5, 0.5, 1]);
  });

  it('refuses a break that isn’t on an hour, or a day past midnight', () => {
    expect(hoursProblem(H8)).toBeNull();
    expect(hoursProblem({ ...H8, breakStart: at(12, 30), breakEnd: at(13) })).toMatch(/break starts on one of the working hours/);
    expect(hoursProblem({ unit: 'Hours', hoursPerDay: 10, workStart: at(16) })).toMatch(/after midnight/);
    expect(hoursProblem({ unit: 'Hours', hoursPerDay: 24, workStart: 0 })).toBeNull();
  });
});

describe('lags in an hours plan (§5.2, §5.14)', () => {
  it('reads hours, `h`, and days that come to whole hours; keeps the `d`', () => {
    expect(parsePredecessors('3+2, 4SS-1h, 5FF+1d', 8).map((t) => t.link)).toEqual([
      { predId: 3, type: 'FS', lag: 2 },
      { predId: 4, type: 'SS', lag: -1 },
      { predId: 5, type: 'FF', lag: 1, unit: 'd' },
    ]);
    expect(formatLinks(parsePredecessors('3+2h, 5ff+0.5d', 8).map((t) => t.link!))).toBe('3FS+2, 5FF+0.5d');
    expect(parsePredecessors('3+0.5, 4+0.3d', 8).map((t) => t.error)).toEqual(['bad', 'bad']); // not whole hours
    expect(parsePredecessors('3+2h').map((t) => t.error)).toEqual(['bad']); // a days plan has no hours
    expect(parsePredecessors('3+2d').map((t) => t.link)).toEqual([{ predId: 3, type: 'FS', lag: 2 }]); // a days plan's d is its unit
  });
});

describe('scheduling in hours (§5.4, §5.14)', () => {
  const result = run([
    makeTask(1, { plannedStart: MON, plannedStartTime: at(11), plannedDuration: 3 }),
    makeTask(2, { plannedDuration: 2, predecessorsText: '1' }),
    makeTask(3, { plannedDuration: 1, predecessorsText: '2' }),
    makeTask(4, { plannedStart: MON, plannedDuration: 10 }),
    makeTask(5, { plannedDuration: 1, predecessorsText: '1+2' }),
    makeTask(6, { plannedDuration: 1, predecessorsText: '1+1d' }),
    makeTask(7, { plannedDuration: 0, predecessorsText: '1' }),
    makeTask(8, { plannedDuration: 2, predecessorsText: '1FF' }),
  ]);
  const times = (id: number) => {
    const r = taskOf(result, id);
    return [r.plannedStart, r.plannedStartTime, r.plannedFinish, r.plannedFinishTime];
  };

  it('a 3-hour task from 11:00 runs 11:00–12:00 and 13:00–15:00', () => {
    expect(times(1)).toEqual([MON, at(11), MON, at(15)]);
    expect(taskOf(result, 1).plannedDuration).toBe(3);
  });

  it('FS goes on in the next working hour, into the next day', () => {
    expect(times(2)).toEqual([MON, at(15), MON, at(17)]);
    expect(times(3)).toEqual([TUE, at(8), TUE, at(9)]);
    expect(times(4)).toEqual([MON, at(8), TUE, at(10)]); // 8 hours on Monday, 2 on Tuesday
  });

  it('lags in hours and in days; FF; a milestone at the end of an hour', () => {
    expect(times(5)).toEqual([TUE, at(8), TUE, at(9)]); // 15:00 + 2 hours = Tuesday 08:00
    expect(times(6)).toEqual([TUE, at(15), TUE, at(16)]); // + one working day (8 hours)
    expect(taskOf(result, 6).predecessorsText).toBe('1FS+1d');
    expect(taskOf(result, 7)).toMatchObject({ plannedFinish: MON, plannedFinishTime: at(15) });
    expect(times(8)).toEqual([MON, at(13), MON, at(15)]);
  });

  it('a milestone is a moment: it starts when it finishes', () => {
    expect(times(7)).toEqual([MON, at(15), MON, at(15)]);
    // Read back from a saved file (Start = Finish): no "driven by predecessors" in Plan mode, the same moment in Track.
    const saved = makeTask(7, { plannedStart: MON, plannedStartTime: at(15), plannedDuration: 0, plannedFinish: MON, plannedFinishTime: at(15), predecessorsText: '1' });
    const task1 = makeTask(1, { plannedStart: MON, plannedStartTime: at(11), plannedDuration: 3, plannedFinish: MON, plannedFinishTime: at(15) });
    const ss = makeTask(9, { plannedStart: MON, plannedDuration: 1, plannedFinish: MON, plannedFinishTime: at(9), predecessorsText: '7SS' });
    for (const mode of ['Plan', 'Track'] as const) {
      const r = run([task1, saved, ss], { mode });
      expect(issuesOf(r, 7)).toEqual([]);
      expect(r.changes.filter((c) => c.taskId === 7)).toEqual([]);
      expect(taskOf(r, 7)).toMatchObject({ plannedStartTime: at(15), plannedFinishTime: at(15) });
      expect(taskOf(r, 9)).toMatchObject({ plannedStart: MON, plannedStartTime: at(8) }); // SS: from the start of its day, as in a days plan
    }
  });

  it('a start on a holiday moves to the next working day’s first hour', () => {
    const r = run([makeTask(1, { plannedStart: MON, plannedStartTime: at(14), plannedDuration: 1 })], {}, [MON]);
    expect(taskOf(r, 1)).toMatchObject({ plannedStart: TUE, plannedStartTime: at(8) });
    expect(issuesOf(r, 1)).toContain('W_NONWORKDAY');
  });

  it('a missing duration is 1 hour', () => {
    const r = run([makeTask(1, { plannedStart: MON })]);
    expect(taskOf(r, 1).plannedDuration).toBe(1);
    expect(r.issues.find((i) => i.code === 'W_NO_DURATION')?.message).toBe('Task 1: no duration, set to 1 hour');
  });
});

describe('tracking in hours (§5.6, §5.14)', () => {
  // Status: Monday 13:30 — the hours that end by then are done (08–12); R = 13:00.
  const result = run(
    [
      makeTask(1, { plannedStart: MON, plannedDuration: 4, plannedFinish: MON, plannedFinishTime: at(12), actualStart: MON, progress: 50 }),
      makeTask(2, { plannedStart: MON, plannedStartTime: at(9), plannedDuration: 2, plannedFinish: MON, plannedFinishTime: at(11) }),
      makeTask(3, { plannedStart: MON, plannedStartTime: at(9), plannedDuration: 3, plannedFinish: MON, plannedFinishTime: at(12), actualStart: MON, actualStartTime: at(9), actualFinish: MON, actualFinishTime: at(14), progress: 100 }),
    ],
    { mode: 'Track', statusDate: MON, statusTime: at(13, 30) },
  );

  it('remaining work runs from the first working hour after the status time', () => {
    // 4 hours at 50%: 2 hours left, 13:00–15:00, 2 working hours after 12:00 (the break doesn't count).
    expect(taskOf(result, 1)).toMatchObject({ forecastFinish: MON, forecastFinishTime: at(15), variance: 2 });
    expect(taskOf(result, 2)).toMatchObject({ forecastStart: MON, forecastStartTime: at(13), forecastFinishTime: at(15), variance: 3, status: 'Late' });
  });

  it('actual times count hours; a completed task’s variance is in hours', () => {
    expect(taskOf(result, 3)).toMatchObject({ actualDuration: 4, status: 'Completed', variance: 1 });
  });

  it('planned % is as of the status time', () => {
    // Task 1: 4 of 4 planned hours by 12:00 → 100; task 2: 2 of 2 → 100; task 3: 3 of 3 → 100.
    expect(result.summary.plannedPct).toBe(100);
    const early = run([makeTask(1, { plannedStart: MON, plannedDuration: 4 })], { mode: 'Track', statusDate: MON, statusTime: at(10) });
    expect(early.summary.plannedPct).toBe(50); // 08–10 of 08–12
    expect(early.summary).toMatchObject({ durationDays: 4, elapsedDays: 2 });
  });

  it('a milestone not reached yet follows a predecessor that finishes after the status time, on R’s day', () => {
    // Status 10:00 → R = 10:00–11:00. Task 1 (4 hours, 50 %) has 2 hours left: 10:00–12:00; its milestone is at 12:00.
    const r = run(
      [makeTask(1, { plannedStart: MON, plannedDuration: 4, actualStart: MON, progress: 50 }), makeTask(2, { plannedDuration: 0, predecessorsText: '1' })],
      { mode: 'Track', statusDate: MON, statusTime: at(10) },
    );
    expect(taskOf(r, 1)).toMatchObject({ forecastFinish: MON, forecastFinishTime: at(12) });
    expect(taskOf(r, 2)).toMatchObject({ forecastStart: MON, forecastStartTime: at(12), forecastFinish: MON, forecastFinishTime: at(12) });
  });

  it('a reached milestone is a moment: a start milestone’s date without a time is its day’s start', () => {
    const r = run(
      [
        makeTask(1, { plannedStart: MON, plannedDuration: 0, plannedFinish: MON, actualFinish: MON }), // a start milestone
        makeTask(2, { plannedStart: MON, plannedDuration: 2 }),
        makeTask(3, { plannedDuration: 0, predecessorsText: '2', actualStart: MON, actualStartTime: at(10), actualFinish: MON, actualFinishTime: at(10) }),
        makeTask(4, { plannedDuration: 0, predecessorsText: '2', actualFinish: MON }), // an end milestone: its day's end
      ],
      { mode: 'Track', statusDate: MON, statusTime: at(17) },
    );
    expect(taskOf(r, 1)).toMatchObject({ status: 'Completed', variance: 0, actualStart: MON, actualStartTime: at(8), actualFinishTime: at(8), forecastFinishTime: at(8) });
    expect(taskOf(r, 3)).toMatchObject({ status: 'Completed', variance: 0, actualStartTime: at(10), actualFinishTime: at(10), forecastStartTime: at(10), forecastFinishTime: at(10) });
    expect(taskOf(r, 4)).toMatchObject({ status: 'Completed', variance: 6, actualStartTime: at(17), actualFinishTime: at(17) }); // planned 10:00; the break isn't worked
    expect(r.issues.filter((i) => i.code === 'W_AF_BEFORE_AS')).toEqual([]);
  });

  it('a status date without a time is the end of its working day', () => {
    const r = run([makeTask(1, { plannedStart: MON, plannedDuration: 10 })], { mode: 'Track', statusDate: MON });
    expect(r.summary).toMatchObject({ elapsedDays: 8, plannedPct: 80 });
  });
});
