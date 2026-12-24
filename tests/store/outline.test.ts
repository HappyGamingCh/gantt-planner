import { beforeEach, describe, expect, it } from 'vitest';
import type { Plan, Task } from '../../src/engine/types';
import { addTask, deleteSelected, deleteTasks, editTask, linkSelected, moveSelected, rootsOnProjectStart, setMode } from '../../src/store/edit';
import { collapseAll, dropRow, expandAll, groupSelected, indentSelected, outdentSelected, setCollapsedOf, toggleCollapsed, ungroupSelected } from '../../src/store/outline';
import { dropLevels, indent, moveAmongSiblings, moveBlock, outdent } from '../../src/store/outlineOps';
import { rowsOf, shownRows } from '../../src/store/selectors';
import { NO_FILTERS, revealTask, setFilters, useStore } from '../../src/store/store';
import { undo } from '../../src/store/undo';
import { dropTarget } from '../../src/ui/grid/rowDrag';
import { makeProject, makeTask } from '../engine/helpers';
import { ids, load, result, state, task } from './editHelpers';

// Major tasks (SPEC §5.12, §7.7, §8).

const levels = () => state().plan!.tasks.map((t) => [t.id, t.level ?? 1]);
const select = (...selection: number[]) => useStore.setState({ selection, anchor: selection.at(-1) ?? null });

/** 1 Refractory › 2 Arch Panel › 3, 4 · 5 Convection › 6 · 7 (top level). */
function outlined(): Plan {
  const t = (id: number, level: number, fields: Partial<Task> = {}) => makeTask(id, { level, plannedDuration: 1, ...fields });
  return {
    project: makeProject(),
    tasks: [t(1, 1, { name: 'Refractory' }), t(2, 2, { name: 'Arch Panel' }), t(3, 3), t(4, 3, { predecessorsText: '3' }), t(5, 2, { name: 'Convection' }), t(6, 3), t(7, 1)],
    resources: [],
    holidays: [],
  };
}

/** Four tasks, no Levels (a flat plan from an older file). */
const flat = (): Plan => ({ project: makeProject(), tasks: [1, 2, 3, 4].map((id) => makeTask(id, { plannedDuration: 1 })), resources: [], holidays: [] });

beforeEach(() => load(outlined()));

describe('Indent and Outdent — §8', () => {
  it('Indent makes the row above a major task (a toast says so) and writes every Level out', () => {
    load(flat());
    select(2, 3);
    indentSelected();
    expect(levels()).toEqual([[1, 1], [2, 2], [3, 2], [4, 1]]);
    expect(result(1).summary).toEqual({ tasks: 2, actualFinish: undefined });
    expect(state().toast?.message).toBe('"Task 1" is now a major task: its dates and progress come from its tasks');
    undo();
    expect(state().plan!.tasks.every((t) => t.level === undefined)).toBe(true);
  });

  it('a major task moves with its tasks; the first row and a row already under the row above stay', () => {
    expect(indent(outlined().tasks, [1])).toBeNull(); // the first row
    expect(indent(outlined().tasks, [3])).toBeNull(); // already a task of Arch Panel
    const r = indent(outlined().tasks, [5])!;
    expect(r.tasks.map((t) => t.level)).toEqual([1, 2, 3, 3, 3, 4, 1]); // Convection (with 6) goes under Arch Panel
    expect(r.madeSummaries).toEqual([]);
  });

  it('Outdent is positional: the rows below that were its siblings become its tasks', () => {
    const tasks = outdent(outlined().tasks, [3])!;
    expect(tasks.map((t) => t.level)).toEqual([1, 2, 2, 3, 2, 3, 1]); // 4 is now 3's task
    expect(outdent(outlined().tasks, [7])).toBeNull();
    select(7);
    outdentSelected();
    expect(state().toast?.message).toBe('Already at the top level');
  });

  it('Outdent with a major task at the top and its tasks selected takes the tasks up', () => {
    load({ ...flat(), tasks: outlined().tasks.slice(1, 4).map((t) => ({ ...t, level: t.level! - 1 })) }); // 2 › 3, 4
    select(2, 3, 4);
    outdentSelected();
    expect(levels()).toEqual([[2, 1], [3, 1], [4, 1]]);
    expect(state().undo).toHaveLength(1);
    outdentSelected();
    expect(state().toast?.message).toBe('Already at the top level');
  });

  it('Indent at Level 8 says that the outline goes no deeper', () => {
    const chain = [1, 2, 3, 4, 5, 6, 7, 8].map((level) => makeTask(level, { level, plannedDuration: 1 }));
    load({ ...flat(), tasks: [...chain, makeTask(9, { level: 8, plannedDuration: 1 })] });
    select(9);
    indentSelected();
    expect(state().toast?.message).toBe("Can't indent: the outline goes at most 8 levels deep");
    select(8); // already under the row above
    indentSelected();
    expect(state().toast?.message).toBe("Can't indent: a row goes at most one level deeper than the row above");
    expect(state().undo).toEqual([]);
  });

  it('a task that was a major task for a while has its own dates and duration again, in both modes', () => {
    for (const mode of ['Plan', 'Track'] as const) {
      load({ ...flat(), project: makeProject({ mode }), tasks: [makeTask(1, { plannedStart: '2026-11-02', plannedDuration: 3 }), makeTask(2, { plannedStart: '2026-11-10', plannedDuration: 5 }), makeTask(3, { plannedDuration: 1, predecessorsText: '1' })] });
      const before = [1, 2, 3].map((id) => result(id).plannedFinish);
      select(2);
      indentSelected();
      expect(result(1)).toMatchObject({ plannedStart: '2026-11-10', plannedFinish: '2026-11-14' }); // task 2's
      editTask(3, 'remarks', 'Checked'); // an edit while it is a major task
      outdentSelected();
      expect([1, 2, 3].map((id) => result(id).plannedFinish)).toEqual(before);
      expect(task(1)).toMatchObject({ plannedStart: '2026-11-02', plannedDuration: 3 });
    }
  });

  it('a collapsed major task expands for the rows it gets', () => {
    toggleCollapsed(5); // Convection › 6
    select(7);
    indentSelected(); // 7 beside Convection
    expect(state().collapsed).toEqual([5]);
    indentSelected(); // 7 into Convection
    expect(state()).toMatchObject({ collapsed: [], selection: [7] });
    toggleCollapsed(2);
    toggleCollapsed(5);
    select(2);
    outdentSelected(); // Convection becomes a task of 2
    expect(levels()).toEqual([[1, 1], [2, 1], [3, 2], [4, 2], [5, 2], [6, 3], [7, 3]]);
    expect(state().collapsed).toEqual([5]);
  });
});

