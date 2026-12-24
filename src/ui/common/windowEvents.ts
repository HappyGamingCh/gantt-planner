// Window-level behaviour: keyboard shortcuts (SPEC §7.12), what the browser does to fields, the focus and double clicks on
// its own (§7.7, §7.12, §10), drop-to-open (§3.5), unsaved guard (§7.11).
import { useEffect, useState } from 'react';
import { addTask, deleteSelected, linkSelected, moveSelected } from '../../store/edit';
import { openDropped, openPicked, save, saveAs } from '../../store/files';
import { indentSelected, outdentSelected, setCollapsedOf } from '../../store/outline';
import { closeDrawer, closePanel, closeView, openDrawer, openPrint, useStore, type Dialog } from '../../store/store';
import { redo, undo } from '../../store/undo';
import { flushPendingEdit } from '../grid/pendingEdit';
import { focusGrid, isTyping, leaveToSheet, restoreFocus } from './focus';

/**
 * Finishes an edit in progress before a shortcut or a paste acts on the plan: inline editors and drawer fields save
 * when they lose focus, the grid's popover editors (Assigned, Progress) when flushed.
 */
export function finishEdit(): void {
  const field = document.activeElement;
  if (isTyping(field)) {
    leaveToSheet(field as HTMLElement);
    restoreFocus(field); // one that stays on the page (the search box, the status date) keeps the keyboard; an editor is gone by then
  }
  flushPendingEdit();
}

export type ShortcutKey = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey'>;

/**
 * The key a shortcut matches, lower case. With Ctrl, a non-Latin layout reports its own character (Thai: Ctrl+S
 * arrives as 'ห', Ctrl+Shift+Z as '('), so a letter key falls back to its physical position, as in Excel and the
 * browser. AltGr (Ctrl+Alt) keeps the character it types; `/` and `?` always match the character typed.
 */
export function shortcutKey(e: ShortcutKey): string {
  const key = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !/^[a-z]$/.test(key) && /^Key[A-Z]$/.test(e.code)) return e.code.slice(3).toLowerCase();
  return key;
}

/** Dialogs Ctrl+S / Ctrl+O may act over: file problems (Save retries) and help, where nothing typed can be lost. */
const FILE_SHORTCUTS_OK: ReadonlySet<Dialog['kind']> = new Set<Dialog['kind']>(['conflict', 'failed', 'missing', 'unreadable', 'buildFailed', 'denied', 'splits', 'shortcuts', 'about', 'error']);

/** Ctrl+S / Ctrl+Shift+S / Ctrl+O never close a form or a confirmation and drop what it holds (a new dialog is safe). */
export const fileShortcutsAllowed = (dialog: Dialog | null): boolean => !dialog || FILE_SHORTCUTS_OK.has(dialog.kind);

/**
 * §7.12: Ctrl+S / Ctrl+Shift+S / Ctrl+O, Ctrl+P (Print Gantt), undo and redo, Ctrl+Enter, Delete, Alt+↑/↓, Alt+Shift+←/→ (Outdent / Indent),
 * Alt+Shift+−/= (collapse / expand), Ctrl+L, Shift+F2, /, Esc, ?.
 */
