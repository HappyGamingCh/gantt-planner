// FF links (SPEC §5.2, §5.4, §5.6, §5.10): the task finishes no earlier than its predecessor finishes, plus the lag.
import { describe, expect, it } from 'vitest';
import { issuesOf, makeTask, run, taskOf } from './helpers';

// Every day is a working day unless a test passes holidays. Sat 31 Oct, Sun 1 Nov, Mon 2 Nov … Sun 8 Nov 2026.
const SAT0 = '2026-10-31';
const SUN0 = '2026-11-01';
const MON = '2026-11-02';
const TUE = '2026-11-03';
const WED = '2026-11-04';
const THU = '2026-11-05';
const FRI = '2026-11-06';
const SAT = '2026-11-07';
const SUN = '2026-11-08';
const BEFORE = { statusDate: '2026-10-30' }; // a status date before the plan: forecasts follow the plan

const dates = (r: ReturnType<typeof taskOf>) => [r.plannedStart, r.plannedFinish];

describe('planned schedule with FF (§5.4 example)', () => {
  const result = run(
    [
      makeTask(1, { plannedStart: MON, plannedDuration: 0.5 }), // A: Mon morning
      makeTask(5, { plannedStart: MON, plannedDuration: 3 }), // E: Mon–Wed
      makeTask(6, { plannedDuration: 2, predecessorsText: '5FF' }),
      makeTask(7, { plannedDuration: 2, predecessorsText: '5FF+1' }),
      makeTask(8, { plannedDuration: 0.5, predecessorsText: '5FF' }), // G
      makeTask(9, { plannedDuration: 2, predecessorsText: '1FF' }), // H
      makeTask(10, { plannedDuration: 0, predecessorsText: '5FF' }),
      makeTask(11, { plannedDuration: 0, predecessorsText: '5' }),
    ],
    BEFORE,
  );

  it('finishes with its predecessor, or a lag after it', () => {
    expect(dates(taskOf(result, 6))).toEqual([TUE, WED]);
    expect(dates(taskOf(result, 7))).toEqual([WED, THU]);
    expect(taskOf(result, 6).plannedStartPM).toBeUndefined();
  });

  it('counts half days: a 0.5-day task takes the last half, a task FF after a midday finish ends at midday', () => {
    expect(taskOf(result, 8)).toMatchObject({ plannedStart: WED, plannedStartPM: true, plannedFinish: WED });
    expect(taskOf(result, 8).plannedFinishMidday).toBeUndefined();
    expect(taskOf(result, 9)).toMatchObject({ plannedStart: SAT0, plannedStartPM: true, plannedFinish: MON, plannedFinishMidday: true });
  });

  it('a long task FF after a short one starts before it, even before the Project Start (as a lead can)', () => {
    expect(taskOf(result, 9).plannedStart < MON).toBe(true);
    expect(issuesOf(result, 9)).toEqual([]);
  });

  it('into a milestone FF works as FS', () => {
    expect(dates(taskOf(result, 10))).toEqual([WED, WED]);
    expect(taskOf(result, 10)).toMatchObject({ plannedStart: taskOf(result, 11).plannedStart, plannedFinish: taskOf(result, 11).plannedFinish });
    expect(taskOf(result, 10).plannedFinishMidday).toBe(taskOf(result, 11).plannedFinishMidday);
  });

  it('writes FF in canonical form, in Predecessors and in Successors', () => {
    expect(taskOf(result, 7).predecessorsText).toBe('5FF+1');
    expect(taskOf(result, 5).successorsText).toBe('6FF, 7FF+1, 8FF, 10FF, 11');
    expect(taskOf(result, 7).links).toEqual([{ predId: 5, type: 'FF', lag: 1 }]);
  });

  it('records the start as set by predecessors', () => {
    expect(result.changes).toContainEqual(expect.objectContaining({ taskId: 6, field: 'Planned Start', to: TUE, kind: 'filled', reason: 'Set by predecessors' }));
  });
});