describe('Group and Ungroup — §8', () => {
  it('Group puts a new major task above the selection, the rows under it, and opens its name', () => {
    select(6, 7);
    groupSelected();
    const id = state().selection[0]!;
    expect(id).toBe(8);
    expect(ids()).toEqual([1, 2, 3, 4, 5, 8, 6, 7]);
    expect(levels().map(([, l]) => l)).toEqual([1, 2, 3, 3, 2, 1, 2, 2]); // 6 (Level 3) and 7 (Level 1) under 8 at Level 1
    expect(task(8).name).toBe('New group');
    expect(state()).toMatchObject({ drawerId: 8, nameFocus: 8 });
    expect(result(8).summary?.tasks).toBe(2);
  });

  it('Group with a deeper first row: the group goes below the major task that row leaves, and no other row changes its own', () => {
    select(3, 5); // 3 is a task of 2; 5 is beside 2
    groupSelected();
    expect(levels()).toEqual([[1, 1], [2, 2], [4, 3], [8, 2], [3, 3], [5, 3], [6, 4], [7, 1]]);
  });

  it('New group: once its tasks leave it, a new task like any other', () => {
    load({ ...flat(), project: makeProject({ mode: 'Track' }) });
    select(2);
    groupSelected();
    select(2);
    outdentSelected();
    expect(task(5)).toMatchObject({ name: 'New group', isNewThisSession: true, plannedDuration: 1, plannedStart: '2026-11-14' }); // after the status date
    expect(result(5).status).toBe('Not Started');
  });

  it('Ungroup removes the major task\'s row and moves its tasks up a Level', () => {
    select(2);
    ungroupSelected();
    expect(levels()).toEqual([[1, 1], [3, 2], [4, 2], [5, 2], [6, 3], [7, 1]]);
    select(7);
    ungroupSelected();
    expect(state().toast?.message).toBe('Select a major task to ungroup');
  });
});

