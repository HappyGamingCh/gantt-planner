import type { KeyboardEvent } from 'react';
import { TASK_WIDTH } from '../../config';
import { useDragX } from '../common/useDragX';
import { GRID_ID } from '../common/focus';

const STEP = 24; // px a press of ← or → moves it, as the splitter

/** Starts a change of the Task column's width from the width on screen: that width, and what sets another. */
export type ResizeTask = (drawn: number) => { from: number; to: (width: number) => void };

/**
 * The right edge of the Task heading (SPEC §7.7), the only column that can be resized: drag it, press ← or →, or
 * double-click it (Enter) to fit the longest name shown.
 */
export function TaskResizer({ width, resize }: { width: number; resize: ResizeTask }) {
  const { dragging, start } = useDragX();
  const begin = (handle: HTMLElement) => resize(handle.parentElement!.getBoundingClientRect().width);
  const fit = (handle: HTMLElement) => {
    const width = longestName(document.getElementById(GRID_ID));
    if (width > 0) begin(handle).to(width);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return; // Alt+Shift+→ indents (§7.12)
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault(); // the grid doesn't scroll as well
      const { from, to } = begin(e.currentTarget);
      to(from + (e.key === 'ArrowLeft' ? -STEP : STEP));
    } else if (e.key === 'Enter') fit(e.currentTarget);
  };
  return (
    <div
      className={dragging ? 'task-resizer dragging' : 'task-resizer'}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the Task column"
      title="Drag to widen the Task column · double-click to fit the longest name"
      aria-valuenow={Math.round(width)}
      aria-valuetext={`${Math.round(width)} px`}
      aria-valuemin={TASK_WIDTH.min}
      aria-valuemax={TASK_WIDTH.max}
      tabIndex={0}
      onMouseDown={(e) => e.preventDefault()} // the focus stays where it was, so the keyboard carries on in the grid
      onPointerDown={(e) => {
        const { from, to } = begin(e.currentTarget);
        start(e, (dx) => to(from + dx));
      }}
      onDoubleClick={(e) => fit(e.currentTarget)}
      onKeyDown={onKeyDown}
    />
  );
}

/** The width that shows the longest name in the rows shown, with what stands beside it; 0 without rows. */
function longestName(grid: HTMLElement | null): number {
  let longest = 0;
  for (const cell of grid?.querySelectorAll<HTMLElement>('.grid-row > [data-col="task"]') ?? []) {
    const name = cell.querySelector<HTMLElement>('.task-name');
    if (!name || !cell.lastElementChild) continue;
    const content = cell.lastElementChild.getBoundingClientRect().right - cell.getBoundingClientRect().left;
    longest = Math.max(longest, content + name.scrollWidth - name.clientWidth + 10); // + 8 px padding, the 1 px freeze line, 1 px for the rounded widths
  }
  return Math.ceil(longest);
}
