// Widths of the grid pane and its Task column (SPEC §7.3, §7.7): one saved width for the pane as if Task were 200 px,
// and what the user added to Task, which the pane grows by. Pure.
import { GRID_WIDTH, TASK_WIDTH } from '../../config';

export const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

/** What was added to the Task column. */
export const taskExtra = (taskWidth: number | null): number => (taskWidth ?? TASK_WIDTH.min) - TASK_WIDTH.min;

/** The pane as drawn. `base`: its width with Task at 200 px; `workspace`: the window's, 0 before it is measured; `room`: maxPane's. */
export const paneWidth = (base: number, extra: number, workspace: number, room?: number): number => clamp(base + extra, GRID_WIDTH.min, maxPane(extra, workspace, room));

/**
 * How wide the pane can get: the splitter's limit with the Task column's extra, leaving `room` right of it: some of the
 * Gantt, or all of an open drawer or Issues panel (SHEET_ROOM), which never covers the grid.
 */
export function maxPane(extra: number, workspace: number, room: number = TASK_WIDTH.ganttRoom): number {
  return Math.max(GRID_WIDTH.min, Math.min(GRID_WIDTH.max + extra, workspace > 0 ? workspace - room : Infinity));
}

/**
 * The Task column's least width as drawn: its own, or less where the window has no room for it, so that some of the
 * other columns stay in view (no more than they had before Task was widened, `base`).
 */
export function taskMin(pane: number, extra: number, base: number): number {
  const others = Math.min(TASK_WIDTH.othersRoom, base - TASK_WIDTH.min);
  return clamp(TASK_WIDTH.min + extra, TASK_WIDTH.min, Math.max(TASK_WIDTH.min, pane - others));
}

/**
 * What a new Task width starts from: the width on screen (`drawn`; `min`: taskMin), so nothing jumps. In a pane the
 * splitter made wider than its columns (`saved`), the spare width Task was filling becomes its own, and the pane's saved
 * width gives up as much. A pane that fits its columns (null) has none to give.
 *
 * Where the window or the drawer cuts the pane off (`pane`: as drawn), its saved width can hold more spare, out of sight:
 * that goes too, down to the width that shows every column (`fit`, with Task at 200 px) and never below what is drawn.
 * The handle would else have to use it up first, moving nothing.
 */
export function taskDrag(drawn: number, min: number, saved: number | null, pane: number, fit: number): { from: number; saved: number | null } {
  if (saved === null) return { from: min, saved };
  const spare = clamp(drawn - min, 0, Math.min(saved - GRID_WIDTH.min, TASK_WIDTH.max - min)); // no more than either can take
  const from = min + spare;
  return { from, saved: clamp(fit, Math.max(GRID_WIDTH.min, pane - (from - TASK_WIDTH.min)), saved - spare) };
}

/** A Task width to save; the least is the default, saved as null. */
export function savedTaskWidth(width: number): number | null {
  const w = Math.round(clamp(width, TASK_WIDTH.min, TASK_WIDTH.max));
  return w === TASK_WIDTH.min ? null : w;
}
