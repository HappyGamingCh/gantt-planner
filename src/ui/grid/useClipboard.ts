// Ctrl+C, Ctrl+X and Ctrl+V on the grid (SPEC §7.15), through the page's copy, cut and paste events: they carry the
// clipboard without a permission prompt and work from file://. What is copied: copy.ts; what a paste does: store/paste.ts.
import { useEffect, useRef } from 'react';
import type { Project } from '../../engine/types';
import { isOneValue, pasteText } from '../../store/paste';
import { select, setCopied, showToast, useStore, type State } from '../../store/store';
import { focusGrid, GRID_ID, isTyping } from '../common/focus';
import { finishEdit } from '../common/windowEvents';
import type { Column } from './columns';
import { copyOf } from './copy';
import type { GridCell } from './gridKeys';

/** What has the keyboard, for the keys: a text field, the drawer or Issues panel, an open menu, an open cell editor. */
export interface KeyboardAt {
  field: boolean;
  sheet: boolean;
  menu: boolean;
  editing: boolean;
}

/** Whether the grid takes the keys: in the main view with nothing open over it and the keyboard nowhere else (§7.15). */
export const clipboardFree = (s: Pick<State, 'plan' | 'view' | 'dialog' | 'busy'>, at: KeyboardAt): boolean =>
  s.plan !== null && s.view === 'main' && s.dialog === null && s.busy !== 'opening' && !at.field && !at.sheet && !at.menu && !at.editing;

interface GridNow {
  active: GridCell | null;
  columns: readonly Column[];
  mode: Project['mode'];
  editing: boolean;
}

export function useClipboard(grid: GridNow): void {
  const now = useRef(grid);
  now.current = grid;
  useEffect(() => {
    const focused = () => (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const free = () =>
      clipboardFree(useStore.getState(), {
        field: isTyping(focused()),
        sheet: focused()?.closest('.sheet') != null,
        menu: document.querySelector('.menu-list') !== null,
        editing: now.current.editing,
      });
    const labelOf = (key: GridCell['col']) => now.current.columns.find((c) => c.key === key)?.header(now.current.mode) ?? '';

    const onCopy = (e: ClipboardEvent) => {
      if (!free() || !e.clipboardData) return;
      // Text selected on the page is copied as usual, unless the keyboard is on the grid.
      if (!focused()?.closest(`#${GRID_ID}`) && String(getSelection()) !== '') return;
      const { active } = now.current;
      const copy = copyOf(useStore.getState(), active, active ? labelOf(active.col) : '');
      if (!copy) return;
      e.preventDefault();
      e.clipboardData.setData('text/plain', copy.text);
      setCopied(copy.copied);
      showToast(e.type === 'cut' ? copy.cutMessage : copy.message);
    };

    const onPaste = (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData('text/plain') ?? '';
      const name = focused()?.dataset.taskName;
      if (name !== undefined && !isOneValue(text)) {
        // In a task's name box (as after + Add task) a list or a table is meant for the plan: the box saves what was typed.
        e.preventDefault();
        finishEdit();
        focusGrid(); // the box is gone: the arrow keys go on from the pasted tasks
        select(Number(name));
        return pasteText(text, { id: Number(name), column: 'task', label: labelOf('task') });
      }
      if (!free()) return;
      e.preventDefault();
      const { active } = now.current;
      pasteText(text, active && { id: active.id, column: active.col, label: labelOf(active.col) });
    };

    document.addEventListener('copy', onCopy);
    document.addEventListener('cut', onCopy);
    document.addEventListener('paste', onPaste);
    return () => {
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('cut', onCopy);
      document.removeEventListener('paste', onPaste);
    };
  }, []);
}
