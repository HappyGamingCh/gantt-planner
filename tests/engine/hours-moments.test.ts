// Hours plans, moments (SPEC §5.4–§5.7, §5.9, §5.10, §5.14): work outside the working hours is shown when it was done, a
// milestone stored in Track mode keeps the moment it has, a status time of 00:00 is the end of the day before.
import { describe, expect, it } from 'vitest';
import { createCalendar } from '../../src/engine/calendar';
import { compute } from '../../src/engine/compute';
import type { ComputeResult, Project, Task, TimeSettings } from '../../src/engine/types';
import { issuesOf, makeProject, makeTask, taskOf } from './helpers';

const H8: TimeSettings = { unit: 'Hours', hoursPerDay: 8, workStart: 8 * 60, breakStart: 12 * 60, breakEnd: 13 * 60 }; // 08:00–17:00
const at = (h: number, m = 0) => h * 60 + m;
const [SUN, MON, TUE, THU, FRI, SAT] = ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-05', '2026-11-06', '2026-11-07'];
const [NEXT_SUN, NEXT_MON] = ['2026-11-08', '2026-11-09'];
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const MON_FRI = [1, 2, 3, 4, 5];
const run = (tasks: Task[], project: Partial<Project> = {}, week = EVERY_DAY, holidays: string[] = []) =>
  compute(makeProject({ time: H8, statusDate: '2026-10-30', ...project }), tasks, createCalendar(holidays, week, project.time ?? H8));

/** Fields for a start and a finish, each a day and a time. */
type When = [day: string, time: number];
const plan = (start: When | undefined, finish?: When): Partial<Task> => ({
  ...(start ? { plannedStart: start[0], plannedStartTime: start[1] } : {}),
  ...(finish ? { plannedFinish: finish[0], plannedFinishTime: finish[1] } : {}),
});
const done = (start: When, finish: When): Partial<Task> => ({ actualStart: start[0], actualStartTime: start[1], actualFinish: finish[0], actualFinishTime: finish[1], progress: 100 });
const planned = (r: ComputeResult, id: number) => {
  const t = taskOf(r, id);
  return [t.plannedStart, t.plannedStartTime, t.plannedFinish, t.plannedFinishTime];
};
const forecast = (r: ComputeResult, id: number) => {
  const t = taskOf(r, id);
  return [t.forecastStart, t.forecastStartTime, t.forecastFinish, t.forecastFinishTime];
};
const changesOf = (r: ComputeResult, id: number) => r.changes.filter((c) => c.taskId === id).map((c) => [c.field, c.from, c.to]);

