// Scope (SPEC §5.13): additions count like any task; a cancelled task keeps its place among the links but counts nowhere.
import { describe, expect, it } from 'vitest';
import { issuesOf, makeTask, run, taskOf } from './helpers';

// Every day is a working day. Mon 2 Nov 2026 … Sun 8 Nov.
const MON = '2026-11-02';
const TUE = '2026-11-03';
const WED = '2026-11-04';
const THU = '2026-11-05';
const FRI = '2026-11-06';
const SAT = '2026-11-07';

describe('a cancelled task in the plan (§5.4, §5.13)', () => {
  const result = run(
    [
      makeTask(1, { plannedStart: MON, plannedDuration: 2 }), // Mon–Tue
      makeTask(2, { plannedDuration: 2, predecessorsText: '1', scope: 'Cancelled' }), // Wed–Thu
      makeTask(3, { plannedDuration: 1, predecessorsText: '2' }), // Fri
      makeTask(4, { plannedStart: MON, plannedDuration: 1, scope: 'Addition' }),
    ],
    { statusDate: '2026-10-30' },
  );

  it('keeps its place among the links: its successor follows it as before', () => {
    expect(taskOf(result, 2)).toMatchObject({ plannedStart: WED, plannedFinish: THU, status: 'Cancelled', scope: 'Cancelled' });
    expect(taskOf(result, 3)).toMatchObject({ plannedStart: FRI, plannedFinish: FRI, forecastStart: FRI });
  });

  it('has no variance, float or critical flag', () => {
    expect(taskOf(result, 2)).toMatchObject({ variance: 0, critical: false });
    expect(taskOf(result, 2).totalFloat).toBeUndefined();
  });

  it('counts nowhere; an addition counts like any task', () => {
    expect(result.summary.counts).toMatchObject({ total: 3, notStarted: 3 });
    expect(result.summary.scope).toEqual({ cancelled: 1, added: 1 });
    expect(taskOf(result, 4)).toMatchObject({ scope: 'Addition', status: 'Not Started' });
  });

  it('a task finishing last that is cancelled leaves the project finish', () => {
    const r = run([makeTask(1, { plannedStart: MON, plannedDuration: 2 }), makeTask(2, { plannedDuration: 3, predecessorsText: '1', scope: 'Cancelled' })], { statusDate: '2026-10-30' });
    expect(r.summary).toMatchObject({ plannedFinish: TUE, forecastFinish: TUE, durationDays: 2 });
    expect(taskOf(r, 1)).toMatchObject({ totalFloat: 0, critical: true }); // the cancelled task after it bounds nothing
  });

  it('passes on the late finish of its successors even past the project finish, which it is not part of', () => {
    const r = run(
      [
        makeTask(1, { plannedStart: MON, plannedDuration: 1 }),
        makeTask(2, { plannedDuration: 4, predecessorsText: '1', scope: 'Cancelled' }), // Tue–Fri
        makeTask(3, { plannedDuration: 1, predecessorsText: '2SS' }), // Tue: the project finish
      ],
      { statusDate: '2026-10-30' },
    );
    expect(r.summary.forecastFinish).toBe(TUE);
    // Task 1 a day later moves task 2, so task 3 (SS) and the project finish: no float.
    expect(taskOf(r, 1)).toMatchObject({ totalFloat: 0, critical: true });
  });
});

