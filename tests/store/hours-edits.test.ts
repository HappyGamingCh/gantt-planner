// Edits of an hours plan (SPEC §5.14, §8): the times an edit fills in, and midnight, which ends the day before.
import { describe, expect, it } from 'vitest';
import type { Plan, Task, TimeSettings } from '../../src/engine/types';
import { computePlan } from '../../src/engine/compute';
import { applyFix, editTask } from '../../src/store/edit';
import { makeProject, makeTask } from '../engine/helpers';
import { read, save, templateWith } from '../excel/helpers';
import { load, result, state, task } from './editHelpers';

const at = (h: number, m = 0) => h * 60 + m;
const H8: TimeSettings = { unit: 'Hours', hoursPerDay: 8, workStart: at(8), breakStart: at(12), breakEnd: at(13) };
/** 16:00 to midnight. */
const EVENING: TimeSettings = { unit: 'Hours', hoursPerDay: 8, workStart: at(16) };
const [MON, TUE, WED] = ['2026-11-02', '2026-11-03', '2026-11-04'];
const hours = (tasks: Task[], time = H8, statusTime?: number): Plan => ({
  project: makeProject({ mode: 'Track', statusDate: TUE, time, ...(statusTime === undefined ? {} : { statusTime }) }),
  tasks,
  resources: [],
  holidays: [],
});
const actuals = (id: number) => {
  const t = task(id);
  return [t.actualStart, t.actualStartTime, t.actualFinish, t.actualFinishTime];
};

describe('progress fills the actual dates', () => {
  it('a task planned for the status date starts at its planned hour, unless that is after the status time', () => {
    const tasks = [makeTask(1, { plannedStart: TUE, plannedStartTime: at(10), plannedDuration: 2 })];
    load(hours(tasks, H8, at(14)));
    editTask(1, 'progress', 100);
    expect(actuals(1)).toEqual([TUE, at(10), TUE, at(14)]);
    load(hours(tasks, H8, at(9)));
    editTask(1, 'progress', 50);
    expect(actuals(1)).toEqual([TUE, undefined, undefined, undefined]);
  });

  it('a milestone is reached at one moment: the status time, or the actual time it has', () => {
    const milestone = (fields: Partial<Task> = {}) => [makeTask(1, { plannedStart: MON, plannedDuration: 0, ...fields })];
    load(hours(milestone(), H8, at(14)));
    editTask(1, 'progress', 100);
    expect(actuals(1)).toEqual([TUE, at(14), TUE, at(14)]);
    load(hours(milestone({ actualStart: MON, actualStartTime: at(9, 30) }), H8, at(14)));
    editTask(1, 'progress', 100);
    expect(actuals(1)).toEqual([MON, at(9, 30), MON, at(9, 30)]);
  });

  it('the quick fix for a milestone with only an Actual Start gives its finish that time', () => {
    load(hours([makeTask(1, { plannedStart: MON, plannedDuration: 0, actualStart: MON, actualStartTime: at(9, 30) })]));
    const fix = state().result!.issues.find((i) => i.code === 'W_MS_NO_AF')!.fix!;
    const variance = result(1).variance;
    applyFix(fix);
    expect(actuals(1)).toEqual([MON, at(9, 30), MON, at(9, 30)]);
    expect(result(1).variance).toBe(variance);
  });

  it('a milestone’s typed Actual Finish fills its start to the minute', () => {
    load(hours([makeTask(1, { plannedStart: MON, plannedDuration: 0 })]));
    editTask(1, 'actualFinish', `${MON}T09:30`);
    expect(actuals(1)).toEqual([MON, at(9, 30), MON, at(9, 30)]);
  });
});

describe('a finish corrected to an earlier time of the same day (§8)', () => {
  it('a one-day task’s start that comes after it goes along; one before it stays', () => {
    const job = [makeTask(1, { plannedStart: TUE, plannedStartTime: at(8), plannedDuration: 7 })];
    load(hours(job, H8, at(15)));
    editTask(1, 'progress', 100);
    editTask(1, 'actualStart', `${TUE}T13:00`);
    editTask(1, 'actualFinish', `${TUE}T14:00`);
    expect(actuals(1)).toEqual([TUE, at(13), TUE, at(14)]);
    editTask(1, 'actualFinish', `${TUE}T11:00`);
    expect(actuals(1)).toEqual([TUE, undefined, TUE, at(11)]);
    expect(state().result!.issues).toEqual([]);
    expect(result(1)).toMatchObject({ forecastFinish: TUE, forecastFinishTime: at(11), actualDuration: 3 });
  });

  it('a milestone is at the new time', () => {
    load(hours([makeTask(1, { plannedStart: TUE, plannedStartTime: at(12), plannedDuration: 0 })], H8, at(15)));
    editTask(1, 'progress', 100); // reached at 15:00, the status time
    editTask(1, 'actualFinish', `${TUE}T12:00`);
    expect(actuals(1)).toEqual([TUE, at(12), TUE, at(12)]);
    expect(state().result!.issues).toEqual([]);
  });
});