describe('work outside the working hours is shown when it was done (§5.14)', () => {
  const status = { mode: 'Track', statusDate: TUE, statusTime: at(10) } as const;
  const bundle = (finish: When) => makeTask(1, { plannedDuration: 8, ...plan([MON, at(8)], [MON, at(17)]), ...done([MON, at(8)], finish) });
  const next = makeTask(2, { plannedDuration: 2, ...plan([TUE, at(8)], [TUE, at(10)]), predecessorsText: '1' });

  it('a finish in the night: on time, on the date and at the time it was finished', () => {
    for (const finish of [[TUE, at(2)], [MON, at(19)], [TUE, at(8)]] as When[]) {
      const r = run([bundle(finish), next], status);
      expect(forecast(r, 1)).toEqual([MON, at(8), ...finish]);
      expect(taskOf(r, 1)).toMatchObject({ variance: 0, status: 'Completed', actualDuration: 8 });
      expect(forecast(r, 2).slice(0, 2)).toEqual([TUE, at(10)]); // what follows is counted from Monday's last hour: with the status time
    }
  });

  it('the project’s finish is that moment too; inside the working hours it is the hour, as before', () => {
    expect(run([bundle([TUE, at(2)])], status).summary).toMatchObject({ forecastFinish: TUE, forecastFinishTime: at(2), finishVariance: 0 });
    expect(run([bundle([TUE, at(8, 20)])], status).summary).toMatchObject({ forecastFinish: TUE, forecastFinishTime: at(9), finishVariance: 1 });
  });

  it('work on days off: the bar is on the days it was done, not on Friday', () => {
    const hydrotest = makeTask(1, { plannedDuration: 8, ...plan([FRI, at(8)], [FRI, at(17)]), ...done([SAT, at(22)], [NEXT_SUN, at(6)]) });
    const r = run([hydrotest], { mode: 'Track', statusDate: NEXT_MON, statusTime: at(10) }, MON_FRI);
    expect(forecast(r, 1)).toEqual([SAT, at(22), NEXT_SUN, at(6)]);
    expect(taskOf(r, 1)).toMatchObject({ variance: 0, actualDuration: 1 });
  });

  it('a start after the last hour is shown as typed, while its hours count from the next morning', () => {
    const r = run([makeTask(1, { plannedDuration: 8, ...plan([TUE, at(8)], [TUE, at(17)]), actualStart: MON, actualStartTime: at(18), progress: 50 })], status);
    expect(forecast(r, 1)).toEqual([MON, at(18), TUE, at(15)]); // 4 hours left after 10:00
    expect(taskOf(r, 1).actualDuration).toBe(2);
  });

  it('the curve reaches 100 on the day off the last work was done', () => {
    const r = run(
      [
        makeTask(1, { plannedDuration: 8, ...plan([THU, at(8)], [THU, at(17)]), ...done([THU, at(8)], [THU, at(17)]) }),
        makeTask(2, { plannedDuration: 8, ...plan([FRI, at(8)], [FRI, at(17)]), ...done([SAT, at(22)], [NEXT_SUN, at(6)]) }),
      ],
      { mode: 'Track', projectStart: THU, statusDate: NEXT_MON, statusTime: at(10) },
      MON_FRI,
    );
    expect(r.summary.actualPct).toBe(100);
    expect(r.sCurve.map((p) => [p.date, p.planned, p.actual])).toEqual([[THU, 50, 50], [FRI, 100, 50], [NEXT_SUN, 100, 100]]);
  });
});

describe('the curve and work after the last hour (§5.9)', () => {
  it('a task started after that day’s last hour is at 0 there, and at its progress on the status date', () => {
    // Started Monday 18:00, 60 % on Tuesday 06:30, before the first hour: no working hour lies between.
    const r = run([makeTask(1, { plannedDuration: 8, ...plan([TUE, at(8)], [TUE, at(17)]), actualStart: MON, actualStartTime: at(18), progress: 60 })], { mode: 'Track', statusDate: TUE, statusTime: at(6, 30) });
    expect(r.sCurve.filter((p) => p.actual !== null).map((p) => [p.date, p.actual])).toEqual([[MON, 0], [TUE, 60]]);
    expect(r.summary).toMatchObject({ actualPct: 60, weekActualDelta: 60 });
  });

  it('weekend work that ended at midnight is done at the end of that day off', () => {
    // Done on Sunday from 08:00 to 24:00 (Monday 00:00), a Mon–Fri plan with the status at that very moment.
    const r = run([makeTask(1, { plannedDuration: 8, ...plan([FRI, at(8)], [FRI, at(17)]), ...done([NEXT_SUN, at(8)], [NEXT_MON, 0]) })], { mode: 'Track', projectStart: FRI, statusDate: NEXT_MON, statusTime: 0 }, MON_FRI);
    expect([r.summary.actualPct, r.sCurve.find((p) => p.date === NEXT_SUN)!.actual]).toEqual([100, 100]);
  });

  it('on the status date it is the progress reported, whatever the hours say', () => {
    // 100 % with an Actual Start later that day: the KPI counts it, so the curve does.
    const r = run([makeTask(1, { plannedDuration: 8, ...plan([MON, at(8)], [MON, at(17)]), actualStart: MON, actualStartTime: at(20), progress: 100 })], { mode: 'Track', statusDate: MON, statusTime: at(11, 30) });
    expect([r.summary.actualPct, r.sCurve.find((p) => p.date === MON)!.actual, r.summary.weekActualDelta]).toEqual([100, 100, 100]);
  });
});

