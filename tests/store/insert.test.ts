import { describe, expect, it } from 'vitest';
import { computePlan } from '../../src/engine/compute';
import { outlineOf } from '../../src/engine/outline';
import type { Project, Task } from '../../src/engine/types';
import { addPlace, insertTasks, newStart, pastedLevels, pastePlace } from '../../src/store/insert';
import { blockEnd, isSummaryAt, levelsOf, validLevels } from '../../src/store/outlineOps';
import { makeProject, makeTask } from '../engine/helpers';

const plan = (...levels: number[]): Task[] => levels.map((level, i) => makeTask(i + 1, { level }));
/** Where new tasks go, in words. */
const said = ({ index, level, below, inside }: ReturnType<typeof addPlace>) => `row ${index + 1}, Level ${level}${below ? `, below ${below.id}` : ''}${inside ? `, inside ${inside.id}` : ''}`;

describe('where new tasks go (SPEC §8)', () => {
  // 1 › (2, 3 › (4), 5), 6
  const tasks = plan(1, 2, 2, 3, 2, 1);

  it('Add task: below the task, first in an expanded major task, after a collapsed one, else at the end', () => {
    expect(said(addPlace(tasks, 2, []))).toBe('row 3, Level 2, below 2');
    expect(said(addPlace(tasks, 3, []))).toBe('row 4, Level 3, inside 3');
    expect(said(addPlace(tasks, 3, [3]))).toBe('row 5, Level 2, below 3');
    expect(said(addPlace(tasks, undefined, []))).toBe('row 7, Level 1');
    expect(said(addPlace([], undefined, []))).toBe('row 1, Level 1');
  });

  it('Paste tasks: from the lowest selected row, as Add task', () => {
    const none: ReadonlySet<number> = new Set();
    expect(said(pastePlace(tasks, [5, 2], [], none, false))).toBe('row 6, Level 2, below 5');
    expect(said(pastePlace(tasks, [1], [], none, false))).toBe('row 2, Level 2, inside 1');
    expect(said(pastePlace(tasks, [], [], none, true))).toBe('row 7, Level 1');
  });

  it('Paste tasks: a major task goes beside an expanded one, not into it', () => {
    expect(said(pastePlace(tasks, [1], [], new Set(), true))).toBe('row 6, Level 1, below 1');
    expect(said(pastePlace(tasks, [2], [], new Set(), true))).toBe('row 3, Level 2, below 2');
  });

  it('Paste tasks: a copied group goes after itself, the outermost one copied', () => {
    expect(said(pastePlace(tasks, [3, 4], [], new Set([3, 4]), true))).toBe('row 5, Level 2, below 3');
    expect(said(pastePlace(tasks, [1, 2, 3, 4, 5], [], new Set([1, 2, 3, 4, 5]), true))).toBe('row 6, Level 1, below 1');
    expect(said(pastePlace(tasks, [6], [], new Set([1, 2, 3, 4, 5]), true))).toBe('row 7, Level 1, below 6'); // moved on: there
    expect(said(pastePlace(tasks, [2], [], new Set([2]), false))).toBe('row 3, Level 2, below 2');
  });

  it('gives the first new row the Level of the place, and the others theirs below it', () => {
    expect(pastedLevels(2, [1, 2, 2, 1])).toEqual([2, 3, 3, 2]);
    expect(pastedLevels(1, [3, 4, 2, 3])).toEqual([1, 2, 1, 2]);
    expect(pastedLevels(1, [1, 4])).toEqual([1, 2]);
    expect(pastedLevels(3, [undefined, undefined])).toEqual([3, 3]);
    expect(pastedLevels(1, [1, undefined, 2, undefined])).toEqual([1, 2, 2, 2]); // blank: the row below's, else above's
    expect(pastedLevels(7, [1, 2, 3, 4])).toEqual([7, 8, 8, 8]);
  });

  it('leaves Level blank while nothing is grouped', () => {
    const flat = [makeTask(1), makeTask(2)];
    const added = insertTasks(flat, addPlace(flat, 1, []), [makeTask(3)], [1]);
    expect(added.map((t) => [t.id, t.level])).toEqual([[1, undefined], [3, undefined], [2, undefined]]);
    const grouped = insertTasks(flat, addPlace(flat, 2, []), [makeTask(3), makeTask(4)], [1, 2]);
    expect(grouped.map((t) => [t.id, t.level])).toEqual([[1, 1], [2, 1], [3, 1], [4, 2]]);
  });

  it('never changes the Level or the major task of a row already in the plan', () => {
    const outlines: number[][] = [[]];
    for (const levels of outlines) {
      if (levels.length === 5) continue;
      for (let l = 1; l <= Math.min(3, (levels.at(-1) ?? 0) + 1); l++) outlines.push([...levels, l]);
    }
    const lists: (number | undefined)[][] = [];
    const own = [undefined, 1, 2, 3];
    for (const a of own) for (const b of own) lists.push([a], [a, b], ...own.map((c) => [a, b, c]));

    const parents = (tasks: readonly Task[]) => outlineOf(tasks, levelsOf(tasks)).parentOf;
    let checked = 0;
    const wrong: string[] = [];
    for (const levels of outlines) {
      const tasks = plan(...levels);
      const before = parents(tasks);
      const groups = tasks.filter((_, i) => isSummaryAt(levels, i)).map((t) => t.id);
      for (const list of lists) {
        for (let at = 0; at <= levels.length; at++) {
          for (const collapsed of [[], groups]) {
            for (const copied of [new Set<number>(), ...groups.map((id) => new Set(tasks.slice(id - 1, blockEnd(levels, id - 1)).map((t) => t.id)))]) {
              const place = pastePlace(tasks, at === 0 ? [] : [at], collapsed, copied, (pastedLevels(1, list)[1] ?? 0) > 1);
              const given = pastedLevels(place.level, list);
              const added = insertTasks(tasks, place, list.map((_, i) => makeTask(100 + i)), given);
              const now = levelsOf(added);
              const after = parents(added);
              const same = tasks.every((t, i) => now[added.findIndex((x) => x.id === t.id)] === levels[i]) && tasks.every((t) => after.get(t.id) === before.get(t.id));
              if (!validLevels(now) || !same) wrong.push(`${levels.join()} · selected ${at} · copied ${[...copied].join()} · pasted ${list.join()} → ${now.join()}`);
              checked++;
            }
          }
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(checked).toBeGreaterThan(20_000);
  });
});

describe('when a new task starts (SPEC §8)', () => {
  const H8 = { unit: 'Hours', hoursPerDay: 8, workStart: 480, breakStart: 720, breakEnd: 780 } as const;
  const start = (near: Partial<Task> | undefined, project: Partial<Project>) => {
    const task = makeTask(1, { plannedDuration: 1, ...near });
    const p = { project: makeProject(project), tasks: [task], resources: [], holidays: [] };
    const { plannedStart, plannedStartPM, plannedStartTime } = newStart(p, computePlan(p), near && task);
    return [plannedStart, ...(plannedStartPM ? ['afternoon'] : []), ...(plannedStartTime === undefined ? [] : [plannedStartTime / 60])];
  };

  it('with the task it goes below, to the half day or hour; on Project Start with none', () => {
    expect(start({ plannedStart: '2026-11-05', plannedStartPM: true }, {})).toEqual(['2026-11-05', 'afternoon']);
    expect(start({ plannedStart: '2026-11-05', plannedStartTime: 13 * 60 }, { time: H8 })).toEqual(['2026-11-05', 13]);
    expect(start(undefined, {})).toEqual(['2026-11-02']);
  });

  it('Track mode: never before the first working day or hour after the status date', () => {
    const track = { mode: 'Track', statusDate: '2026-11-13' } as const;
    expect(start({ plannedStart: '2026-11-05', plannedStartPM: true }, track)).toEqual(['2026-11-14']);
    expect(start({ plannedStart: '2026-11-16', plannedStartPM: true }, track)).toEqual(['2026-11-16', 'afternoon']);
    expect(start({ plannedStart: '2026-11-05' }, { ...track, time: H8, statusTime: 12 * 60 })).toEqual(['2026-11-13', 13]);
    expect(start({ plannedStart: '2026-11-13', plannedStartTime: 15 * 60 }, { ...track, time: H8, statusTime: 12 * 60 })).toEqual(['2026-11-13', 15]);
    expect(start({ plannedStart: '2026-11-05' }, { ...track, time: H8 })).toEqual(['2026-11-14', 8]); // no status time: the end of the day
  });
});