describe('FF together with other links', () => {
  const result = run(
    [
      makeTask(1, { plannedStart: MON, plannedDuration: 3 }), // Mon–Wed
      makeTask(2, { plannedStart: MON, plannedDuration: 1 }), // Mon
      makeTask(3, { plannedDuration: 1, predecessorsText: '1FF, 2' }), // FS gives Tue, FF gives Wed
      makeTask(4, { plannedDuration: 3, predecessorsText: '1FF, 2' }), // FS gives Tue, FF gives Mon
      makeTask(5, { plannedDuration: 1, predecessorsText: '1FF-1' }),
      makeTask(6, { plannedDuration: 0.5, predecessorsText: '1FF-0.5' }),
      makeTask(7, { plannedDuration: 2, predecessorsText: '1SS+1, 2FF' }), // SS gives Tue
    ],
    BEFORE,
  );

  it('the later start wins', () => {
    expect(dates(taskOf(result, 3))).toEqual([WED, WED]);
    expect(dates(taskOf(result, 4))).toEqual([TUE, THU]);
    expect(dates(taskOf(result, 7))).toEqual([TUE, WED]);
  });

  it('takes leads, also in half days', () => {
    expect(dates(taskOf(result, 5))).toEqual([TUE, TUE]);
    expect(taskOf(result, 6)).toMatchObject({ plannedStart: WED, plannedFinish: WED, plannedFinishMidday: true });
    expect(taskOf(result, 6).plannedStartPM).toBeUndefined();
  });

  it('skips non-working days', () => {
    const r = run([makeTask(1, { plannedStart: MON, plannedDuration: 2 }), makeTask(2, { plannedDuration: 2, predecessorsText: '1FF+1' })], BEFORE, [WED]);
    expect(dates(taskOf(r, 2))).toEqual([TUE, THU]); // finishes Thu (Wed off), so it starts Tue
  });
});

describe('FF and milestones', () => {
  it('from a start milestone: FF counts from the start of its day', () => {
    const result = run(
      [
        makeTask(1, { plannedDuration: 0 }), // "Shutdown": a start milestone on the Project Start, Mon
        makeTask(2, { plannedDuration: 1, predecessorsText: '1FF' }),
        makeTask(3, { plannedDuration: 1, predecessorsText: '1FF+1' }),
        makeTask(4, { plannedDuration: 0, predecessorsText: '1FF' }),
      ],
      BEFORE,
    );
    expect(dates(taskOf(result, 1))).toEqual([MON, MON]);
    expect(dates(taskOf(result, 2))).toEqual([SUN0, SUN0]); // it finishes as the shutdown begins
    expect(dates(taskOf(result, 3))).toEqual([MON, MON]);
    expect(dates(taskOf(result, 4))).toEqual([MON, MON]); // a start milestone too, as with FS
  });

  it('from an end milestone: FF counts from the end of its half', () => {
    const result = run(
      [
        makeTask(1, { plannedStart: MON, plannedDuration: 2 }),
        makeTask(2, { plannedDuration: 0, predecessorsText: '1' }), // end of Tue
        makeTask(3, { plannedDuration: 1, predecessorsText: '2FF' }),
        makeTask(4, { plannedDuration: 1, predecessorsText: '2FF+0.5' }),
      ],
      BEFORE,
    );
    expect(dates(taskOf(result, 3))).toEqual([TUE, TUE]);
    expect(taskOf(result, 4)).toMatchObject({ plannedStart: TUE, plannedStartPM: true, plannedFinish: WED, plannedFinishMidday: true });
  });
});

describe('a blank duration with FF links', () => {
  const result = run(
    [
      makeTask(1, { plannedStart: MON, plannedDuration: 5 }), // Mon–Fri
      makeTask(2, { plannedStart: MON, plannedFinish: WED, predecessorsText: '1FF' }), // FF only: from its own dates
      makeTask(3, { plannedStart: MON, plannedDuration: 1 }),
      makeTask(4, { plannedFinish: WED, predecessorsText: '3, 1FF' }), // from the start its FS link gives (Tue)
    ],
    BEFORE,
  );

  it('comes from the start its FS and SS links give, or its own Planned Start with FF links only', () => {
    expect(taskOf(result, 2)).toMatchObject({ plannedDuration: 3, plannedStart: WED, plannedFinish: FRI });
    expect(taskOf(result, 4)).toMatchObject({ plannedDuration: 2, plannedStart: THU, plannedFinish: FRI });
  });

  it('records the duration, then the start the link drives', () => {
    const changes = result.changes.filter((c) => c.taskId === 2).map((c) => [c.field, c.kind]);
    expect(changes).toEqual([
      ['Planned Duration', 'filled'],
      ['Planned Start', 'corrected'],
      ['Planned Finish', 'corrected'],
    ]);
    expect(issuesOf(result, 2)).toEqual(['W_START_DRIVEN', 'W_FINISH_RECALC']);
  });
});