describe('Actual Duration in hours is at least 1 once the task has started (§5.5)', () => {
  const started = (start: number, statusTime: number) =>
    taskOf(run([makeTask(1, { plannedDuration: 8, ...plan([MON, at(8)], [MON, at(17)]), actualStart: MON, actualStartTime: start, progress: 10 })], { mode: 'Track', statusDate: MON, statusTime }), 1).actualDuration;

  it('in its first hour, and for one started after the last hour', () => {
    expect([started(at(9), at(9, 30)), started(at(8), at(9, 30)), started(at(18), at(20))]).toEqual([1, 1, 1]);
  });

  it('stays blank for a start after the status time; a major task’s is that of its tasks', () => {
    expect(started(at(10), at(9, 30))).toBeUndefined();
    const job = [makeTask(1, { level: 1 }), makeTask(2, { level: 2, plannedDuration: 8, ...plan([MON, at(8)], [MON, at(17)]), actualStart: MON, actualStartTime: at(9), progress: 10 })];
    expect(taskOf(run(job, { mode: 'Track', statusDate: MON, statusTime: at(9, 30) }), 1).actualDuration).toBe(1);
  });
});

describe('a milestone stored in Track mode (§5.4)', () => {
  const track = { mode: 'Track' } as const;

  it('after the last working hour before a day off: one moment, the next working day’s first hour', () => {
    const r = run([makeTask(1, { plannedDuration: 0, ...plan([FRI, at(18)], [FRI, at(18)]) })], track, MON_FRI);
    expect(planned(r, 1)).toEqual([NEXT_MON, at(8), NEXT_MON, at(8)]);
    expect(taskOf(r, 1)).toMatchObject({ variance: 0, status: 'Not Started' });
    expect(changesOf(r, 1)).toEqual([['Planned Start', `${FRI} 18:00`, `${NEXT_MON} 08:00`], ['Planned Finish', `${FRI} 18:00`, `${NEXT_MON} 08:00`]]);
  });

  it('with only one of its dates keeps that moment, linked or not', () => {
    const isolate = makeTask(1, { plannedDuration: 3, ...plan([MON, at(8)], [MON, at(11)]) });
    const open = makeTask(3, { plannedDuration: 4, ...plan([MON, at(11)], [MON, at(16)]), predecessorsText: '2' });
    for (const predecessorsText of ['1', '']) {
      for (const dates of [plan([MON, at(11)]), plan(undefined, [MON, at(11)]), plan([MON, at(11)], [MON, at(11)])]) {
        const r = run([isolate, makeTask(2, { plannedDuration: 0, predecessorsText, ...dates }), open], track);
        expect(planned(r, 2)).toEqual([MON, at(11), MON, at(11)]);
        expect([2, 3].map((id) => [taskOf(r, id).variance, taskOf(r, id).status])).toEqual([[0, 'Not Started'], [0, 'Not Started']]);
      }
    }
  });

  it('whose start alone has a time is at the start of the hour that falls in, linked or not, on its own day', () => {
    const isolate = makeTask(1, { plannedDuration: 3, ...plan([MON, at(8)], [MON, at(11)]) });
    for (const predecessorsText of ['1', '']) {
      const one = (fields: Partial<Task>) => run([isolate, makeTask(2, { plannedDuration: 0, predecessorsText, ...fields })], track);
      expect(planned(one(plan([MON, at(11, 30)])), 2)).toEqual([MON, at(11), MON, at(11)]);
      expect(planned(one(plan([TUE, at(7)])), 2)).toEqual([TUE, at(8), TUE, at(8)]); // not Monday's end
      expect(planned(one(plan([TUE, at(17)])), 2)).toEqual([TUE, at(17), TUE, at(17)]);
      // The finish typed as a date only: the start says when on that day, as with actual dates.
      const dated = one({ ...plan([MON, at(11)]), plannedFinish: MON });
      expect([planned(dated, 2), changesOf(dated, 2)]).toEqual([[MON, at(11), MON, at(11)], [['Planned Finish', MON, `${MON} 11:00`]]]);
      expect(planned(one({ plannedStart: MON, plannedFinish: MON }), 2)).toEqual(predecessorsText ? [MON, at(17), MON, at(17)] : [MON, at(8), MON, at(8)]);
    }
  });

  it('without its start: a start milestone starts where it finishes, in days as well', () => {
    const r = run([makeTask(1, { plannedDuration: 0, ...plan(undefined, [TUE, at(8)]) })], track);
    expect(planned(r, 1)).toEqual([TUE, at(8), TUE, at(8)]);
    const days = compute(makeProject({ mode: 'Track', statusDate: '2026-10-30' }), [makeTask(1, { plannedDuration: 0, plannedFinish: TUE })], createCalendar([]));
    expect(taskOf(days, 1)).toMatchObject({ plannedStart: TUE, plannedFinish: TUE, variance: 0 });
    expect(days.changes.map((c) => [c.field, c.to, c.reason])).toEqual([['Planned Start', TUE, 'Milestone: same as Planned Finish']]);
  });

  it('whose start was changed in Excel gives way to its finish, listed as a change', () => {
    const before = makeTask(1, { plannedDuration: 2, ...plan([MON, at(8)], [MON, at(10)]) });
    const r = run([before, makeTask(2, { plannedDuration: 0, ...plan([MON, at(14)], [MON, at(10)]), predecessorsText: '1' })], track);
    // Its finish is before its start: as for any task the start counts (below).
    expect(planned(r, 2)).toEqual([MON, at(14), MON, at(14)]);
    expect(changesOf(r, 2)).toEqual([['Planned Finish', `${MON} 10:00`, `${MON} 14:00`]]);
    const earlier = run([before, makeTask(2, { plannedDuration: 0, ...plan([MON, at(9)], [MON, at(10)]), predecessorsText: '1' })], track);
    expect(planned(earlier, 2)).toEqual([MON, at(10), MON, at(10)]);
    expect(changesOf(earlier, 2)).toEqual([['Planned Start', `${MON} 09:00`, `${MON} 10:00`]]);
  });

  it('typed on the other side of the break, or after the last hour, keeps the finish Save gave it: one working moment', () => {
    // 13:00 after work until 12:00, 23:59 after work until 17:00: Save leaves the start as typed and writes the finish.
    for (const [typed, finish] of [[at(13), at(12)], [at(23, 59), at(17)]] as const) {
      const r = run([makeTask(1, { plannedDuration: 2, ...plan([MON, finish - 120], [MON, finish]) }), makeTask(2, { plannedDuration: 0, ...plan([MON, typed], [MON, finish]), predecessorsText: '1' })], track);
      expect([planned(r, 2), changesOf(r, 2), issuesOf(r, 2)]).toEqual([[MON, finish, MON, finish], [], []]);
    }
    // Work has no such moment: from 13:00 it can't finish at 12:00.
    const work = run([makeTask(1, { plannedDuration: 1, ...plan([MON, at(13)], [MON, at(12)]) })], track);
    expect(planned(work, 1)).toEqual([MON, at(13), MON, at(14)]);
  });

  it('with the time in its finish only is at that moment, in the forecast too', () => {
    const r = run([makeTask(1, { plannedDuration: 0, plannedStart: MON, ...plan(undefined, [MON, at(10)]) })], track);
    expect([planned(r, 1), forecast(r, 1), taskOf(r, 1).variance]).toEqual([[MON, at(10), MON, at(10)], [MON, at(10), MON, at(10)], 0]);
    expect(changesOf(r, 1)).toEqual([['Planned Start', MON, `${MON} 10:00`]]);
    // A days plan's at midday, whose predecessor is gone: still at midday, not half a day early.
    const days = compute(makeProject({ mode: 'Track', statusDate: '2026-10-30' }), [makeTask(1, { plannedDuration: 0, plannedStart: MON, plannedFinish: MON, plannedFinishMidday: true })], createCalendar([]));
    expect(taskOf(days, 1)).toMatchObject({ plannedFinishMidday: true, forecastFinishMidday: true, variance: 0 });
  });

  it('on a day off isn’t late when it is reached at its planned moment, nor when the day became a holiday', () => {
    const crane = makeTask(1, { plannedDuration: 0, ...plan([SAT, at(8)], [SAT, at(8)]) });
    const reached = run([{ ...crane, ...done([SAT, at(8)], [SAT, at(8)]) }], { ...track, statusDate: NEXT_MON, statusTime: at(8) }, MON_FRI);
    expect(taskOf(reached, 1)).toMatchObject({ variance: 0, status: 'Completed' });
    const holiday = run([makeTask(1, { plannedDuration: 0, ...plan([THU, at(8)], [THU, at(8)]) })], track, EVERY_DAY, [THU]);
    expect(taskOf(holiday, 1)).toMatchObject({ variance: 0, status: 'Not Started' });
  });
});

