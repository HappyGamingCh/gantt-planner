// Drag on the Gantt (SPEC §7.8, Plan mode only): move a root task's bar to change Planned Start, drag the right
// edge of a bar to change Planned Duration. Dates snap to working half days while the timeline shows single days,
// else to working days; an hours plan's to working hours at the Hour zoom, else to whole days. A ghost bar and a date
// tooltip follow the pointer, the chart scrolls by itself near the pane's edges; releasing makes one edit (one undo
// step), Esc cancels.
import { useCallback, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { dayOf, finishHalf, halfOf, isAfternoon, type Calendar } from '../../engine/calendar';
import { finishFrom, finishesMidday, finishSlotOf, slotEndTime, slotStartTime, startSlotOf } from '../../engine/schedule';
import type { ISODate, TaskResult } from '../../engine/types';
import { editTask, finishSetByLink } from '../../store/edit';
import type { Row } from '../../store/selectors';
import { formatDateLong, formatDays, withClock, withHalf } from '../common/format';
import type { Point } from './arrows';
import { FloatingTip } from './GanttTooltip';
import { timeX, type GanttScale } from './scale';

export type DragKind = 'move' | 'resize';

export interface Drag {
  row: Row;
  kind: DragKind;
  /** Days the pointer has moved over the chart, in steps of a day or half a day (scrolling the chart counts). */
  days: number;
  /** The drag goes by half days: the timeline shows single days. */
  halves?: boolean;
  /** Where the pointer was when the press became a drag: the tooltip starts there, then follows the pointer itself. */
  at: Point;
}

/** Pixels the pointer must travel before a press becomes a drag (a shorter one stays a click). */
const THRESHOLD = 4;
/** Auto-scroll while dragging: the zone at the pane's left and right edges, and the most it scrolls per frame (px). */
const EDGE = 24;
const MAX_STEP = 16;

/**
 * Pixels per frame to scroll a pane spanning [left, right] while dragging at x (pressed at x0): faster the deeper the
 * pointer is in the edge zone or past it, and only towards the side it has moved to.
 */
export function edgeStep(x: number, x0: number, left: number, right: number): number {
  if (x < left + EDGE && x < x0) return -Math.min(MAX_STEP, Math.ceil((left + EDGE - x) / 2));
  if (x > right - EDGE && x > x0) return Math.min(MAX_STEP, Math.ceil((x - right + EDGE) / 2));
  return 0;
}

/**
 * Days a drag has moved, to the nearest `step` (1, or 0.5 while the timeline shows single days, §7.8): the pointer's
 * travel from x0 plus the pane's scroll from left0, so scrolling the chart while dragging counts. Null while a press
 * (`started` false) is still short of a drag.
 */
export function dragDays(x: number, x0: number, scrollLeft: number, left0: number, px: number, started: boolean, step = 1): number | null {
  const dx = x - x0 + scrollLeft - left0;
  if (!started && Math.abs(dx) < THRESHOLD) return null;
  return Math.round(dx / px / step) * step || 0; // never -0
}

/**
 * Planned dates after a drag, with their half days: set only when the start is an afternoon or the finish a midday;
 * an hours plan's with their times.
 */
export interface DragDates {
  start: ISODate;
  duration: number;
  finish: ISODate;
  startPM?: true;
  finishMidday?: true;
  startTime?: number;
  finishTime?: number;
}

/**
 * Planned dates after dragging `days` days (whole or half), snapped to working halves. A resized bar keeps at least
 * one step: half a day when the drag goes by half days (`halves`) or the bar has a half, else a day.
 */
export function dragDates(r: TaskResult, kind: DragKind, days: number, cal: Calendar, halves = false): DragDates {
  if (cal.time.unit === 'Hours') return dragHours(r, kind, days, cal);
  const shift = Math.round(days * 2);
  const from = halfOf(r.plannedStart, r.plannedStartPM);
  let s = from;
  let duration = r.plannedDuration;
  if (kind === 'move') {
    s = cal.snapHalf(from + shift);
  } else {
    const least = halves || shift % 2 !== 0 || !Number.isInteger(r.plannedDuration) ? 1 : 2;
    duration = Math.max(least, cal.countHalves(from, finishHalf(r.plannedFinish, r.plannedFinishMidday) + shift)) / 2;
  }
  const f = finishFrom(s, duration, cal); // a milestone moves as a point: f = s
  return {
    start: dayOf(s),
    duration,
    finish: dayOf(f),
    ...(isAfternoon(s) ? { startPM: true as const } : {}),
    ...(finishesMidday(f, duration === 0) ? { finishMidday: true as const } : {}),
  };
}

/** dragDates in an hours plan (§5.14): `days` of H hours each, snapped to working hours; a resized bar keeps an hour. */
function dragHours(r: TaskResult, kind: DragKind, days: number, cal: Calendar): DragDates {
  const shift = Math.round(days * cal.perDay);
  const from = startSlotOf(cal, r.plannedStart, undefined, r.plannedStartTime);
  let s = from;
  let duration = r.plannedDuration;
  if (kind === 'move') s = cal.snapSlot(from + shift);
  else duration = Math.max(1, cal.countSlots(from, finishSlotOf(cal, r.plannedFinish, undefined, r.plannedFinishTime) + shift));
  const f = finishFrom(s, duration, cal); // a milestone moves as a point: f = s, at the start of its hour
  return { start: cal.dayOf(s), duration, finish: cal.dayOf(f), startTime: slotStartTime(cal, s), finishTime: duration === 0 ? slotStartTime(cal, f) : slotEndTime(cal, f) };
}

/** A task with predecessors gets its start from them: its bar doesn't move (releasing explains why). */
export const movable = (r: TaskResult) => r.links.length === 0 && !r.summary; // a major task follows its tasks (§5.12)

/** A task with an FF link gets its finish from it: its right edge doesn't drag (releasing explains why, §7.8). */
export const resizable = (r: TaskResult) => !finishSetByLink(r);

/** Whether this drag can't change the bar, and why. */
function lockOf(drag: Drag): string | null {
  if (drag.kind === 'move') return movable(drag.row.r) ? null : 'Set by predecessors — add lag to delay';
  return resizable(drag.row.r) ? null : 'Finish set by predecessors — change Duration, or add lag to delay';
}

/** The drag in progress, and the handler that starts one from a press on a bar or its right edge. */
export function useBarDrag(scale: GanttScale, cal: Calendar) {
  const [drag, setDrag] = useState<Drag | null>(null);

  // Stable between renders, so the memoised marks that call it aren't re-drawn.
  const start = useCallback(
    (e: ReactPointerEvent<SVGElement>, row: Row, kind: DragKind) => {
      if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey) return;
      // Measured over the chart, not the screen: scrolling the pane during the drag keeps the ghost under the pointer.
      const pane = e.currentTarget.closest<HTMLElement>('.pane-gantt');
      const x0 = e.clientX;
      const left0 = pane?.scrollLeft ?? 0;
      let last: Point = { x: e.clientX, y: e.clientY };
      let current: Drag | null = null;
      let frame = 0;
      // Half days only where single days are shown, an hours plan's hours only at the Hour zoom (§7.8).
      const step = scale.time ? (scale.detail === 'hour' ? 1 / scale.time.hoursPerDay : 1) : scale.detail === 'day' ? 0.5 : 1;
      const update = () => {
        const days = dragDays(last.x, x0, pane?.scrollLeft ?? 0, left0, scale.px, current !== null, step);
        if (days === null || current?.days === days) return; // the chart re-renders only when the date changes
        current = { row, kind, days, halves: step < 1, at: current?.at ?? last };
        setDrag(current);
      };
      // Near the pane's edges the chart scrolls by itself, a step per frame, until the pointer leaves the zone.
      const tick = () => {
        frame = 0;
        if (!pane || !current) return;
        const box = pane.getBoundingClientRect();
        const step = edgeStep(last.x, x0, box.left, box.left + pane.clientWidth);
        const before = pane.scrollLeft;
        if (step !== 0) pane.scrollLeft = before + step;
        if (pane.scrollLeft === before) return; // out of the zone, or at the end of the chart
        update();
        frame = requestAnimationFrame(tick);
      };
      const move = (ev: PointerEvent) => {
        last = { x: ev.clientX, y: ev.clientY };
        update();
        if (current && !frame) frame = requestAnimationFrame(tick);
      };
      const end = (apply: boolean) => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', cancel);
        window.removeEventListener('keydown', key, true);
        pane?.removeEventListener('scroll', update);
        cancelAnimationFrame(frame);
        setDrag(null);
        if (!apply || !current || current.days === 0) return;
        const dates = dragDates(row.r, kind, current.days, cal, current.halves);
        // Locked (a linked start, an FF task's finish): the edit is refused and the rule's toast says why.
        if (kind === 'move') editTask(row.task.id, 'plannedStart', { date: dates.start, afternoon: dates.startPM === true, ...(dates.startTime !== undefined ? { time: dates.startTime } : {}) });
        else if (resizable(row.r)) editTask(row.task.id, 'plannedDuration', dates.duration);
        else editTask(row.task.id, 'plannedFinish', dates.finish);
      };
      const up = () => end(true);
      const cancel = () => end(false);
      const key = (ev: KeyboardEvent) => {
        if (ev.key !== 'Escape') return;
        ev.preventDefault();
        ev.stopPropagation(); // Esc ends the drag only, it doesn't also close the drawer
        end(false);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', cancel);
      window.addEventListener('keydown', key, true);
      pane?.addEventListener('scroll', update);
    },
    [scale, cal],
  );

  return { drag, start };
}