describe('moving rows — §7.7, §8', () => {
  it('Alt+↑/↓ swap a row with its neighbour in the same major task; at the edge a toast says to drag', () => {
    select(4);
    moveSelected(-1);
    expect(ids()).toEqual([1, 2, 4, 3, 5, 6, 7]);
    moveSelected(-1);
    expect(ids()).toEqual([1, 2, 4, 3, 5, 6, 7]);
    expect(state().toast?.message).toBe('Drag the row to move it to another group');
    expect(moveAmongSiblings(outlined().tasks, [5], -1)?.map((t) => t.id)).toEqual([1, 5, 6, 2, 3, 4, 7]); // with its tasks
  });

  it('drag: the Levels a place allows, from the row below\'s to one under an expanded major task above', () => {
    expect(dropLevels({ level: 3, summary: true, collapsed: false }, { level: 1 }, 0)).toEqual({ min: 1, max: 4 });
    expect(dropLevels({ level: 2, summary: true, collapsed: true }, { level: 2 }, 0)).toEqual({ min: 2, max: 2 }); // beside a collapsed one
    expect(dropLevels(undefined, { level: 1 }, 0)).toEqual({ min: 1, max: 1 }); // the top
    expect(dropLevels({ level: 7, summary: true, collapsed: false }, undefined, 2)).toEqual({ min: 1, max: 6 }); // 8 Levels at most
  });

  it('drag: under a plain task the row gets that task\'s Level at most, so no drop makes a major task of it', () => {
    expect(dropLevels({ level: 1, summary: false, collapsed: false }, { level: 1 }, 0)).toEqual({ min: 1, max: 1 });
    expect(dropLevels({ level: 1, summary: false, collapsed: false }, undefined, 0)).toEqual({ min: 1, max: 1 }); // the end
    expect(dropLevels({ level: 3, summary: false, collapsed: false }, { level: 1 }, 1)).toEqual({ min: 1, max: 3 }); // its last task: out of the group, or beside it
    // In a flat plan, the pointer 20 px to the right and to the left of where it took hold.
    load(flat());
    const rows = rowsOf(flat(), state().result!);
    const tops = rows.map((_, i) => i * 36);
    for (const dx of [0, 20, -20]) expect(dropTarget(rows, [4], tops, 36, 40, 1, 0, dx, [])).toEqual({ beforeId: 2, level: 1, top: 36 });
  });

  it('drag: the row (a major task with its tasks) goes where it is dropped, at the Level chosen; one undo step', () => {
    dropRow(6, 3, 3); // 6 into Arch Panel, before 3
    expect(ids()).toEqual([1, 2, 6, 3, 4, 5, 7]);
    expect(result(5).summary).toBeUndefined(); // Convection lost its only task: a task again
    undo();
    expect(ids()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    dropRow(2, null, 1); // Arch Panel with its tasks to the end, top level
    expect(levels()).toEqual([[1, 1], [5, 2], [6, 3], [7, 1], [2, 1], [3, 2], [4, 2]]);
    expect(moveBlock(outlined().tasks, 2, 3, 2)).toBeNull(); // inside itself
    expect(moveBlock(outlined().tasks, 7, 1, 3)).toBeNull(); // the first row must be at Level 1
  });

  it('drag is off while a search or filter is on', () => {
    setFilters({ text: 'Task' });
    dropRow(6, 3, 3);
    expect(ids()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(state().toast?.message).toBe('Clear the search and filters to move rows by dragging');
  });

  it('under a search a row moves past the hidden rows of its major task; at the edge the toast says to clear the search', () => {
    load({ ...outlined(), tasks: outlined().tasks.map((t) => (t.id === 6 ? { ...t, name: 'Pump' } : t.id === 7 ? { ...t, level: 3, name: 'Valve' } : t)).concat(makeTask(8, { level: 3, name: 'Pump, spare', plannedDuration: 1 })) });
    setFilters({ text: 'pump' }); // Convection › 6, 8 (7 is hidden)
    select(8);
    moveSelected(-1);
    expect(ids()).toEqual([1, 2, 3, 4, 5, 8, 6, 7]);
    moveSelected(-1);
    expect(ids()).toEqual([1, 2, 3, 4, 5, 8, 6, 7]);
    expect(state().toast?.message).toBe('Clear the search and filters to move the row further');
  });

  it('in a plan without major tasks too', () => {
    load({ ...flat(), tasks: flat().tasks.map((t) => ({ ...t, name: t.id === 3 ? 'Leak test' : 'Weld' })) });
    setFilters({ text: 'leak' });
    select(3);
    moveSelected(-1);
    expect(ids()).toEqual([1, 2, 3, 4]);
    expect(state().toast?.message).toBe('Clear the search and filters to move the row further');
    setFilters(NO_FILTERS);
    useStore.setState({ toast: null });
    select(1);
    moveSelected(-1); // the first row of all: nothing to say
    expect(state().toast).toBeNull();
  });

  it('an open drawer moves on to the row that was dragged, or to the major task that was collapsed', () => {
    useStore.setState({ drawerId: 7 });
    dropRow(6, 3, 3);
    expect(state()).toMatchObject({ selection: [6], drawerId: 6 });
    setCollapsedOf(6, true);
    expect(state()).toMatchObject({ selection: [2], drawerId: 2 });
    useStore.setState({ drawerId: null });
    setCollapsedOf(7, true); // no major task: nothing
    dropRow(5, null, 1);
    expect(state().drawerId).toBeNull(); // a closed drawer stays closed
  });
});

describe('add, delete, link — §8', () => {
  it('Add task: an expanded major task gets it first; a collapsed one after its tasks; a task gets it below at its Level', () => {
    select(2);
    addTask();
    expect(ids().slice(0, 4)).toEqual([1, 2, 8, 3]);
    expect(task(8).level).toBe(3);
    toggleCollapsed(5);
    select(5);
    addTask();
    expect(ids().slice(-3)).toEqual([6, 9, 7]);
    expect(task(9).level).toBe(2);
    load(flat());
    select(2);
    addTask();
    expect(task(5).level).toBeUndefined(); // a flat plan stays without Levels
  });

  it('deleting a major task deletes its tasks and always asks first, naming it', () => {
    select(2);
    deleteSelected();
    expect(state().dialog).toEqual({ kind: 'delete', ids: [2, 3, 4], dependents: 0, group: { name: 'Arch Panel', tasks: 2 } });
    deleteTasks([2, 3, 4], true);
    expect(ids()).toEqual([1, 5, 6, 7]);
    expect(state().toast?.message).toBe('"Arch Panel" and its 2 tasks deleted');
    undo();
    deleteTasks([4, 5, 6], true); // a task, and a major task with its task
    expect(state().toast?.message).toBe('3 tasks deleted');
  });

  it('deleting a task leaves every other row at the Level shown, a blank one (a row inserted in Excel) too', () => {
    const t = (id: number, level?: number) => makeTask(id, { level, plannedDuration: 1 });
    // A blank Level is read as the row below's, the last one's as the row above's (§4.7): 3 is a task of 1, 6 is beside 5.
    load({ ...flat(), tasks: [t(1, 1), t(2, 2), t(3), t(4, 2), t(5, 1), t(6)] });
    const shown = () => state().result!.tasks.map((r) => [r.id, r.level]);
    expect(shown()).toEqual([[1, 1], [2, 2], [3, 2], [4, 2], [5, 1], [6, 1]]);
    deleteTasks([4]); // the row below 3
    deleteTasks([5]); // the row above 6
    expect(shown()).toEqual([[1, 1], [2, 2], [3, 2], [6, 1]]);
  });

  it('Link leaves major tasks out', () => {
    select(1, 7);
    linkSelected();
    expect(task(7).predecessorsText).toBe('');
    expect(state().toast?.message).toBe('Select two or more tasks to link: major tasks have no links of their own');
  });
});

describe('major tasks among the tasks that move — §6, §8', () => {
  /** 1 Area › 2 (from Project Start), 3; the dates of 2 and 3 in the file are behind their links. */
  const behind = (): Plan => ({
    ...outlined(),
    project: makeProject({ mode: 'Track' }),
    tasks: [makeTask(1, { level: 1 }), makeTask(2, { level: 2, plannedStart: '2026-11-02', plannedDuration: 2, plannedFinish: '2026-11-03' }), makeTask(3, { level: 2, plannedStart: '2026-11-02', plannedDuration: 1, plannedFinish: '2026-11-02', predecessorsText: '2' })],
  });

  it('are not counted: they move with their tasks', () => {
    load(behind());
    setMode('Plan');
    expect(state().toast?.message).toBe('Plan recalculated — 1 task moved');
    expect(state().changes.filter((c) => c.reason === 'Plan recalculated').map((c) => c.taskId)).toEqual([3, 3]);
    expect(rootsOnProjectStart(state().plan!, state().result!).map((t) => t.id)).toEqual([2]);
  });
});

describe('collapse and the rows shown — §7.7', () => {
  const shown = () => shownRows(rowsOf(state().plan!, state().result!), state().filters, state().pinned, state().collapsed).map((r) => r.task.id);

  it('a collapsed major task hides its rows; Alt+Shift+−/= act on the active row\'s major task', () => {
    toggleCollapsed(2);
    expect(shown()).toEqual([1, 2, 5, 6, 7]);
    setCollapsedOf(6, true); // 6's major task: Convection
    expect(shown()).toEqual([1, 2, 5, 7]);
    setCollapsedOf(5, false);
    expect(shown()).toEqual([1, 2, 5, 6, 7]);
    collapseAll();
    expect(shown()).toEqual([1, 7]);
    expandAll();
    expect(shown()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('a jump to a major task the search hides shows and selects it', () => {
    setFilters({ ...NO_FILTERS, text: 'Task 7' });
    expect(shown()).toEqual([7]);
    revealTask(2);
    expect(state().selection).toEqual([2]);
    expect(shown()).toEqual([1, 2, 7]);
  });

  it('a shown task brings its major tasks; a major task\'s name shows all its tasks', () => {
    setFilters({ ...NO_FILTERS, text: 'Task 6' });
    expect(shown()).toEqual([1, 5, 6]);
    setFilters({ ...NO_FILTERS, text: 'arch' });
    expect(shown()).toEqual([1, 2, 3, 4]);
  });
});