describe('Track mode: a stored finish before its start (§5.4)', () => {
  it('follows from the duration, with a change and a note, as in Plan mode', () => {
    for (const mode of ['Track', 'Plan'] as const) {
      const days = compute(makeProject({ mode, statusDate: '2026-10-30' }), [makeTask(1, { plannedDuration: 3, plannedStart: '2026-11-12', plannedFinish: '2026-11-04' })], createCalendar([]));
      expect(taskOf(days, 1)).toMatchObject({ plannedStart: '2026-11-12', plannedFinish: '2026-11-14', plannedDuration: 3, variance: 0, status: 'Not Started' });
      expect(days.changes.map((c) => [c.field, c.from, c.to])).toEqual([['Planned Finish', '2026-11-04', '2026-11-14']]);
      expect(issuesOf(days, 1)).toEqual(['W_FINISH_RECALC']);
    }
    const hours = run([makeTask(1, { plannedDuration: 2, ...plan([MON, at(14)], [MON, at(10)]) })], { mode: 'Track' });
    expect(planned(hours, 1)).toEqual([MON, at(14), MON, at(16)]);
  });

  it('without a duration it counts as none was given: 1 day', () => {
    const r = compute(makeProject({ mode: 'Track', statusDate: '2026-10-30' }), [makeTask(1, { plannedStart: '2026-11-12', plannedFinish: '2026-11-04' })], createCalendar([]));
    expect(taskOf(r, 1)).toMatchObject({ plannedDuration: 1, plannedFinish: '2026-11-12' });
    expect(issuesOf(r, 1)).toEqual(['W_NO_DURATION', 'W_FINISH_RECALC']);
  });

  it('with a finish only, the start is counted back from it by the duration, not put on the Project Start', () => {
    // "Hydrotest", 3 days to 30 Nov, in a plan that starts on 2 Nov: it isn't weeks early.
    const job = (fields: Partial<Task>, others: Task[] = []) =>
      compute(makeProject({ mode: 'Track', statusDate: '2026-11-03' }), [...others, makeTask(2, { plannedFinish: '2026-11-30', ...fields })], createCalendar([], MON_FRI));
    const r = job({ plannedDuration: 3 });
    expect(taskOf(r, 2)).toMatchObject({ plannedStart: '2026-11-26', plannedFinish: '2026-11-30', forecastFinish: '2026-11-30', variance: 0 });
    expect(r.changes.map((c) => [c.field, c.to, c.reason])).toEqual([['Planned Start', '2026-11-26', 'From Planned Finish']]);
    expect(r.issues).toEqual([]);
    // Linked: its baseline stays where it is stored, and the forecast follows the predecessor.
    const linked = job({ plannedDuration: 3, predecessorsText: '1' }, [makeTask(1, { plannedDuration: 21, plannedStart: MON, plannedFinish: '2026-11-30' })]);
    expect(taskOf(linked, 2)).toMatchObject({ plannedStart: '2026-11-26', plannedFinish: '2026-11-30', forecastStart: '2026-12-03', status: 'Late' }); // the first task can only begin on 4 Nov
    // Without a duration it runs from the Project Start or its links' start to the finish, or is the 1 day it is given.
    expect(taskOf(job({}), 2)).toMatchObject({ plannedStart: MON, plannedFinish: '2026-11-30', plannedDuration: 21 });
    const none = job({ predecessorsText: '1' }, [makeTask(1, { plannedDuration: 25, plannedStart: MON, plannedFinish: '2026-12-04' })]);
    expect(taskOf(none, 2)).toMatchObject({ plannedStart: '2026-11-30', plannedFinish: '2026-11-30', plannedDuration: 1 });
    expect(issuesOf(none, 2)).toEqual(['W_NO_DURATION']);
    const hours = run([makeTask(1, { plannedDuration: 10, ...plan(undefined, [TUE, at(12)]) })], { mode: 'Track' });
    expect(planned(hours, 1)).toEqual([MON, at(10), TUE, at(12)]);
  });

  it('a baseline kept on a day off without a finish takes its work from the next working morning', () => {
    // A Saturday afternoon: the 1.5 days are Monday and Tuesday morning, where the forecast has them, so nothing is early.
    const r = compute(makeProject({ mode: 'Track', statusDate: '2026-10-30' }), [makeTask(1, { plannedDuration: 1.5, plannedStart: SAT, plannedStartPM: true })], createCalendar([], MON_FRI));
    expect(taskOf(r, 1)).toMatchObject({ plannedStart: SAT, plannedFinish: '2026-11-10', plannedFinishMidday: true, forecastFinish: '2026-11-10', variance: 0 });
    const hours = run([makeTask(1, { plannedDuration: 2, ...plan([SAT, at(10)]) })], { mode: 'Track' }, MON_FRI);
    expect([planned(hours, 1), taskOf(hours, 1).variance]).toEqual([[SAT, at(10), NEXT_MON, at(10)], 0]);
  });
});

