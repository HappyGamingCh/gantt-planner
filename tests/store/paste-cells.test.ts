import { beforeEach, describe, expect, it } from 'vitest';
import { computePlan } from '../../src/engine/compute';
import type { Plan, Task, TimeSettings } from '../../src/engine/types';
import { sampleData } from '../../src/sample/sampleData';
import { plannedPlaces } from '../../src/store/places';
import { NO_FILTERS, useStore } from '../../src/store/store';
import { undo } from '../../src/store/undo';
import { convertPlan } from '../../src/store/units';
import { makeProject, makeTask } from '../engine/helpers';
import { load, result, small, state, task } from './editHelpers';
import { copy, lines, paste, select, toast } from './pasteHelpers';

// Values pasted into the cells of one column (SPEC §7.15).

const starts = () => state().result!.tasks.map((r) => r.plannedStart.slice(5));
const undoSteps = () => state().undo.length;

/** Five one-day tasks without links, from Mon 2 Nov. */
const five = (mode: 'Plan' | 'Track' = 'Plan', fields: Partial<Task> = {}): Plan => ({
  project: makeProject({ mode }),
  tasks: [1, 2, 3, 4, 5].map((id) => makeTask(id, { plannedStart: '2026-11-02', plannedDuration: 1, ...fields })),
  resources: [],
  holidays: [],
});

beforeEach(() => load(five()));

describe('a date copied to another row (owner request)', () => {
  it('goes into the active cell, as one undo step that the toast offers to undo', () => {
    load({ ...five(), tasks: [makeTask(1, { plannedStart: '2026-11-09', plannedDuration: 1 }), ...five().tasks.slice(1)] });
    const text = copy(['start', 1]);
    expect(text).toBe('2026-11-09');
    expect(toast()).toBe('Copied: 09 Nov 26');
    paste(text, ['start', 4]);
    expect(starts()).toEqual(['11-09', '11-02', '11-02', '11-09', '11-02']);
    expect(toast()).toBe('Start of #4 set: 09 Nov 26');
    expect(undoSteps()).toBe(1);
    state().toast!.action!.run();
    expect(starts()).toEqual(['11-09', '11-02', '11-02', '11-02', '11-02']);
  });

  it('fills every selected row with one value', () => {
    select(2, 5, 3);
    paste('09-11-26', ['start', 3]);
    expect(starts()).toEqual(['11-02', '11-09', '11-09', '11-02', '11-09']);
    expect(toast()).toBe('Start of 3 tasks set: 09 Nov 26');
    expect(undoSteps()).toBe(1);
    undo();
    expect(starts()).toEqual(['11-02', '11-02', '11-02', '11-02', '11-02']);
  });

  it('keeps an afternoon start and a midday finish', () => {
    load({ ...five(), tasks: [makeTask(1, { plannedStart: '2026-11-04', plannedStartPM: true, plannedDuration: 1 }), makeTask(2, { plannedStart: '2026-11-03', plannedDuration: 1 }), makeTask(3, { plannedStart: '2026-11-04', plannedDuration: 1 })] });
    expect(copy(['start', 1])).toBe('2026-11-04 12:00');
    paste('2026-11-04 12:00', ['start', 2]);
    expect(result(2)).toMatchObject({ plannedStart: '2026-11-04', plannedStartPM: true });
    expect(copy(['finish', 1])).toBe('2026-11-05 12:00');
    paste('2026-11-05 12:00', ['finish', 3]);
    expect(result(3)).toMatchObject({ plannedDuration: 1.5, plannedFinish: '2026-11-05', plannedFinishMidday: true });
    paste('2026-11-05', ['finish', 3]);
    expect(task(3).plannedDuration).toBe(2);
  });
});

