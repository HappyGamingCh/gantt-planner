import { describe, expect, it } from 'vitest';
import { GRID_WIDTH, TASK_WIDTH } from '../../src/config';
import { visibleColumns } from '../../src/ui/grid/columns';
import { maxPane, paneWidth, savedTaskWidth, taskDrag, taskExtra, taskMin } from '../../src/ui/grid/gridWidth';

// Widths of the grid pane and its Task column (SPEC §7.3, §7.7).

const OTHERS = 500; // the other columns' widths together, as in Plan mode
/** What is saved, and what the window then shows: Task fills the pane when the columns leave room. */
interface Saved {
  taskWidth: number | null;
  /** The splitter's width for this mode; null: the pane fits its columns. */
  base: number | null;
}
function drawn({ taskWidth, base }: Saved, workspace = 1440) {
  const extra = taskExtra(taskWidth);
  const width = base ?? OTHERS + 200;
  const pane = paneWidth(width, extra, workspace);
  const least = taskMin(pane, extra, width);
  return { pane, least, task: Math.max(least, pane - OTHERS) };
}
/** Drags the Task heading's edge by `dx` from what is drawn. */
function drag(saved: Saved, dx: number, workspace = 1440): Saved {
  const { task, least } = drawn(saved, workspace);
  const start = taskDrag(task, least, saved.base);
  return { taskWidth: savedTaskWidth(start.from + dx), base: start.saved };
}

describe('the Task column', () => {
  it('grows with the pane, so the other columns stay as they were', () => {
    const wider = drag({ taskWidth: null, base: null }, 150);
    expect(wider).toEqual({ taskWidth: 350, base: null });
    expect([drawn({ taskWidth: null, base: null }), drawn(wider)]).toEqual([
      { pane: 700, least: 200, task: 200 },
      { pane: 850, least: 350, task: 350 },
    ]);
    expect(drag(wider, -150)).toEqual({ taskWidth: null, base: null });
  });

  it('starts from the width on screen: spare room the splitter gave becomes its own', () => {
    const roomy = { taskWidth: null, base: 760 };
    expect(drawn(roomy).task).toBe(260);
    const wider = drag(roomy, 40);
    expect(wider).toEqual({ taskWidth: 300, base: 700 });
    expect(drawn(wider)).toEqual({ pane: 800, least: 300, task: 300 });
    expect(drawn(drag(wider, -100)).task).toBe(200);
  });

  it('never jumps when a drag starts, whatever is saved and however wide the window is', () => {
    for (const taskWidth of [null, 260, 420, 800])
      for (const base of [null, 320, 500, 640, 700, 900])
        for (const workspace of [900, 1280, 1440, 1920]) {
          const before = drawn({ taskWidth, base }, workspace);
          const after = drawn(drag({ taskWidth, base }, 0, workspace), workspace);
          expect([after.task, after.pane], `${taskWidth} ${base} ${workspace}`).toEqual([before.task, before.pane]);
        }
  });

  it('moves by as much as the pointer while there is room', () => {
    for (const base of [null, 320, 640, 760, 900])
      for (const dx of [-40, 30, 120, 240]) {
        const saved = { taskWidth: 300, base };
        const [before, after] = [drawn(saved, 1920), drawn(drag(saved, dx, 1920), 1920)];
        expect(after.task - before.task, `${base} ${dx}`).toBe(dx);
      }
  });

  it('is 200 to 800 px; the least is the default and isn’t saved', () => {
    expect([savedTaskWidth(120), savedTaskWidth(200.4), savedTaskWidth(312.6), savedTaskWidth(5000)]).toEqual([null, null, 313, 800]);
    expect([taskExtra(null), taskExtra(350)]).toEqual([0, 150]);
  });

  it('is the only column whose width changes', () => {
    const [usual, wide] = [visibleColumns(['assigned', 'start']), visibleColumns(['assigned', 'start'], false, 420)];
    expect(usual.map((c) => c.width)).toEqual([40, TASK_WIDTH.min, 116, 96]);
    expect(wide.map((c) => c.width)).toEqual([40, 420, 116, 96]);
    expect(visibleColumns(['start'], true, 420).map((c) => c.width)).toEqual([40, 420, visibleColumns(['start'], true)[2]!.width]);
  });
});

describe('a small window', () => {
  it('leaves some of the chart, and some of the other columns beside a wide Task', () => {
    for (const workspace of [700, 900, 1024, 1280]) {
      const { pane, least } = drawn({ taskWidth: 800, base: null }, workspace);
      expect(workspace - pane).toBeGreaterThanOrEqual(TASK_WIDTH.ganttRoom);
      expect(pane - least).toBeGreaterThanOrEqual(TASK_WIDTH.othersRoom);
    }
  });

  it('never makes the pane or Task narrower than their least', () => {
    expect(paneWidth(320, 0, 400)).toBe(GRID_WIDTH.min);
    expect(taskMin(320, 600, 700)).toBe(200);
    expect(maxPane(0, 0)).toBe(GRID_WIDTH.max); // before the window is measured
    expect(maxPane(300, 0)).toBe(GRID_WIDTH.max + 300);
  });
});