/** Where the bar would go, drawn over the chart. */
export function DragGhost({ drag, top, rowHeight, scale, cal }: { drag: Drag; top: number; rowHeight: number; scale: GanttScale; cal: Calendar }) {
  const { r } = drag.row;
  if (lockOf(drag) !== null) return null;
  const { start, finish, startPM, finishMidday, startTime, finishTime } = dragDates(r, drag.kind, drag.days, cal, drag.halves);
  const mid = top + rowHeight / 2;
  const hours = scale.time && startTime !== undefined && finishTime !== undefined; // at their times (§5.14)
  if (r.plannedDuration === 0) {
    const cx = hours ? timeX(scale, finish, finishTime) : scale.x(start) + scale.px / 2;
    return <path className="drag-ghost" d={`M${cx},${mid - 7} L${cx + 7},${mid} L${cx},${mid + 7} L${cx - 7},${mid} Z`} />;
  }
  const x0 = hours ? timeX(scale, start, startTime) : scale.x(start) + (startPM ? scale.px / 2 : 0);
  const x1 = hours ? timeX(scale, finish, finishTime) : scale.x(finish) + (finishMidday ? scale.px / 2 : scale.px);
  return <rect className="drag-ghost" x={x0} y={mid - 8} width={Math.max(2, x1 - x0)} height={16} rx={4} />;
}

/** Dates under the pointer while dragging. */
export function DragTip({ drag, cal }: { drag: Drag; cal: Calendar }) {
  const { r } = drag.row;
  const locked = lockOf(drag);
  const { start, finish, duration, startPM, finishMidday, startTime, finishTime } = dragDates(r, drag.kind, drag.days, cal, drag.halves);
  const from = startTime !== undefined ? withClock(formatDateLong(start), startTime) : withHalf(formatDateLong(start), startPM, 'afternoon');
  const to = finishTime !== undefined ? withClock(formatDateLong(finish), finishTime) : withHalf(formatDateLong(finish), finishMidday, 'midday');
  return (
    <FloatingTip at={drag.at} className="gantt-tip drag-tip" role="status">
      {locked !== null ? (
        locked
      ) : (
        <>
          <strong>{duration === 0 || (start === finish && !startPM && !finishMidday && startTime === undefined) ? from : `${from} → ${to}`}</strong>
          <span className="tip-sub">{duration === 0 ? 'Milestone' : formatDays(duration, startTime !== undefined ? 'h' : 'd')}</span>
        </>
      )}
    </FloatingTip>
  );
}
