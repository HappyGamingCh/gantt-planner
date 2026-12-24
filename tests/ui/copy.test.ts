import { beforeEach, describe, expect, it } from 'vitest';
import { OPTIONAL_COLUMNS } from '../../src/config';
import { computePlan } from '../../src/engine/compute';
import type { Plan, TimeSettings } from '../../src/engine/types';
import { parseTable } from '../../src/excel/clipboardText';
import { dateOrder } from '../../src/excel/pastedDates';
import { findHeading } from '../../src/excel/pastedHeadings';
import { guessColumns, readRows } from '../../src/excel/pastedTable';
import { sampleData } from '../../src/sample/sampleData';
import { pasteContext } from '../../src/store/paste';
import { addedCopies, addedRows } from '../../src/store/pasteTasks';
import { NO_FILTERS, useStore } from '../../src/store/store';
import { convertPlan } from '../../src/store/units';
import { copyOf } from '../../src/ui/grid/copy';
import { visibleColumns } from '../../src/ui/grid/columns';
import { makeProject, makeTask } from '../engine/helpers';
import { load, small, state } from '../store/editHelpers';
import { copy, select, toast } from '../store/pasteHelpers';

// Ctrl+C (SPEC §7.15).

const H8: TimeSettings = { unit: 'Hours', hoursPerDay: 8, workStart: 480, breakStart: 720, breakEnd: 780 };

/** 1 › 2 (half done), 3 · 4, with an own column. */
const plan = (mode: 'Plan' | 'Track' = 'Track'): Plan => ({
  project: makeProject({ mode }),
  tasks: [
    makeTask(1, { level: 1, name: 'Pump overhaul' }),
    makeTask(2, { level: 2, name: 'Replace seal', assigned: ['ACME', 'NDT'], plannedStart: '2026-11-02', plannedDuration: 1.5, plannedFinish: '2026-11-03', plannedFinishMidday: true, progress: 50, actualStart: '2026-11-02', remarks: 'Permit\nneeded', extra: { Area: 'North', Tag: 7 } }),
    makeTask(3, { level: 2, name: 'Align', plannedStart: '2026-11-03', plannedStartPM: true, plannedDuration: 1, plannedFinish: '2026-11-04', plannedFinishMidday: true, predecessorsText: '2' }),
    makeTask(4, { level: 1, name: 'Start up', plannedStart: '2026-11-05', plannedDuration: 0, plannedFinish: '2026-11-05' }),
  ],
  resources: [],
  holidays: [],
});

beforeEach(() => {
  load(plan());
  select(2);
});

describe('one cell', () => {
  it('is what Save writes, in words Excel reads as the same value', () => {
    const cell = (col: (typeof OPTIONAL_COLUMNS)[number] | 'task', id = 2) => copy([col, id]);
    expect(cell('start')).toBe('2026-11-02');
    expect(cell('finish')).toBe('2026-11-03 12:00');
    expect(cell('start', 3)).toBe('2026-11-03 12:00');
    expect(cell('duration')).toBe('1.5');
    expect(cell('progress')).toBe('50%');
    expect(cell('assigned')).toBe('ACME, NDT');
    expect(cell('predecessors', 3)).toBe('2');
    expect(cell('successors')).toBe('3');
    expect(cell('status')).toBe('Late');
    expect(cell('remarks')).toBe('"Permit\nneeded"');
    expect(cell('forecastFinish')).toMatch(/^2026-11-\d\d( 12:00)?$/);
  });

  it('is named by the toast as the grid shows it', () => {
    copy(['start', 2]);
    expect(toast()).toBe('Copied: 02 Nov 26');
    copy(['task', 2]);
    expect(toast()).toBe('Copied: Replace seal. To copy the whole task, click its ID');
    copy(['remarks', 2]);
    expect(toast()).toBe('Copied: Permit needed');
    load({ ...small(), tasks: [makeTask(1, { name: 'Replace the seal and the bearings of the feed pump, then align it', plannedDuration: 1 })] });
    copy(['task', 1]);
    expect(toast()).toBe('Copied: Replace the seal and the bearings of the feed pump, then ali…. To copy the whole task, click its ID');
  });

  it('empties the clipboard when it is empty', () => {
    expect(copy(['actualFinish', 2])).toBe('');
    expect(toast()).toBe('The cell is empty');
  });

  it('is nothing without an active cell and a selection, or on a row that isn’t shown', () => {
    select();
    expect(copyOf(state(), null, '')).toBeNull();
    expect(copyOf(state(), { id: 9, col: 'start' }, 'Start')).toBeNull();
    expect(copyOf(state(), { id: 9, col: 'id' }, 'ID')).toBeNull();
  });
});

