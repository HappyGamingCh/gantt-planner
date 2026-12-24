import { useEffect, useState } from 'react';
import { dismissToast, useStore, type Toast } from '../../store/store';
import { restoreFocus } from './focus';

/**
 * How long a toast stays (SPEC §7.11): 4 s, and longer for one that takes longer to read (a paste says what it changed),
 * at most 12 s. The time starts again when the pointer or focus leaves it.
 */
export const toastMs = (message: string): number => Math.min(12_000, 4000 + 50 * Math.max(0, message.length - 60));

/**
 * What keeps a toast up, by toast id: the pointer on it, focus in it. Each is let go on its own, so a pointer passing
 * over and off the toast can't start the timer while the keyboard is on its Undo or Review.
 */
export interface ToastHolds {
  hover: number | null;
  focus: number | null;
}

export const toastHeld = (holds: ToastHolds, id: number): boolean => holds.hover === id || holds.focus === id;

/**
 * Shows the current toast (SPEC §7.11), longer while it is hovered or focused, so Undo or Review can't vanish
 * under the cursor; Esc on it dismisses it. The polite live region is always on the page and the toast is keyed by
 * id, so screen readers announce every message, the same one twice included. An open dialog lies over the whole page, so
 * it has a region of its own (`inDialog`) and the page's is empty meanwhile: the words alone, since Undo and Review act on
 * the page behind it.
 */
export function ToastHost({ inDialog = false }: { inDialog?: boolean }) {
  const toast = useStore((s) => ((s.dialog !== null) === inDialog ? s.toast : null));
  const [holds, setHolds] = useState<ToastHolds>({ hover: null, focus: null });
  const held = toast !== null && toastHeld(holds, toast.id); // tied to this toast: it can't stay stuck when the toast goes
  useEffect(() => {
    if (!toast || held) return;
    const timer = setTimeout(dismissToast, toastMs(toast.message));
    return () => clearTimeout(timer);
  }, [toast, held]);
  return (
    <div className="toast-region" role="status" aria-live="polite" aria-atomic="true">
      {toast && <ToastView key={toast.id} toast={inDialog ? { ...toast, action: undefined } : toast} onHold={(by, on) => setHolds((h) => ({ ...h, [by]: on ? toast.id : null }))} />}
    </div>
  );
}

export function ToastView({ toast, onHold }: { toast: Toast; onHold: (by: keyof ToastHolds, on: boolean) => void }) {
  const { message, action } = toast;
  return (
    <div
      className="toast"
      onMouseDown={(e) => {
        if (!(e.target as Element).closest('button')) e.preventDefault(); // its words can't take the keyboard: it stays where it is
      }}
      onMouseEnter={() => onHold('hover', true)}
      onMouseLeave={() => onHold('hover', false)}
      onFocus={() => onHold('focus', true)}
      onBlur={(e) => {
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) onHold('focus', false);
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault(); // the window Esc must not also close the drawer
        dismissToast();
        restoreFocus(null);
      }}
    >
      <span>{message}</span>
      {action && (
        <button
          type="button"
          className="btn-link"
          onClick={() => {
            dismissToast();
            action.run();
            restoreFocus(null); // the button is gone: keep the keyboard on the grid
          }}
        >
          {action.label}
        </button>
      )}
    </div>
  );
}