describe('a duration kept as text ("1 wk") with FF links', () => {
  it('stays the 1-day stand-in after a save: its finish is not read as a duration from the start its FS link gives', () => {
    // Save keeps the text and writes the dates made with the stand-in, so the plan opens with both (§4.8).
    const others = [makeTask(1, { plannedStart: MON, plannedDuration: 5 }), makeTask(3, { plannedStart: MON, plannedDuration: 1 })];
    const open = (fields: object) => run([...others, makeTask(2, { predecessorsText: '3, 1FF', unparsed: ['plannedDuration'], ...fields })], BEFORE);
    const first = open({});
    expect(taskOf(first, 2)).toMatchObject({ plannedDuration: 1, plannedStart: FRI, plannedFinish: FRI });
    const again = open({ plannedStart: FRI, plannedFinish: FRI });
    expect(taskOf(again, 2)).toMatchObject({ plannedDuration: 1, plannedStart: FRI, plannedFinish: FRI });
    expect(taskOf(open({ plannedFinish: FRI }), 2)).toMatchObject({ plannedDuration: 1, plannedStart: FRI }); // its start kept as text too
  });

  it('a blank one runs over the task’s own dates, not from the start its FS link gives', () => {
    const r = run(
      [makeTask(1, { plannedStart: MON, plannedDuration: 5 }), makeTask(3, { plannedStart: MON, plannedDuration: 1 }), makeTask(2, { predecessorsText: '3, 1FF', plannedStart: THU, plannedFinish: FRI })],
      BEFORE,
    );
    expect(taskOf(r, 2)).toMatchObject({ plannedDuration: 2, plannedStart: THU, plannedFinish: FRI });
  });
});

