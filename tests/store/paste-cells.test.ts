import { beforeEach, describe, expect, it } from 'vitest';
import type { Plan, Task, TimeSettings } from '../../src/engine/types';
import { NO_FILTERS, useStore } from '../../src/store/store';
import { undo } from '../../src/store/undo';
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

  it('the cell’s own value again changes nothing and is no undo step', () => {
    paste('2026-11-02', ['start', 1]);
    expect(toast()).toBe('Nothing changed: the cell already has this value');
    expect(state().toast!.action).toBeUndefined();
    expect(undoSteps()).toBe(0);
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

  it('reads a duration in hours, or in days with a unit', () => {
    paste(lines('4', '2 days', '1.5 h'), ['duration', 1]);
    expect([1, 2, 3].map((id) => task(id).plannedDuration)).toEqual([4, 16, 2]);
    expect(toast()).toBe('Duration of 3 tasks set');
    paste('6', ['duration', 4]);
    expect(toast()).toBe('Duration of #4 set: 6h');
  });
});
