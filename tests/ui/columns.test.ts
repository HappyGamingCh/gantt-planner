import { describe, expect, it } from 'vitest';
import { DEFAULT_COLUMNS, GRID_WIDTH } from '../../src/config';
import { computePlan } from '../../src/engine/compute';
import { rowsOf } from '../../src/store/selectors';
import { autoGridWidth, columnsWidth, gridTemplate, isCalcCell, OPTIONAL, visibleColumns } from '../../src/ui/grid/columns';
import { makeProject, makeTask } from '../engine/helpers';

const plan = visibleColumns(DEFAULT_COLUMNS.Plan);
const track = visibleColumns(DEFAULT_COLUMNS.Track);

describe('grid columns — SPEC §6, §7.3, §7.7', () => {
  it('only the Task column takes spare width; its width is the minimum', () => {
    expect(gridTemplate(plan)).toBe('40px minmax(200px, 1fr) 116px 68px 96px 84px 96px');
  });

  it('the default columns of each mode fit a 1280–1440 px window', () => {
    expect(columnsWidth(plan)).toBe(700);
    expect(columnsWidth(track)).toBe(864);
    // 1280 px: every Plan column; Track through Variance (Status scrolls). 1440 px: every Track column.
    expect(autoGridWidth(columnsWidth(plan), 1280)).toBe(701);
    expect(autoGridWidth(columnsWidth(track), 1280)).toBe(768);
    expect(columnsWidth(track.filter((c) => c.key !== 'status'))).toBeLessThanOrEqual(768);
    expect(autoGridWidth(columnsWidth(track), 1440)).toBe(864);
  });

  it('the ID column shows the longest ID whole: a work-order number of 9 or 12 digits too', () => {
    const width = (maxId: number) => visibleColumns([], false, 200, maxId)[0]!.width;
    expect([width(1), width(200)]).toEqual([40, 40]);
    // 12 px tabular digits are 7.2 px wide; the grip takes 14 px before them on hover, the padding 10 px after (Grid.css).
    for (const id of [1000, 100_123_456, 800_100_123_457]) expect(width(id)).toBeGreaterThanOrEqual(String(id).length * 7.2 + 24);
  });

  it('a fitted grid stays within the splitter limits', () => {
    expect(autoGridWidth(84, 1280)).toBe(GRID_WIDTH.min);
    expect(autoGridWidth(2000, 2560)).toBe(GRID_WIDTH.max);
  });

  it('Remarks keep their line breaks: a multi-line editor', () => {
    expect(OPTIONAL.find((c) => c.key === 'remarks')?.editor).toBe('multiline');
  });

  it('a linked Start, and the Finish of a task with an FF link, are calculated cells (§7.7)', () => {
    const p = {
      project: makeProject(),
      tasks: [makeTask(1, { plannedDuration: 3 }), makeTask(2, { plannedDuration: 1, predecessorsText: '1' }), makeTask(3, { plannedDuration: 1, predecessorsText: '1FF' })],
      resources: [],
      holidays: [],
    };
    const rows = rowsOf(p, computePlan(p));
    const calc = (key: string) => rows.map((row) => isCalcCell(row, plan.find((c) => c.key === key)!));
    expect(calc('start')).toEqual([false, true, true]);
    expect(calc('finish')).toEqual([false, false, true]);
  });
});