describe('a column of values', () => {
  it('goes down from the active row, each value into its own row', () => {
    paste(lines('09-11-26', '', '11-11-26', '-'), ['start', 2]);
    expect(starts()).toEqual(['11-02', '11-09', '11-02', '11-11', '11-02']); // a blank leaves its cell
    expect(toast()).toBe('Start of 2 tasks set: 09 Nov 26 to 11 Nov 26');
    expect(undoSteps()).toBe(1);
  });

  it('goes into the selected rows from top to bottom, and says what is left over', () => {
    select(5, 1, 3);
    paste(lines('09-11-26', '10-11-26', '11-11-26', '12-11-26'), ['start', 3]);
    expect(starts()).toEqual(['11-09', '11-02', '11-10', '11-02', '11-11']);
    expect(toast()).toBe('Start of 3 tasks set: 09 Nov 26 to 11 Nov 26. 1 value left over: only 3 rows are selected');
    select(4);
    paste(lines('09-11-26', '10-11-26', '11-11-26', '12-11-26'), ['start', 4]);
    expect(toast()).toBe('Start of 2 tasks set: 09 Nov 26 to 10 Nov 26. 2 values left over below the last row');
  });

  it('counts only the rows shown', () => {
    load({ ...five(), tasks: five().tasks.map((t) => ({ ...t, name: t.id % 2 === 1 ? 'Leak test' : 'Dry out' })) });
    useStore.setState({ filters: { ...NO_FILTERS, text: 'leak' } });
    paste(lines('09-11-26', '10-11-26', '11-11-26'), ['start', 1]);
    expect(starts()).toEqual(['11-09', '11-02', '11-10', '11-02', '11-11']);
  });

  it('drops a heading on top that names the column', () => {
    paste(lines('Start Date', '09-11-26', '10-11-26'), ['start', 1]);
    expect(starts().slice(0, 3)).toEqual(['11-09', '11-10', '11-02']);
    paste(lines('ระยะเวลา (วัน)', '3', '2.5'), ['duration', 1]);
    expect([task(1).plannedDuration, task(2).plannedDuration, task(3).plannedDuration]).toEqual([3, 2.5, 1]);
    paste(lines('Contractor', 'ACME', 'ThermCo'), ['assigned', 1]);
    expect([task(1).assigned, task(2).assigned, task(3).assigned]).toEqual([['ACME'], ['ThermCo'], []]);
  });

  it('one value under its heading goes into the active cell alone, or into every selected row', () => {
    paste(lines('Start', '20-Nov-26'), ['start', 2]);
    expect(starts()).toEqual(['11-02', '11-20', '11-02', '11-02', '11-02']);
    expect(toast()).toBe('Start of #2 set: 20 Nov 26');
    select(3, 5);
    paste(lines('Days', '4'), ['duration', 5]);
    expect([1, 2, 3, 4, 5].map((id) => task(id).plannedDuration)).toEqual([1, 1, 4, 1, 4]);
    paste(lines('Start', ''), ['start', 1]);
    expect(toast()).toBe('Nothing to paste: copy the cells again');
  });

  it('a heading is no value when the locks are looked at', () => {
    load(small()); // 2 and 3 are linked
    select(2, 3, 4);
    paste(lines('Start', '24-11-26'), ['start', 4]);
    expect(result(4).plannedStart).toBe('2026-11-24');
    expect(toast()).toBe('Start of #4 set: 24 Nov 26. #2, #3 skipped: Set by predecessors — add lag to delay');
    select(3);
    paste(lines('Start', '25-11-26'), ['start', 3]);
    expect(result(4).plannedStart).toBe('2026-11-24'); // not the row below the locked one
    expect(toast()).toBe('Set by predecessors — add lag to delay.');
  });

  it('keeps a heading word that is an assignee of the plan', () => {
    load({ ...five(), resources: [{ name: 'Contractor' }] });
    paste(lines('contractor', 'ACME'), ['assigned', 1]);
    expect([task(1).assigned, task(2).assigned]).toEqual([['Contractor'], ['ACME']]);
  });

  it('skips a value it can’t read, which still uses up its row', () => {
    paste(lines('09-11-26', 'TBA', '11-11-26', '#N/A'), ['start', 1]);
    expect(starts()).toEqual(['11-09', '11-02', '11-11', '11-02', '11-02']);
    expect(toast()).toBe('Start of 2 tasks set: 09 Nov 26 to 11 Nov 26. #2, #4 skipped: not a date');
  });

  it('pastes nothing when the first value can’t be read: the rows could be one off', () => {
    paste(lines('TBA', '09-11-26'), ['start', 1]);
    expect(toast()).toBe('“TBA” is not a date. Copy from the first date down');
    paste('TBA', ['start', 1]);
    expect(toast()).toBe('“TBA” is not a date');
    paste(lines('Leak test', 'Dry out'), ['start', 1]);
    expect(toast()).toBe("These aren't dates. To add them as tasks, click a Task cell and paste again");
    paste(lines('########', '########'), ['start', 1]);
    expect(toast()).toBe("These aren't dates: in Excel its column is too narrow, or the date is negative");
    paste('two weeks', ['duration', 1]);
    expect(toast()).toBe('“two weeks” is not a duration');
    expect(undoSteps()).toBe(0);
  });
});

