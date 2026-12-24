// The first edit after opening a file with blank planned cells starts from the dates shown in them, as any later edit
// does (SPEC §5.4, §8).
import { describe, expect, it } from 'vitest';
import type { Plan, Task, TimeSettings } from '../../src/engine/types';
import { deleteTasks, editTask, linkSelected, rootsOnProjectStart, setMode, setStatusDate } from '../../src/store/edit';
import { useStore } from '../../src/store/store';
import { undo } from '../../src/store/undo';
import { makeProject, makeTask } from '../engine/helpers';
import { load, result, small, state, task } from './editHelpers';

const H8: TimeSettings = { unit: 'Hours', hoursPerDay: 8, workStart: 480, breakStart: 720, breakEnd: 780 }; // 08:00–17:00
const planOf = (mode: 'Plan' | 'Track', tasks: Task[]): Plan => ({ project: makeProject({ mode }), tasks, resources: [], holidays: [] });
const dates = (id: number) => `${result(id).plannedStart} – ${result(id).plannedFinish}, ${result(id).plannedDuration} d`;

describe('Plan mode', () => {
  /** 1 Shutdown (9 d) → 2 Pump P-1, of which the file has the finish only. */
  const finishOnly = () => planOf('Plan', [makeTask(1, { plannedDuration: 9 }), makeTask(2, { predecessorsText: '1', plannedFinish: '2026-11-13' })]);

  it('deleting a predecessor first leaves the dates shown', () => {
    load(finishOnly());
    expect(dates(2)).toBe('2026-11-11 – 2026-11-13, 3 d');
    deleteTasks([1], true);
    expect(dates(2)).toBe('2026-11-11 – 2026-11-13, 3 d');
  });

  it('linking first keeps the duration shown', () => {
    load(planOf('Plan', [makeTask(1, { plannedDuration: 3 }), makeTask(2, { plannedStart: '2026-11-02', plannedFinish: '2026-11-06' })]));
    useStore.setState({ selection: [1, 2] });
    linkSelected();
    expect(dates(2)).toBe('2026-11-05 – 2026-11-09, 5 d');
  });

  it('undo brings back the plan as the file has it, saved', () => {
    const plan = finishOnly();
    load(plan);
    editTask(1, 'name', 'Shutdown');
    expect(task(2)).toMatchObject({ plannedStart: '2026-11-11', plannedDuration: 3 });
    undo();
    expect(state().plan).toBe(plan);
    expect(state().dirty).toBe(false);
  });

  it('the tasks a new Project Start can take along are those shown on it', () => {
    load({ ...planOf('Plan', [makeTask(1, { plannedDuration: 1 }), makeTask(2, { plannedStart: '2026-11-03', plannedDuration: 1 }), makeTask(3, { plannedDuration: 1, predecessorsText: '1' })]), holidays: [{ date: '2026-11-02', description: '' }] });
    // Project Start is a holiday: both start on the working day after it.
    expect(rootsOnProjectStart(state().plan!, state().result!).map((t) => t.id)).toEqual([1, 2]);
  });
});

describe('Track mode: blank cells of the baseline are frozen from the first edit on', () => {
  it('a predecessor deleted or given a lag moves no baseline date', () => {
    load(small('Track'));
    const before = [2, 3, 4].map(dates);
    deleteTasks([1], true);
    expect([2, 3, 4].map(dates)).toEqual(before);
    setStatusDate('2026-11-20');
    expect([2, 3, 4].map(dates)).toEqual(before);
  });

  it('a milestone of an hours plan stored by its date alone keeps the time shown, whatever its links become (§5.4)', () => {
    const FRI = '2026-11-06';
    const tasks = [makeTask(1, { plannedStart: FRI, plannedDuration: 8, plannedFinish: FRI }), makeTask(2, { plannedStart: FRI, plannedDuration: 0, plannedFinish: FRI, predecessorsText: '1' })];
    load({ ...planOf('Track', tasks), project: makeProject({ mode: 'Track', time: H8, statusDate: '2026-11-03' }) });
    const shown = () => [result(2).plannedFinish, result(2).plannedFinishTime, result(2).forecastFinish, result(2).forecastFinishTime];
    expect(shown()).toEqual([FRI, 17 * 60, FRI, 17 * 60]); // "Handover" at the end of the day "Leak test" ends
    deleteTasks([1], true);
    expect(shown()).toEqual([FRI, 17 * 60, FRI, 17 * 60]);
    expect(task(2)).toMatchObject({ plannedStartTime: 17 * 60, plannedFinishTime: 17 * 60 });
  });

  it('a blank start beside a stored finish is counted back from it, before the first edit and after it (§5.4)', () => {
    load(planOf('Track', [makeTask(1, { plannedDuration: 5 }), makeTask(2, { plannedDuration: 2, predecessorsText: '1', plannedFinish: '2026-11-04' })]));
    const before = [dates(2), result(2).forecastStart, result(2).variance];
    expect(before[0]).toBe('2026-11-03 – 2026-11-04, 2 d');
    editTask(1, 'remarks', 'Checked');
    expect([dates(2), result(2).forecastStart, result(2).variance]).toEqual(before);
    expect(task(2)).toMatchObject({ plannedStart: '2026-11-03', plannedFinish: '2026-11-04' });
  });

  it('stored cells stay as they are, and so do their tasks', () => {
    load(small());
    setMode('Track'); // stores every planned value
    const tasks = state().plan!.tasks;
    setStatusDate('2026-11-20');
    expect(state().plan!.tasks).toBe(tasks);
  });
});