export function useShortcuts(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { plan, dialog, drawerId, panel, view, selection } = useStore.getState();
      const ctrl = e.ctrlKey || e.metaKey;
      const key = shortcutKey(e);
      const run = (action: () => void) => {
        e.preventDefault();
        action();
      };
      // Held down, a shortcut acts once. The file shortcuts, wherever the focus is: each further Ctrl+S would be another download (§3.5),
      // and Ctrl+P the browser's print dialog in the view that the first one opened.
      if (e.repeat && ctrl && !e.altKey && ['s', 'o', 'p'].includes(key)) return e.preventDefault();
      // The browser's own Save page / Open file never shows; over a form or confirmation the keys do nothing.
      if (ctrl && !e.altKey && key === 's') {
        return run(() => {
          if (!plan || !fileShortcutsAllowed(dialog)) return;
          finishEdit();
          void (e.shiftKey ? saveAs() : save());
        });
      }
      if (ctrl && !e.altKey && !e.shiftKey && key === 'o') {
        return run(() => {
          if (!fileShortcutsAllowed(dialog)) return;
          finishEdit(); // so the unsaved-changes guard sees the edit
          openPicked();
        });
      }
      // Print Gantt (§9.4) in place of the browser printing the main view; the report and Print Gantt pages print
      // with the browser's own Ctrl+P, but not a dialog that is open over them.
      if (ctrl && !e.altKey && !e.shiftKey && key === 'p' && plan && (view === 'main' || dialog)) {
        return run(() => {
          if (dialog) return;
          finishEdit();
          openPrint();
        });
      }
      // A field's keys are its own; the drawer's Assigned box leaves undo and redo to the plan while it has no text (data-undo).
      const typing = isTyping(e.target) && !(ctrl && (key === 'z' || key === 'y') && (e.target as HTMLElement).getAttribute('data-undo') === 'plan');
      // A key the grid or an editor already used (typing, Delete clearing a cell) is not a shortcut too.
      if (e.defaultPrevented || !plan || dialog || typing) return;
      if (view !== 'main') {
        if (key === 'escape') run(closeView);
        return;
      }
      // Held down, these act once too: one delete, though the row in its place is selected after it, one task added, one round of
      // links, and one paste, which is the browser's own answer to the key.
      if (e.repeat && (key === 'delete' || (ctrl && ['enter', 'l', 'v'].includes(key)))) return e.preventDefault();
      if (ctrl && key === 'z') return run(e.shiftKey ? redo : undo);
      if (ctrl && key === 'y') return run(redo);
      if (ctrl && key === 'enter') return run(addTask);
      if (ctrl && key === 'l') return run(linkSelected);
      if (ctrl && !e.altKey && key === 'delete') return run(deleteSelected);
      if (e.altKey && e.shiftKey && (key === 'arrowleft' || key === 'arrowright')) return run(key === 'arrowright' ? indentSelected : outdentSelected);
      // By the physical key, as Shift turns − and = into _ and + on most layouts.
      const fold = e.code === 'Minus' || e.code === 'NumpadSubtract' ? true : e.code === 'Equal' || e.code === 'NumpadAdd' ? false : undefined;
      if (e.altKey && e.shiftKey && fold !== undefined) {
        const id = selection.at(-1);
        return id === undefined ? undefined : run(() => setCollapsedOf(id, fold));
      }
      if (e.altKey && (key === 'arrowup' || key === 'arrowdown')) return run(() => moveSelected(key === 'arrowup' ? -1 : 1));
      if (ctrl || e.altKey) return;
      if (key === 'delete') return run(deleteSelected);
      if (key === 'f2' && e.shiftKey) {
        const id = selection.at(-1);
        return id === undefined ? undefined : run(() => openDrawer(id, { focus: true }));
      }
      if (key === '/') return run(() => document.getElementById('task-search')?.focus());
      if (key === '?') return run(() => useStore.setState({ dialog: { kind: 'shortcuts' } }));
      if (key === 'escape' && (drawerId !== null || panel)) return run(drawerId !== null ? closeDrawer : closePanel);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/**
 * What the browser does to a field that nobody asked for. A look at another window (Alt+Tab to Excel) sends it the events of
 * leaving it and of coming back: they go no further, so nothing half typed is saved, and it is typed on where it was (§7.7,
 * §7.9). And Ctrl+Z takes back the last typing in the whole page: it does so in the field that has the keyboard only (§7.12).
 */
export function useFields(): void {
  useEffect(() => {
    let away: EventTarget | null = null;
    const onFocusOut = (e: FocusEvent) => {
      if (document.activeElement !== e.target) return; // left for another control, or for the page
      away = e.target;
      e.stopPropagation();
    };
    const onFocusIn = (e: FocusEvent) => {
      if (e.target === away) e.stopPropagation();
      away = null;
    };
    const onBeforeInput = (e: InputEvent) => {
      if (e.inputType.startsWith('history') && e.target !== document.activeElement) e.preventDefault();
    };
    window.addEventListener('focusout', onFocusOut, true);
    window.addEventListener('focusin', onFocusIn, true);
    window.addEventListener('beforeinput', onBeforeInput, true);
    return () => {
      window.removeEventListener('focusout', onFocusOut, true);
      window.removeEventListener('focusin', onFocusIn, true);
      window.removeEventListener('beforeinput', onBeforeInput, true);
    };
  }, []);
}

/**
 * A control that a key or a finished save takes away while it has the keyboard, or switches off (the × of a link that Ctrl+Z
 * takes back, the badge of the last problem, a toast's Undo), hands it on: to the drawer or the Issues panel it was in, else
 * to the grid (§10). The browser leaves it on the page, where the arrow keys do nothing.
 */
export function useKeyboardKept(): void {
  useEffect(() => {
    let at: Element | null = null; // the control of the main view, or of a toast, that has the keyboard
    let sheet: Element | null = null; // the drawer or panel it is in
    const gone = () => at !== null && (!at.isConnected || at.matches(':disabled'));
    const onFocusIn = (e: FocusEvent) => {
      at = e.target instanceof HTMLElement && e.target.closest('.main, .toast') ? e.target : null;
      sheet = at?.closest('.sheet') ?? null;
    };
    // The browser says so before it takes the control away: whether it was left on purpose, by a click on the page too, shows
    // only when it is still there afterwards.
    const onFocusOut = () =>
      queueMicrotask(() => {
        if (!gone() && document.activeElement !== at) at = null;
      });
    const look = () => {
      if (!gone() || document.activeElement !== document.body) return;
      at = null;
      const home = sheet?.isConnected ? (sheet.matches('[tabindex]') ? sheet : sheet.querySelector('[role="tab"][aria-selected="true"]')) : null;
      if (home instanceof HTMLElement) home.focus({ preventScroll: true });
      else focusGrid();
    };
    window.addEventListener('focusin', onFocusIn, true);
    window.addEventListener('focusout', onFocusOut, true);
    // Two frames on: the change is drawn by then, and Chrome has taken the focus off a button that was switched off.
    const stop = useStore.subscribe(() => requestAnimationFrame(() => requestAnimationFrame(look)));
    return () => {
      window.removeEventListener('focusin', onFocusIn, true);
      window.removeEventListener('focusout', onFocusOut, true);
      stop();
    };
  }, []);
}

/** What a press is on: the whole control (a box with its label), cell or row, whose text or icon the first click may draw anew. */
const pressed = (el: Element): Element => el.closest('label') ?? el.closest('button, a, summary, input, select, textarea, [role="gridcell"], [role="separator"], [data-row]') ?? el;

/**
 * The second click of a double-click is for the control the first one was on (§7.6). Where that is gone by then, its row
 * removed, or a dialog or another view over it, what stands at the place gets neither the click nor the focus: not the next
 * row's ×, the next problem's fix, the print button under Report or the project's name under Back.
 */
export function useDoubleClicks(): void {
  useEffect(() => {
    let first: Element | null = null;
    const on = (e: MouseEvent) => {
      if (!(e.target instanceof Element)) return;
      if (e.detail <= 1) return void (first = pressed(e.target)); // by its click too: a drag handle's press is no mousedown
      if (!first || first.contains(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const types = ['mousedown', 'mouseup', 'click', 'dblclick'] as const;
    for (const type of types) window.addEventListener(type, on, true);
    return () => {
      for (const type of types) window.removeEventListener(type, on, true);
    };
  }, []);
}

/** The browser asks before leaving while there are unsaved changes. */
export function useUnsavedGuard(): void {
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (useStore.getState().dirty) e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);
}

/** Opens a file dropped anywhere on the window; true while files are dragged over it. */
export function useDropToOpen(): boolean {
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    // As Ctrl+O: an open form or confirmation keeps what it holds; the browser must not open the file instead.
    const allowed = () => fileShortcutsAllowed(useStore.getState().dialog);
    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      setDragging(allowed());
    };
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = allowed() ? 'copy' : 'none';
    };
    const onLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      if (!allowed()) return;
      finishEdit(); // so the unsaved-changes guard sees the edit
      openDropped(e.dataTransfer!);
    };
    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, []);
  return dragging;
}