describe('each value counts as typed in its cell', () => {
  it('a linked Start stays locked; a cell of a locked column says why', () => {
    load(small());
    paste(lines('09-11-26', '10-11-26', '11-11-26', '12-11-26'), ['start', 1]);
    expect(starts()).toEqual(['11-09', '11-14', '11-16', '11-12']);
    expect(toast()).toBe('Start of 2 tasks set: 09 Nov 26 to 12 Nov 26. #2, #3 skipped: Set by predecessors — add lag to delay');
    load(small());
    paste('09-11-26', ['start', 2]);
    expect(toast()).toBe('Set by predecessors — add lag to delay.');
    paste('50%', ['progress', 1]);
    expect(toast()).toBe('Switch to Track mode to update progress.');
    paste('Late', ['status', 1]);
    expect(toast()).toBe("Calculated — this cell can't be changed");
    paste('Cancelled', ['scope', 1]);
    expect(toast()).toBe('Set Scope in the task details');
    expect(undoSteps()).toBe(0);
  });

  it('Track mode: the baseline is locked, a task added this session isn’t', () => {
    load({ ...five('Track'), tasks: five('Track').tasks.map((t) => (t.id === 3 ? { ...t, isNewThisSession: true } : t)) });
    paste(lines('09-11-26', '10-11-26', '11-11-26'), ['start', 1]);
    expect(starts()).toEqual(['11-02', '11-02', '11-11', '11-02', '11-02']);
    expect(toast()).toBe('Planned Start of #3 set: 11 Nov 26. #1, #2 skipped: Switch to Plan mode to change the baseline');
  });

  it('Planned Finish goes predecessors first: a duration counts from the start the links give', () => {
    load({ ...small(), tasks: [makeTask(3, { plannedDuration: 1, predecessorsText: '2' }), makeTask(2, { plannedDuration: 2, predecessorsText: '1' }), makeTask(1, { plannedDuration: 5 })] });
    paste(lines('10-11-26', '06-11-26', '03-11-26'), ['finish', 3]);
    expect([task(1).plannedDuration, task(2).plannedDuration, task(3).plannedDuration]).toEqual([2, 3, 4]);
    expect(state().result!.tasks.map((r) => r.plannedFinish.slice(5))).toEqual(['11-10', '11-06', '11-03']);
    expect(undoSteps()).toBe(1);
  });

  it('the places a paste of finishes counts from are those of the whole plan', () => {
    const inHours = convertPlan(sampleData, { unit: 'Hours', hoursPerDay: 8, workStart: 480, breakStart: 720, breakEnd: 780 }).plan;
    for (const plan of [sampleData, inHours].flatMap((p) => (['Plan', 'Track'] as const).map((mode) => ({ ...p, project: { ...p.project, mode } })))) {
      const places = plannedPlaces(plan);
      const leaves = computePlan(plan).tasks.filter((r) => !r.summary);
      expect(places.size).toBe(leaves.length);
      for (const r of leaves) expect(r).toEqual({ ...r, plannedStartPM: undefined, plannedFinishMidday: undefined, ...places.get(r.id)!.values });
    }
  });

  it('a finish before the start is skipped, with the reason', () => {
    load({ ...five(), tasks: [makeTask(1, { plannedStart: '2026-11-09', plannedDuration: 1 }), makeTask(2, { plannedStart: '2026-11-02', plannedDuration: 1 })] });
    paste(lines('04-11-26', '04-11-26'), ['finish', 1]);
    expect([task(1).plannedDuration, task(2).plannedDuration]).toEqual([1, 3]);
    expect(toast()).toBe("Finish of #2 set: 04 Nov 26. #1 skipped: Finish can't be before the start (9 Nov) — set Duration to 0 for a milestone");
  });

  it('Predecessors: notation, unknown tasks and circles are refused as in the editor', () => {
    paste(lines('4FS+1', '1', '2; 1SS', '9', 'x'), ['predecessors', 1]);
    expect([1, 2, 3, 4, 5].map((id) => task(id).predecessorsText)).toEqual(['4FS+1', '1', '2; 1SS', '', '']);
    expect(toast()).toBe('Predecessors of 3 tasks set. #4 skipped: Task 9 does not exist. #5 skipped: not a link');
    paste('3', ['predecessors', 1]);
    expect(toast()).toBe('Task 3 already depends on this task');
  });

  it('Assigned replaces the names, in the spelling the plan has', () => {
    load({ ...five(), resources: [{ name: 'ACME' }], tasks: five().tasks.map((t) => (t.id === 1 ? { ...t, assigned: ['ThermCo'] } : t)) });
    paste(lines('acme, NDT', 'thermco'), ['assigned', 1]);
    expect([task(1).assigned, task(2).assigned]).toEqual([['ACME', 'NDT'], ['ThermCo']]);
    expect(toast()).toBe('Assigned of 2 tasks set');
  });

  it('Assigned leaves out the units of MS Project, unless the plan has someone called so', () => {
    paste(lines('Resource Names', 'Crew A[2]', 'Crew A[50%],Crew B[200%]', 'Crew C [night]'), ['assigned', 1]);
    expect([1, 2, 3].map((id) => task(id).assigned)).toEqual([['Crew A'], ['Crew A', 'Crew B'], ['Crew C [night]']]);
    load({ ...five(), resources: [{ name: 'Crew B [2nd shift]' }] });
    paste('crew b [2nd shift]; Crew A[2]', ['assigned', 1]);
    expect(task(1).assigned).toEqual(['Crew B [2nd shift]', 'Crew A']);
  });

  it('Duration says which tasks were rounded', () => {
    paste(lines('Days', '0.2', '2', '1.3', '0.5'), ['duration', 1]);
    expect([1, 2, 3, 4].map((id) => task(id).plannedDuration)).toEqual([0, 2, 1.5, 0.5]);
    expect(toast()).toBe('Duration of 4 tasks set. Rounded to half days (#1, #3)');
    paste(lines('0.3', '1.2', '2.2', '3.2', '4.2'), ['duration', 1]);
    expect(toast()).toBe('Duration of 5 tasks set. Rounded to half days (#1, #2, #3 and 2 more)');
  });

  it('the cell’s own value again changes nothing and is no undo step', () => {
    paste('2026-11-02', ['start', 1]);
    expect(toast()).toBe('Nothing changed: the cell already has this value');
    expect(state().toast!.action).toBeUndefined();
    expect(undoSteps()).toBe(0);
  });

  it('a column pasted back on itself changes nothing, a milestone in it neither', () => {
    load({ ...small(), tasks: [makeTask(1, { plannedDuration: 5 }), makeTask(2, { plannedDuration: 0, predecessorsText: '1' }), makeTask(3, { plannedDuration: 2, predecessorsText: '2' })] });
    select(1, 2, 3);
    for (const col of ['finish', 'duration', 'predecessors'] as const) {
      paste(copy([col, 3]), [col, 3]);
      expect(toast(), col).toBe('Nothing changed: the cells already have these values');
    }
    expect([1, 2, 3].map((id) => task(id).plannedDuration)).toEqual([5, 0, 2]);
    expect(undoSteps()).toBe(0);
    paste(lines('07-11-26', '07-11-26', '09-11-26'), ['finish', 3]); // the first one moves the others to where they are pasted
    expect([1, 2, 3].map((id) => task(id).plannedDuration)).toEqual([6, 0, 2]);
  });

  it('a value the app made up for a blank or unreadable cell counts once it is pasted', () => {
    load({ ...five(), tasks: [makeTask(1, { plannedStart: '2026-11-02', plannedDuration: 1, unparsed: ['plannedDuration'] }), makeTask(2, { plannedStart: '2026-11-02' }), makeTask(3, { plannedStart: '2026-11-02' })] });
    paste('1', ['duration', 1]);
    expect(task(1).unparsed).toBeUndefined();
    paste('1', ['duration', 2]);
    paste('02-11-26', ['finish', 3]);
    expect(state().result!.issues.map((i) => i.code)).not.toContain('W_NO_DURATION');
    expect(undoSteps()).toBe(3);
  });

  it('says why a text is no name, and what is left over when nothing goes in', () => {
    load({ ...five(), tasks: five().tasks.map((t) => ({ ...t, assigned: ['ACME'] })) });
    paste(',', ['assigned', 1]);
    expect(toast()).toBe('“,” is not a name');
    paste(lines('NDT', '#N/A', ';'), ['assigned', 1]);
    expect([1, 2, 3].map((id) => task(id).assigned)).toEqual([['NDT'], ['ACME'], ['ACME']]);
    expect(toast()).toBe('Assigned of #1 set: NDT. #2 skipped: “#N/A” is an Excel error, not a value. #3 skipped: “;” is not a name');
    paste('#REF!', ['remarks', 1]);
    expect(toast()).toBe('“#REF!” is an Excel error, not a value');
    select(4, 5);
    paste(lines('', '-', '09-11-26'), ['start', 5]);
    expect(toast()).toBe('Nothing pasted. 1 value left over: only 2 rows are selected');
    select(5);
    paste(lines('', '09-11-26'), ['start', 5]);
    expect(toast()).toBe('Nothing pasted. 1 value left over below the last row');
  });

  it('remarks keep their line breaks', () => {
    load({ ...five(), tasks: [makeTask(1, { plannedDuration: 1, remarks: 'Permit needed\nCall the vendor' }), makeTask(2, { plannedDuration: 1 })] });
    const text = copy(['remarks', 1]);
    expect(text).toBe('"Permit needed\nCall the vendor"');
    paste(text, ['remarks', 2]);
    expect(task(2).remarks).toBe('Permit needed\nCall the vendor');
    expect(toast()).toBe('Remarks of #2 set: Permit needed Call the vendor');
  });
});