describe('a cancelled task in Track mode (§5.6, §5.10)', () => {
  // Status date Wed 4 Nov (R = Thu 5 Nov). Task 2 was due on Wed, never started, and is cancelled.
  const tasks = (scope?: 'Cancelled') => [
    makeTask(1, { plannedStart: MON, plannedDuration: 2, plannedFinish: TUE, actualStart: MON, actualFinish: TUE, progress: 100 }),
    makeTask(2, { plannedStart: WED, plannedDuration: 1, plannedFinish: WED, predecessorsText: '1', ...(scope ? { scope } : {}) }),
    makeTask(3, { plannedStart: THU, plannedDuration: 1, plannedFinish: THU, predecessorsText: '2' }),
  ];
  const track = (scope?: 'Cancelled') => run(tasks(scope), { mode: 'Track', statusDate: WED });

  it('is not pushed by the status date, so its successor isn’t either', () => {
    // Not cancelled: task 2 is pushed to R (Thu) and task 3 to Fri.
    expect(taskOf(track(), 3)).toMatchObject({ forecastStart: FRI, status: 'Late' });
    const r = track('Cancelled');
    expect(taskOf(r, 2)).toMatchObject({ forecastStart: WED, forecastFinish: WED, status: 'Cancelled' });
    expect(taskOf(r, 3)).toMatchObject({ forecastStart: THU, forecastFinish: THU, status: 'Not Started', variance: 0 });
  });

  it('still moves with a late predecessor, and its successor with it (as before)', () => {
    const late = [
      makeTask(1, { plannedStart: MON, plannedDuration: 2, plannedFinish: TUE, actualStart: MON, progress: 50 }), // 1 day left: Thu
      makeTask(2, { plannedStart: WED, plannedDuration: 1, plannedFinish: WED, predecessorsText: '1', scope: 'Cancelled' }),
      makeTask(3, { plannedStart: THU, plannedDuration: 1, plannedFinish: THU, predecessorsText: '2' }),
    ];
    const r = run(late, { mode: 'Track', statusDate: WED });
    expect(taskOf(r, 1).forecastFinish).toBe(THU);
    expect(taskOf(r, 2)).toMatchObject({ forecastStart: FRI, forecastFinish: FRI });
    expect(taskOf(r, 3)).toMatchObject({ forecastStart: SAT, variance: 2 });
    // The critical path passes through it: task 1 is critical because task 3 is.
    expect(taskOf(r, 1)).toMatchObject({ critical: true });
    expect(taskOf(r, 2).totalFloat).toBeUndefined();
  });

  it('ignores its own progress and actual dates, and raises no warning about them', () => {
    const r = run(
      [makeTask(1, { plannedStart: MON, plannedDuration: 4, plannedFinish: THU, actualStart: MON, progress: 40, scope: 'Cancelled' }), makeTask(2, { plannedDuration: 1, predecessorsText: '1' })],
      { mode: 'Track', statusDate: WED },
    );
    expect(taskOf(r, 1)).toMatchObject({ forecastStart: MON, forecastFinish: THU, progress: 40, actualStart: MON, status: 'Cancelled' });
    expect(taskOf(r, 2).forecastStart).toBe(FRI);
    // Without the cancel, 100% with no actual finish would warn.
    const done = run([makeTask(1, { plannedStart: MON, plannedDuration: 1, progress: 100, scope: 'Cancelled' })], { mode: 'Track', statusDate: WED });
    expect(issuesOf(done, 1)).toEqual([]);
    expect(done.summary.counts.total).toBe(0);
  });

  it('keeps its progress and actual dates as typed: no change, no filled start', () => {
    const r = run(
      [
        makeTask(1, { plannedStart: MON, plannedDuration: 2, progress: 40, actualStart: '2026-10-28', actualFinish: '2026-10-29', scope: 'Cancelled' }),
        makeTask(2, { plannedStart: MON, plannedDuration: 0, actualFinish: '2026-10-28', scope: 'Cancelled' }),
        makeTask(3, { plannedStart: MON, plannedDuration: 0, actualStart: '2026-10-28', scope: 'Cancelled' }),
      ],
      { statusDate: WED },
    );
    expect(r.tasks.map((t) => [t.progress, t.actualStart])).toEqual([[40, '2026-10-28'], [0, undefined], [0, '2026-10-28']]);
    expect(r.changes.filter((c) => c.field === 'Progress (%)' || c.field === 'Actual Start')).toEqual([]);
    expect(r.issues).toEqual([]);
  });

  it('is left out of the S-curve and progress by assignee', () => {
    const r = run(
      [
        makeTask(1, { plannedStart: MON, plannedDuration: 2, plannedFinish: TUE, actualStart: MON, actualFinish: TUE, progress: 100, assigned: ['ACME'] }),
        makeTask(2, { plannedStart: MON, plannedDuration: 2, plannedFinish: TUE, scope: 'Cancelled', assigned: ['ACME'] }),
      ],
      { mode: 'Track', statusDate: WED },
    );
    expect(r.summary).toMatchObject({ actualPct: 100, plannedPct: 100 });
    expect(r.byAssignee).toEqual([expect.objectContaining({ name: 'ACME', tasks: 1, completed: 1, actualPct: 100 })]);
    expect(r.sCurve.at(-1)).toMatchObject({ planned: 100 });
  });
});

describe('major tasks with cancelled tasks (§5.12)', () => {
  it('roll up from the tasks that count; all cancelled → Cancelled', () => {
    const r = run(
      [
        makeTask(1, { level: 1 }),
        makeTask(2, { level: 2, plannedStart: MON, plannedDuration: 2 }),
        makeTask(3, { level: 2, plannedStart: MON, plannedDuration: 5, scope: 'Cancelled' }),
        makeTask(4, { level: 1 }),
        makeTask(5, { level: 2, plannedStart: MON, plannedDuration: 1, scope: 'Cancelled' }),
        makeTask(6, { level: 1 }),
        makeTask(7, { level: 2, plannedStart: MON, plannedDuration: 1, scope: 'Addition' }),
      ],
      { statusDate: '2026-10-30' },
    );
    expect(taskOf(r, 1)).toMatchObject({ plannedStart: MON, plannedFinish: TUE, status: 'Not Started', summary: { tasks: 2 } });
    expect(taskOf(r, 1).scope).toBeUndefined();
    expect(taskOf(r, 4)).toMatchObject({ status: 'Cancelled', scope: 'Cancelled', plannedFinish: MON });
    expect(taskOf(r, 6)).toMatchObject({ scope: 'Addition', status: 'Not Started' });
  });
});