describe('a column of the selected rows', () => {
  it('goes top to bottom, blank cells included', () => {
    select(4, 2, 3);
    expect(copy(['start', 3])).toBe('2026-11-02\r\n2026-11-03 12:00\r\n2026-11-05\r\n');
    expect(toast()).toBe('Planned Start of 3 tasks copied');
    expect(copy(['predecessors', 3])).toBe('\r\n2\r\n\r\n');
    expect(copy(['actualFinish', 3])).toBe('');
    expect(toast()).toBe('These cells are empty');
  });
});

describe('whole tasks', () => {
  it('are a table with the Tasks sheet’s headings and the plan’s own columns', () => {
    select(1, 2, 4);
    expect(copy(['id', 4])).toBe(
      [
        'ID\tLevel\tTask\tAssigned\tPredecessors\tPlanned Start\tPlanned Duration (d)\tPlanned Finish\tProgress (%)\tActual Start\tActual Finish\tRemarks\tArea\tTag',
        '1\t1\tPump overhaul\t\t\t2026-11-02\t2.5\t2026-11-04 12:00\t25%\t2026-11-02\t\t\t\t',
        '2\t2\tReplace seal\tACME, NDT\t\t2026-11-02\t1.5\t2026-11-03 12:00\t50%\t2026-11-02\t\t"Permit\nneeded"\tNorth\t7',
        '4\t1\tStart up\t\t\t2026-11-05\t0\t2026-11-05\t0%\t\t\t\t\t',
        '',
      ].join('\r\n'),
    );
    expect(toast()).toBe('3 tasks copied');
    expect(state().copied).toMatchObject({ unit: 'Days', tasks: [{ id: 1, level: 1, tracked: false }, { id: 2, level: 2, tracked: true }, { id: 4, tracked: false }] });
  });

  it('dates in the plan’s own columns keep their time', () => {
    const at = (hour: number, day = 5) => new Date(Date.UTC(2026, 10, day, hour, 30));
    load({ ...small(), tasks: small().tasks.map((t) => ({ ...t, extra: { From: t.id === 1 ? at(13) : new Date(Date.UTC(2026, 10, 6)), At: new Date(Date.UTC(1899, 11, 30, 7, 45)) } })) });
    select(1, 2);
    expect(copy(['id', 2]).split('\r\n').slice(1, 3).map((row) => row.split('\t').slice(-2))).toEqual([['2026-11-05 13:30', '07:45'], ['2026-11-06', '07:45']]);
  });

  it('a column of the user’s may have a word of every object for its heading', () => {
    load({ ...small(), tasks: small().tasks.map((t) => ({ ...t, extra: t.id === 1 ? { constructor: 'ACME' } : {} })) });
    select(1, 2);
    expect(copy(['id', 2]).split('\r\n').slice(0, 3).map((row) => row.split('\t').at(-1))).toEqual(['constructor', 'ACME', '']);
  });

  it('are copied on Task with several rows selected, and without an active cell', () => {
    select(2, 3);
    expect(copy(['task', 3])).toBe(copy(null));
    expect(toast()).toBe('2 tasks copied');
    select(3);
    expect(copy(null).split('\r\n')).toHaveLength(3);
  });

  it('leave Level out of a plan without major tasks', () => {
    load(small());
    select(1);
    expect(copy(['id', 1]).split('\t').slice(0, 3)).toEqual(['ID', 'Task', 'Assigned']);
  });

  it('have the Levels of the copy: a task whose major task stays behind is beside the others', () => {
    const first = (columns: number) => copy(['id', 4]).trimEnd().split('\r\n').map((row) => row.split('\t').slice(0, columns));
    select(2, 4);
    expect(first(2)).toEqual([['ID', 'Task'], ['2', 'Replace seal'], ['4', 'Start up']]);
    load({ ...plan(), tasks: [...plan().tasks, makeTask(5, { level: 2, name: 'Vent' }), makeTask(6, { level: 3, name: 'Drain' })] });
    select(2, 5, 6, 4);
    expect(first(3)).toEqual([['ID', 'Level', 'Task'], ['2', '1', 'Replace seal'], ['4', '1', 'Start up'], ['5', '2', 'Vent'], ['6', '3', 'Drain']]);
    select(2, 5, 6);
    expect(copy(['id', 6]).trimEnd().split('\r\n').map((row) => row.split('\t')[1])).toEqual(['Level', '1', '1', '2']);
  });

  it('a collapsed major task brings its tasks, under a search those that match', () => {
    const copied = () => {
      copy(['id', 1]);
      return state().copied!.tasks.map((t) => t.id);
    };
    select(1);
    expect(copied()).toEqual([1]); // expanded: its tasks aren't selected
    useStore.setState({ collapsed: [1] });
    expect(copied()).toEqual([1, 2, 3]);
    useStore.setState({ filters: { ...NO_FILTERS, text: 'align' } });
    expect(copied()).toEqual([1, 3]);
    useStore.setState({ filters: NO_FILTERS });
    select(1, 4);
    expect(copied()).toEqual([1, 2, 3, 4]);
  });
});