describe('Plan mode: a linked milestone’s Planned Start inside its hour is not a change (§4.7)', () => {
  it('10:30 after a task that ends at 10:00, 18:00 after one that ends the day; another hour is', () => {
    const start = (minutes: number, hours: number) =>
      changesOf(run([makeTask(1, { plannedDuration: hours, ...plan([MON, at(8)]) }), makeTask(2, { plannedDuration: 0, ...plan([MON, minutes]), predecessorsText: '1' })]), 2).filter(([field]) => field === 'Planned Start');
    expect([start(at(10, 30), 2), start(at(18), 8), start(at(10), 2)]).toEqual([[], [], []]);
    expect(start(at(11), 2)).toEqual([['Planned Start', `${MON} 11:00`, `${MON} 10:00`]]);
  });
});

describe('a status time of 00:00 is the end of the day before (§5.14)', () => {
  const night: TimeSettings = { unit: 'Hours', hoursPerDay: 24, workStart: 0 };
  const day = [
    makeTask(1, { plannedDuration: 8, ...plan([SUN, at(8)], [SUN, at(17)]), actualStart: SUN, actualStartTime: at(8), progress: 50 }),
    makeTask(2, { plannedDuration: 2, ...plan([MON, at(8)], [MON, at(10)]), predecessorsText: '1' }),
  ];

  it('gives the same numbers as 24:00 of that day', () => {
    const at0 = run(day, { mode: 'Track', projectStart: SUN, statusDate: MON, statusTime: 0 });
    const at24 = run(day, { mode: 'Track', projectStart: SUN, statusDate: SUN, statusTime: at(24) });
    expect(at0).toEqual(at24);
    expect(at0.summary.plannedPct).toBe(50);
    expect(at0.sCurve.filter((p) => p.date === MON && p.actual !== null)).toEqual([]); // Monday hasn't begun
  });

  it('its quick fix sets that moment and changes no number', () => {
    const rotor = makeTask(1, { plannedDuration: 6, ...plan([TUE, at(8)]), progress: 100 });
    const project = { time: night, statusDate: MON, statusTime: 0 };
    const before = run([rotor], project);
    const fix = before.issues.find((i) => i.code === 'W_100_NO_AF')!.fix!;
    expect(fix).toMatchObject({ kind: 'setActualFinish', value: SUN, time: at(24), actualStart: SUN });
    if (fix.kind !== 'setActualFinish') throw new Error('another fix');
    const after = run([{ ...rotor, actualFinish: fix.value, actualFinishTime: fix.time, actualStart: fix.actualStart, actualStartTime: fix.actualStartTime }], project);
    expect(issuesOf(after, 1)).toEqual([]);
    expect([after.summary, after.sCurve, forecast(after, 1)]).toEqual([before.summary, before.sCurve, forecast(before, 1)]);
  });
});

describe('an end milestone with an Actual Start later today (§5.6)', () => {
  it('is forecast at that moment, not an hour after it', () => {
    const test = makeTask(1, { plannedDuration: 6, ...plan([MON, at(8)]), actualStart: MON, actualStartTime: at(8), progress: 90 });
    const passed = makeTask(2, { plannedDuration: 0, predecessorsText: '1' });
    const status = { statusDate: MON, statusTime: at(14) };
    for (const fields of [{}, { actualStart: MON, actualStartTime: at(15) }]) {
      const r = run([test, { ...passed, ...fields }], status);
      expect(forecast(r, 2)).toEqual([MON, at(15), MON, at(15)]);
      expect(r.summary.finishVariance).toBe(0);
    }
  });
});
