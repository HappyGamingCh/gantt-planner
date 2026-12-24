import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GRID_WIDTH, SHEET_ROOM, TASK_WIDTH } from '../../src/config';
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
function drawn({ taskWidth, base }: Saved, workspace = 1440, room?: number) {
  const extra = taskExtra(taskWidth);
  const width = base ?? OTHERS + 200;
  const pane = paneWidth(width, extra, workspace, room);
  const least = taskMin(pane, extra, width);
  return { pane, least, task: Math.max(least, pane - OTHERS) };
}
/** Drags the Task heading's edge by `dx` from what is drawn. */
function drag(saved: Saved, dx: number, workspace = 1440, room?: number): Saved {
  const { task, least, pane } = drawn(saved, workspace, room);
  const start = taskDrag(task, least, saved.base, pane, OTHERS + 200);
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
        for (const workspace of [900, 1280, 1440, 1920])
          for (const room of [undefined, SHEET_ROOM]) {
            const before = drawn({ taskWidth, base }, workspace, room);
            const after = drawn(drag({ taskWidth, base }, 0, workspace, room), workspace, room);
            expect([after.task, after.pane], `${taskWidth} ${base} ${workspace} ${room}`).toEqual([before.task, before.pane]);
          }
  });

  it('moves at once to the left too, where the window or an open drawer cuts the pane off', () => {
    const wide = { taskWidth: 580, base: 900 }; // 1280 px wide: 200 px of the pane out of sight
    expect(drawn(wide, 1280)).toEqual({ pane: 1080, least: 580, task: 580 });
    expect(drawn(drag(wide, -20, 1280), 1280)).toEqual({ pane: 1060, least: 560, task: 560 });
    for (const taskWidth of [null, 260, 420, 580, 800])
      for (const base of [null, 320, 500, 640, 700, 900])
        for (const workspace of [900, 960, 1280, 1440, 1920])
          for (const room of [undefined, SHEET_ROOM]) {
            const before = drawn({ taskWidth, base }, workspace, room);
            const after = drawn(drag({ taskWidth, base }, -20, workspace, room), workspace, room);
            expect(before.task - after.task, `${taskWidth} ${base} ${workspace} ${room}`).toBe(Math.min(20, before.task - TASK_WIDTH.min));
          }
  });

  it('takes only spare width from the pane: what the window or the drawer cuts off is there again with more room', () => {
    for (const dx of [-24, 0, 24]) expect(drag({ taskWidth: 660, base: 700 }, dx, 1280, SHEET_ROOM)).toEqual({ taskWidth: 660 + dx, base: 700 });
    expect(drag({ taskWidth: 580, base: 900 }, -20, 1280)).toEqual({ taskWidth: 560, base: 700 }); // 200 px more than its columns need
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

describe('the drawer and the Issues panel — §7.1, §7.3', () => {
  it('never cover the grid: it is drawn as wide as leaves them their room', () => {
    for (const workspace of [960, 1024, 1280, 1440])
      for (const base of [null, 320, 576, 900])
        for (const taskWidth of [null, 660]) expect(workspace - drawn({ taskWidth, base }, workspace, SHEET_ROOM).pane).toBeGreaterThanOrEqual(SHEET_ROOM);
    expect(drawn({ taskWidth: 660, base: 700 }, 1280).pane).toBe(1080); // closed: the width it had
  });

  it('their room is their width in tokens.css and the splitter', () => {
    const [, sheet] = /--drawer-w: (\d+)px/.exec(readFileSync(new URL('../../src/styles/tokens.css', import.meta.url), 'utf8'))!;
    expect(SHEET_ROOM).toBe(Number(sheet) + 5);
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