describe('Track mode values', () => {
  beforeEach(() => load(five('Track')));

  it('progress sets the actual dates, as when typed', () => {
    paste(lines('50%', '100', '0'), ['progress', 1]);
    expect([task(1).progress, task(2).progress, task(3).progress]).toEqual([50, 100, 0]);
    expect(task(2)).toMatchObject({ actualStart: '2026-11-13', actualFinish: '2026-11-13' });
    expect(toast()).toBe('Progress of 3 tasks set. Actual start set to 13 Nov — change if needed (#1). Actual start and finish set to 13 Nov — change if needed (#2)');
  });

  it('reads fractions from cells without a percent format', () => {
    paste(lines('0.25', '1', '0', '#N/A', '0.07'), ['progress', 1]);
    expect([1, 2, 3, 4, 5].map((id) => task(id).progress)).toEqual([25, 100, 0, 0, 7]);
    paste(lines('1', '0'), ['progress', 1]);
    expect([task(1).progress, task(2).progress]).toEqual([1, 0]); // whole numbers are percent
    paste(lines('0.5%', '40%'), ['progress', 1]);
    expect([task(1).progress, task(2).progress]).toEqual([1, 40]);
  });

  it('says first which finish dates it cleared', () => {
    load({ ...five('Track'), tasks: [makeTask(1, { plannedStart: '2026-11-02', plannedDuration: 1, progress: 100, actualStart: '2026-11-02', actualFinish: '2026-11-10' }), makeTask(2, { plannedStart: '2026-11-02', plannedDuration: 1 })] });
    paste(lines('60', '30'), ['progress', 1]);
    expect(toast()).toBe('Progress of 2 tasks set. Actual finish cleared — the task is not complete (#1 was 10 Nov 26). Actual start set to 13 Nov — change if needed (#2)');
  });

  it('the progress and actual dates a task already shows fill nothing in', () => {
    load({ ...five('Track'), tasks: five('Track').tasks.map((t) => ({ ...t, progress: t.id === 1 ? 50 : t.id === 2 ? 100 : 0, actualFinish: t.id === 3 ? '2026-11-04' : undefined })) });
    paste(lines('50%', '100%'), ['progress', 1]);
    expect(toast()).toBe('Nothing changed: the cells already have these values');
    paste('04-11-26', ['actualFinish', 3]);
    expect(toast()).toBe('Nothing changed: the cell already has this value');
    expect([1, 2, 3].map((id) => task(id).actualStart)).toEqual([undefined, undefined, undefined]);
    expect(undoSteps()).toBe(0);
  });

  it('a milestone is reached or not: the toast has what the cell shows', () => {
    load({ ...five('Track'), tasks: [makeTask(1, { plannedStart: '2026-11-02', plannedDuration: 0, plannedFinish: '2026-11-02' }), makeTask(2, { plannedStart: '2026-11-03', plannedDuration: 0, plannedFinish: '2026-11-03', actualStart: '2026-11-03' })] });
    paste('40%', ['progress', 1]);
    expect(toast()).toBe('Progress of #1 set: 100%. Actual start and finish set to 13 Nov — change if needed (#1)');
    paste('0', ['progress', 2]);
    expect(toast()).toBe('Progress of #2 set: 0%. Milestone not reached — actual dates cleared (#2 was 03 Nov 26)');
  });

  it('says three of the changes that came along, and how many more', () => {
    paste(lines('04-11-26', '05-11-26', '06-11-26', '07-11-26', '08-11-26'), ['actualFinish', 1]);
    const set = (day: number) => `Actual start set to ${day} Nov — change if needed (#${day - 3})`;
    expect(toast()).toBe(`Actual Finish of 5 tasks set: 04 Nov 26 to 08 Nov 26. ${set(4)}. ${set(5)}. ${set(6)}. 2 more like these`);
    load(five());
    paste(lines('9', '8', '7', '6', '06-11-26'), ['predecessors', 1]);
    expect(toast()).toBe('Nothing pasted. #1 skipped: Task 9 does not exist. #2 skipped: Task 8 does not exist. #3 skipped: Task 7 does not exist. 2 more skipped');
  });

  it('actual dates go in as dates', () => {
    paste(lines('09-11-26', '10-11-26'), ['actualStart', 1]);
    expect([task(1).actualStart, task(2).actualStart]).toEqual(['2026-11-09', '2026-11-10']);
    expect(toast()).toBe('Actual Start of 2 tasks set: 09 Nov 26 to 10 Nov 26');
  });
});