describe('Planned Finish', () => {
  it('one that isn’t after the start is refused with the start’s date and time', () => {
    const plan = hours([makeTask(1, { plannedStart: TUE, plannedStartTime: at(13), plannedDuration: 2 })]);
    load({ ...plan, project: { ...plan.project, mode: 'Plan' } });
    editTask(1, 'plannedFinish', `${TUE}T13:00`);
    expect(state().toast?.message).toBe("Finish can't be before the start (3 Nov 13:00) — set Duration to 0 for a milestone");
    expect(state().undo).toEqual([]);
  });
});

describe('midnight ends the day before (§4.8)', () => {
  it('an Actual Finish typed 00:00 starts a task without a start the day before, with no warning', () => {
    load(hours([makeTask(1, { plannedStart: MON, plannedDuration: 8 })], EVENING));
    editTask(1, 'actualFinish', `${TUE}T00:00`);
    expect(actuals(1)).toEqual([MON, undefined, TUE, 0]);
    expect(state().toast?.message).toBe('Actual start set to 2 Nov — change if needed');
    expect(result(1)).toMatchObject({ actualDuration: 8, variance: 0 });
    expect(state().result!.issues).toEqual([]);
  });

  it('a status at 00:00: progress fills the dates of the day before, with no warning', () => {
    const NIGHT: TimeSettings = { unit: 'Hours', hoursPerDay: 24, workStart: 0 };
    for (const [time, start] of [[NIGHT, 0], [H8, at(8)]] as const) {
      const tasks = [
        makeTask(1, { plannedStart: MON, plannedStartTime: start, plannedDuration: time.hoursPerDay }),
        makeTask(2, { plannedStart: MON, plannedDuration: 0 }),
        makeTask(3, { plannedStart: '2026-11-01', plannedDuration: 3 * time.hoursPerDay }),
      ];
      load(hours(tasks, time, 0)); // Tuesday 00:00
      for (const id of [1, 2]) editTask(id, 'progress', 100);
      editTask(3, 'progress', 60);
      expect(actuals(1)).toEqual([MON, start, MON, at(24)]);
      expect(actuals(2)).toEqual([MON, at(24), MON, at(24)]);
      expect(task(3).actualStart).toBe(MON);
      expect(result(1)).toMatchObject({ variance: 0, actualDuration: time.hoursPerDay });
      expect(state().result!.issues).toEqual([]);
    }
  });

  it('23:59 typed for a finish or a milestone is the end of a day that runs to midnight; another day keeps the minute', () => {
    const tasks = [makeTask(1, { plannedStart: MON, plannedDuration: 8 }), makeTask(2, { plannedStart: MON, plannedDuration: 0 })];
    load(hours(tasks, EVENING));
    editTask(1, 'actualFinish', `${MON}T23:59`);
    editTask(2, 'actualStart', `${MON}T23:59`);
    expect([task(1).actualFinishTime, task(2).actualStartTime]).toEqual([at(24), at(24)]);
    load(hours(tasks));
    editTask(1, 'actualFinish', `${MON}T23:59`);
    expect(task(1).actualFinishTime).toBe(at(23, 59));
  });

  it('the numbers are the same after a Save and a reopen, also after a day off', async () => {
    const rows = [
      { ID: 1, Task: 'Night shift', 'Planned Start': new Date(Date.UTC(2026, 10, 2)), 'Planned Duration': 8 },
      { ID: 2, Task: 'Handover', Predecessors: '1', 'Planned Duration': 0 },
      { ID: 3, Task: 'Restart', Predecessors: '2', 'Planned Duration': 4 },
    ];
    const wb = templateWith(rows);
    const opened = read(wb);
    for (const time of [H8, EVENING]) {
      for (const finish of [MON, TUE, WED]) {
        load({ ...opened.plan, project: { ...opened.plan.project, mode: 'Track', statusDate: WED, time, workingDays: [1, 3, 4, 5] } }); // Tuesday off
        editTask(1, 'actualFinish', `${finish}T00:00`);
        editTask(2, 'actualFinish', `${finish}T00:00`);
        const plan = state().plan!;
        const again = computePlan(read(await save(wb, { ...opened, plan })).plan);
        const numbers = (r: typeof again) => r.tasks.map((t) => [t.status, t.progress, t.variance, t.actualDuration, t.plannedFinish, t.forecastFinish]);
        const shown = numbers(state().result!);
        // The one difference is how the moment reads: 00:00 of a day, or the end of the day before.
        expect(numbers(again).map((n) => n.slice(0, 5))).toEqual(shown.map((n) => n.slice(0, 5)));
        expect([again.summary.actualPct, again.tasks[2]!.forecastFinish]).toEqual([state().result!.summary.actualPct, result(3).forecastFinish]);
      }
    }
  });
});
