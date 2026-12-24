import { useState, type PointerEvent } from 'react';

/**
 * Dragging an edge sideways: the splitter (SPEC §7.3) and the Task column's edge (§7.7). `start` on pointer down:
 * `onMove` gets the distance from there until the button is released, wherever the pointer is by then.
 */
export function useDragX(): { dragging: boolean; start: (e: PointerEvent<HTMLElement>, onMove: (dx: number) => void) => void } {
  const [dragging, setDragging] = useState(false);
  const start = (e: PointerEvent<HTMLElement>, onMove: (dx: number) => void) => {
    if (e.button !== 0) return;
    e.preventDefault(); // no text selection while dragging
    const startX = e.clientX;
    // Captured: the cursor and colour hold however fast the pointer moves, and a release anywhere ends the drag.
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // the pointer is already gone; the window listeners still end the drag
    }
    setDragging(true);
    const move = (ev: globalThis.PointerEvent) => onMove(ev.clientX - startX);
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      setDragging(false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  return { dragging, start };
}
