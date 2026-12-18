// Setting Scope (SPEC §5.13, §7.6, §7.9, §8): one undo step, in either mode; a major task's leaf tasks; locked progress.
import { describe, expect, it } from 'vitest';
import { makeProject, makeTask } from '../engine/helpers';
import { editTask, setScope } from '../../src/store/edit';
import { matches, rowsOf } from '../../src/store/selectors';
import { NO_FILTERS } from '../../src/store/store';
import { redo, undo } from '../../src/store/undo';
import { load, result, small, state, task } from './editHelpers';

describe('Scope — §8', () => {
  it('cancels a task in Track mode as one undo step, keeping every value; its successor stays', () => {
    load(small('Track'));
    const before = result(3).plannedStart;
    setScope(2, 'Cancelled');
    expect(task(2).scope).toBe('Cancelled');
    expect(result(2).status).toBe('Cancelled');
    expect(result(3).plannedStart).toBe(before);
    expect(state().undo).toHaveLength(1);
    expect(state().dirty).toBe(true);
    setScope(2, 'Cancelled'); // the same again: no step
    expect(state().undo).toHaveLength(1);
    undo();
    expect(task(2).scope).toBeUndefined();
    redo();
    setScope(2, undefined);
    expect('scope' in task(2)).toBe(false);
  });

  it('marks an addition in Plan mode', () => {
    load(small());
    setScope(4, 'Addition');
    expect(result(4)).toMatchObject({ scope: 'Addition', status: 'Late' }); // counted like any task: nothing started by 13 Nov
    expect(state().result!.summary.scope).toEqual({ cancelled: 0, added: 1 });
  });

  it('on a major task, sets every leaf task', () => {
    load({
      project: makeProject(),
      tasks: [makeTask(1, { level: 1 }), makeTask(2, { level: 2, plannedDuration: 1 }), makeTask(3, { level: 2 }), makeTask(4, { level: 3, plannedDuration: 1 }), makeTask(5, { level: 1, plannedDuration: 1 })],
      resources: [],
      holidays: [],
    });
    setScope(1, 'Cancelled');
    expect([1, 2, 3, 4, 5].map((id) => task(id).scope)).toEqual([undefined, 'Cancelled', undefined, 'Cancelled', undefined]);
    expect(result(1)).toMatchObject({ status: 'Cancelled', scope: 'Cancelled' });
    expect(state().undo).toHaveLength(1);
  });

  it("a cancelled task's progress and actual dates are locked", () => {
    load(small('Track'));
    setScope(1, 'Cancelled');
    editTask(1, 'progress', 50);
    expect(state().toast?.message).toBe('Cancelled — set Scope back to Original to update its progress.');
    expect(task(1).progress).toBe(0);
  });

  it('an unreadable Scope from the file gives way to the choice', () => {
    load({ project: makeProject(), tasks: [makeTask(1, { plannedDuration: 1, unparsed: ['scope'] })], resources: [], holidays: [] });
    setScope(1, 'Addition');
    expect(task(1)).toMatchObject({ scope: 'Addition' });
    expect(task(1).unparsed).toBeUndefined();
  });
});

describe('Filter by Scope — §7.6', () => {
  it('Original plan, Addition, Cancelled: any of', () => {
    load(small());
    setScope(2, 'Cancelled');
    setScope(4, 'Addition');
    const rows = rowsOf(state().plan!, state().result!);
    const shown = (scopes: ('Original' | 'Addition' | 'Cancelled')[]) => rows.filter((row) => matches(row, { ...NO_FILTERS, scopes })).map((row) => row.task.id);
    expect(shown([])).toEqual([1, 2, 3, 4]);
    expect(shown(['Original', 'Addition'])).toEqual([1, 3, 4]);
    expect(shown(['Addition'])).toEqual([4]);
    expect(shown(['Cancelled'])).toEqual([2]);
    // A cancelled task matches no Status (the others are Late: nothing started by 13 Nov).
    expect(rows.filter((row) => matches(row, { ...NO_FILTERS, statuses: ['Late'] })).map((row) => row.task.id)).toEqual([1, 3, 4]);
  });
});