describe('FF in Track mode (§5.4 frozen, §5.6)', () => {
  it('keeps a stored baseline, and the forecast follows the predecessor', () => {
    const r = run(
      [
        makeTask(1, { plannedStart: MON, plannedDuration: 3, plannedFinish: WED }),
        makeTask(2, { plannedStart: MON, plannedDuration: 1, plannedFinish: MON, predecessorsText: '1FF' }),
      ],
      { mode: 'Track', ...BEFORE },
    );
    expect(dates(taskOf(r, 2))).toEqual([MON, MON]); // frozen
    expect(taskOf(r, 2)).toMatchObject({ forecastStart: WED, forecastFinish: WED, variance: 2, status: 'Late' });
  });

  it('keeps a stored finish whose start is blank: the link gives no start, which is counted back from the finish', () => {
    // Task 1 finishes on Wednesday. Task 2 has only its Planned Finish; the plan starts on Monday, as task 3 does.
    const others = [makeTask(1, { plannedStart: MON, plannedDuration: 3, plannedFinish: WED }), makeTask(3, { plannedStart: MON, plannedDuration: 1, plannedFinish: MON })];
    const second = (fields: object, predecessorsText = '1FF') => run([...others, makeTask(2, { predecessorsText, ...fields })], { mode: 'Track', ...BEFORE });
    const planned = (fields: object, predecessorsText?: string) => {
      const { plannedStart, plannedDuration, plannedFinish } = taskOf(second(fields, predecessorsText), 2);
      return [plannedStart, plannedDuration, plannedFinish];
    };
    const NEXT_MON = '2026-11-09';
    expect(planned({ plannedFinish: NEXT_MON })).toEqual([MON, 8, NEXT_MON]); // from the Project Start
    expect(planned({ plannedFinish: MON })).toEqual([MON, 1, MON]); // before the link's
    expect(planned({ plannedFinish: NEXT_MON, unparsed: ['plannedDuration'] })).toEqual([NEXT_MON, 1, NEXT_MON]); // "TBD": the 1 day
    expect(planned({ plannedFinish: NEXT_MON, plannedDuration: 2 })).toEqual([SUN, 2, NEXT_MON]);
    expect(planned({ plannedFinish: NEXT_MON }, '1FF, 3SS+1')).toEqual([TUE, 7, NEXT_MON]); // from the start the SS link gives
    const starts = (fields: object) => second(fields).changes.filter((c) => c.taskId === 2 && c.field === 'Planned Start').map((c) => [c.to, c.reason]);
    expect(starts({ plannedFinish: NEXT_MON })).toEqual([[MON, 'From Project Start']]);
    expect(starts({ plannedFinish: NEXT_MON, plannedDuration: 2 })).toEqual([[SUN, 'From Planned Finish']]);
    // Saved so and opened again it is the same baseline, and the forecast follows the predecessor.
    const again = second({ plannedStart: MON, plannedDuration: 1, plannedFinish: MON });
    expect([again.changes.filter((c) => c.taskId === 2), taskOf(again, 2).variance, taskOf(second({ plannedFinish: MON }), 2).variance]).toEqual([[], 2, 2]);
  });

  // Status date Tue 3 Nov, so R = Wed 4 Nov. Task 1 (Mon–Fri) is 20% done: 4 days left, Wed–Sat.
  const tracked = () =>
    run(
      [
        makeTask(1, { plannedStart: MON, plannedDuration: 5, plannedFinish: FRI, actualStart: MON, progress: 20 }),
        makeTask(2, { plannedStart: THU, plannedDuration: 2, plannedFinish: FRI, predecessorsText: '1FF', actualStart: MON, progress: 90 }),
        makeTask(3, { plannedStart: THU, plannedDuration: 2, plannedFinish: FRI, predecessorsText: '1FF' }),
      ],
      { mode: 'Track', statusDate: TUE },
    );

  it('a task not started finishes no earlier than its late predecessor', () => {
    expect(taskOf(tracked(), 1)).toMatchObject({ forecastFinish: SAT, variance: 1 });
    expect(taskOf(tracked(), 3)).toMatchObject({ forecastStart: FRI, forecastFinish: SAT, variance: 1, status: 'Late' });
  });

  it('holds the finish of a task in progress: its remaining day stretches to the predecessor', () => {
    // 90% of 2 days leaves 1 day (Wed), but FF keeps it going until task 1 finishes on Sat.
    expect(taskOf(tracked(), 2)).toMatchObject({ forecastStart: MON, forecastFinish: SAT, variance: 1 });
  });
});

describe('critical path with FF (§5.10)', () => {
  it('an FF successor that sets the project finish makes its predecessor critical', () => {
    const r = run(
      [
        makeTask(1, { plannedStart: MON, plannedDuration: 3 }), // Mon–Wed
        makeTask(2, { plannedDuration: 1, predecessorsText: '1FF+1' }), // Thu
        makeTask(3, { plannedStart: MON, plannedDuration: 1 }), // Mon
      ],
      BEFORE,
    );
    expect([1, 2, 3].map((id) => taskOf(r, id).totalFloat)).toEqual([0, 0, 3]);
    expect([1, 2, 3].map((id) => taskOf(r, id).critical)).toEqual([true, true, false]);
  });

  it('counts a start milestone from the start of its half', () => {
    const r = run(
      [
        makeTask(1, { plannedDuration: 0 }), // start milestone, Mon
        makeTask(2, { plannedDuration: 1, predecessorsText: '1FF+1' }), // Mon
        makeTask(3, { plannedStart: MON, plannedDuration: 3 }), // Mon–Wed: the project finish
      ],
      BEFORE,
    );
    expect(taskOf(r, 2).totalFloat).toBe(2);
    expect(taskOf(r, 1).totalFloat).toBe(2); // the milestone could move 2 days before task 2 ends after Wed
  });

  it('a predecessor with a shorter FF successor keeps its float from the successor', () => {
    const r = run(
      [
        makeTask(1, { plannedStart: MON, plannedDuration: 2 }), // Mon–Tue
        makeTask(2, { plannedDuration: 1, predecessorsText: '1FF' }), // Tue
        makeTask(3, { plannedStart: MON, plannedDuration: 4 }), // Mon–Thu: the project finish
      ],
      BEFORE,
    );
    expect([1, 2, 3].map((id) => taskOf(r, id).totalFloat)).toEqual([2, 2, 0]);
  });
});