describe('an hours plan', () => {
  it('copies times, and midnight as 23:59: Excel has no 24:00', () => {
    const night: TimeSettings = { unit: 'Hours', hoursPerDay: 8, workStart: 16 * 60 };
    load({ ...small(), project: makeProject({ time: night }), tasks: [makeTask(1, { plannedStart: '2026-11-02', plannedDuration: 8 })] });
    expect([copy(['start', 1]), copy(['finish', 1])]).toEqual(['2026-11-02 16:00', '2026-11-02 23:59']);
    expect(copy(['id', 1]).split('\r\n')[0]).toContain('Planned Duration (h)');
  });
});

describe('copied tasks read back', () => {
  const planned = (p: Plan, ids: readonly number[]) => {
    const results = new Map(computePlan(p).tasks.map((r) => [r.id, r]));
    return ids.map((id) => {
      const r = results.get(id)!;
      const t = p.tasks.find((x) => x.id === id)!;
      return [t.name, t.assigned, r.level, r.plannedStart, r.plannedStartPM ?? false, r.plannedStartTime, r.plannedDuration, r.plannedFinish, r.plannedFinishTime, t.remarks];
    });
  };
  const days: Plan = { ...sampleData, project: { ...sampleData.project, mode: 'Plan' } };

  it.each([
    ['a days plan', days],
    ['an hours plan', convertPlan(days, H8).plan],
  ])('the sample, all of it: %s', (_, p) => {
    load(p);
    const before = p.tasks.map((t) => t.id);
    select(...before);
    const text = copy(['id', before.at(-1)!]);
    const now = { ...state(), plan: state().plan!, result: state().result! };

    const copies = addedCopies(now, state().copied!.tasks);
    expect(planned(copies.plan, copies.ids)).toEqual(planned(p, before));
    expect(copies.linksLeftOut).toBe(0);

    // The same text, as if it came from outside: through the table reader.
    const rows = parseTable(text);
    const ctx = pasteContext(p, null, dateOrder(rows.flat(), p.project.projectStart).order);
    const heading = findHeading(rows, ctx);
    const read = readRows(rows, heading, guessColumns(rows, heading, ctx), ctx);
    expect(read.rows.flatMap((r) => r.unreadable)).toEqual([]);
    const table = addedRows(now, read.rows);
    expect(planned(table.plan, table.ids)).toEqual(planned(p, before));
    expect(table.linksLeftOut).toBe(0);
  });
});

describe('every column', () => {
  it('can be copied', () => {
    for (const c of visibleColumns(OPTIONAL_COLUMNS)) expect(copyOf(state(), { id: 2, col: c.key }, c.header('Track'))).not.toBeNull();
  });
});