describe('an hours plan', () => {
  const H8: TimeSettings = { unit: 'Hours', hoursPerDay: 8, workStart: 480, breakStart: 720, breakEnd: 780 };
  beforeEach(() => load({ ...five(), project: makeProject({ time: H8 }) }));

  it('copies and pastes dates with their time', () => {
    paste('2026-11-03 13:00', ['start', 1]);
    expect(result(1)).toMatchObject({ plannedStart: '2026-11-03', plannedStartTime: 780 });
    expect(copy(['start', 1])).toBe('2026-11-03 13:00');
    expect(toast()).toBe('Copied: 03 Nov 26 13:00');
    paste('2026-11-03 17:00', ['finish', 1]);
    expect(task(1).plannedDuration).toBe(4);
    paste('2026-11-04', ['finish', 1]); // the end of that day
    expect(task(1).plannedDuration).toBe(12);
  });

  it('the toast has the times', () => {
    load({ ...small(), project: makeProject({ time: H8 }) });
    paste('09-11-26 13:00', ['start', 1]);
    expect(toast()).toBe('Start of #1 set: 09 Nov 26 13:00');
    select(1, 4);
    paste(lines('10-11-26 14:00', '10-11-26 09:00'), ['start', 4]);
    expect(toast()).toBe('Start of 2 tasks set: 10 Nov 26 09:00 to 10 Nov 26 14:00');
  });

  it('a date pasted back keeps its hour, without one it is the start or the end of the day', () => {
    paste('2026-11-02 08:00', ['start', 1]);
    paste('02-11-26', ['start', 1]);
    paste('02-11-26 09:00', ['finish', 1]);
    paste('2026-11-02 09:00', ['finish', 1]);
    expect(undoSteps()).toBe(0);
    paste('02-11-26', ['finish', 1]); // 17:00
    expect(task(1).plannedDuration).toBe(8);
  });

  it('a milestone at midnight in a day of 24 hours stays one', () => {
    load({ ...five(), project: makeProject({ time: { unit: 'Hours', hoursPerDay: 24, workStart: 0 } }), tasks: [makeTask(1, { plannedStart: '2026-11-03', plannedDuration: 0 }), makeTask(2, { plannedStart: '2026-11-02', plannedDuration: 24 }), makeTask(3, { plannedDuration: 0, predecessorsText: '2' })] });
    select(1, 2, 3);
    expect(copy(['finish', 3])).toBe('2026-11-03 00:00\r\n2026-11-02 23:59\r\n2026-11-02 23:59\r\n');
    paste(copy(['finish', 3]), ['finish', 3]);
    expect([1, 2, 3].map((id) => task(id).plannedDuration)).toEqual([0, 24, 0]);
    expect(undoSteps()).toBe(0);
  });

  it('reads a duration in hours, or in days with a unit', () => {
    paste(lines('4', '2 days', '1.5 h'), ['duration', 1]);
    expect([1, 2, 3].map((id) => task(id).plannedDuration)).toEqual([4, 16, 2]);
    expect(toast()).toBe('Duration of 3 tasks set. Rounded to whole hours (#3)');
    paste('6', ['duration', 4]);
    expect(toast()).toBe('Duration of #4 set: 6h');
  });

  it('Track mode: a completion taken back takes its hour along, so a later one has none of it', () => {
    const done = { progress: 100, actualStart: '2026-11-09', actualStartTime: 540, actualFinish: '2026-11-10', actualFinishTime: 900 };
    load({ ...five('Track', done), project: makeProject({ mode: 'Track', time: H8 }), tasks: [...five('Track', done).tasks.slice(0, 2), makeTask(3, { plannedStart: '2026-11-02', plannedDuration: 0, ...done }), makeTask(4, { plannedStart: '2026-11-02', plannedDuration: 0, ...done })] });
    const times = () => [1, 2, 3, 4].map((id) => [task(id).actualFinish, task(id).actualFinishTime]);
    paste(lines('50%', '99%', '0%', '0%'), ['progress', 1]);
    expect(times()).toEqual([1, 2, 3, 4].map(() => [undefined, undefined]));
    expect([task(3).actualStartTime, task(4).actualStartTime]).toEqual([undefined, undefined]);
    paste('100%', ['progress', 1]);
    expect(copy(['actualFinish', 1])).toBe('2026-11-13');
  });
});
