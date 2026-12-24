// Keyboard focus for dialogs, menus and segmented controls (SPEC §10: all actions reachable by keyboard, visible focus).

/** Id of the task grid: where focus goes when the control that had it is gone, and the skip link's target. */
export const GRID_ID = 'task-grid';

/** Puts the keyboard on the task grid. */
export const focusGrid = (): void => document.getElementById(GRID_ID)?.focus({ preventScroll: true });

/** Whether keys go into this element as text or a choice: a field, not a button or the grid. */
export const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

/**
 * After a dialog closes: if focus fell to <body> (the control that opened it is gone or disabled, e.g. a menu item
 * or the Delete button once nothing is selected), put it back on that control, else on the task grid, so keyboard
 * work goes on where it was.
 */
export function restoreFocus(opener: Element | null): void {
  requestAnimationFrame(() => {
    if (document.activeElement && document.activeElement !== document.body) return; // something took it on purpose
    // <body> had focus when the dialog opened (just after a file opened, or a menu closed by a click elsewhere):
    // that is no place to go back to, so the grid takes it.
    const back = opener instanceof HTMLElement && opener !== document.body && opener.isConnected ? opener : null;
    back?.focus({ preventScroll: true });
    if (!back || document.activeElement !== back) focusGrid();
  });
}

/** The field each drawer took the focus from, while it has it. */
const leftAt = new WeakMap<EventTarget, HTMLElement>();

/**
 * Leaves a field after Enter, Esc or Ctrl+S (§7.9). In the task drawer the drawer itself takes the focus, not the page:
 * its ring shows where the keyboard is, Tab goes on from the field (tabFromField), and the shortcuts work, so Ctrl+Z
 * takes back what was just saved and Esc closes the drawer.
 */
export function leaveToSheet(field: HTMLElement): void {
  const sheet = field.closest<HTMLElement>('.sheet[tabindex]');
  if (!sheet) return field.blur();
  sheet.focus({ preventScroll: true });
  leftAt.set(sheet, field);
  const forget = () => {
    if (document.activeElement === sheet) return; // only the window lost it (a look at Excel): it comes back here
    leftAt.delete(sheet);
    sheet.removeEventListener('blur', forget);
  };
  sheet.addEventListener('blur', forget);
}

/** The controls Tab stops at inside `root`: those shown and not taken out of the Tab order (an option that is off). */
const tabStops = (root: Element): HTMLElement[] =>
  [...root.querySelectorAll<HTMLElement>('button, input, select, textarea, summary')].filter((el) => el.tabIndex >= 0 && !el.matches(':disabled') && el.checkVisibility());

/**
 * Tab / Shift+Tab on a drawer that took the focus from a field: to the control after / before that field. A date box is
 * left as a whole; the browser would go through its day, month and year again.
 */
export function tabFromField(e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'target' | 'preventDefault'> & { currentTarget: Element }): void {
  const from = e.target === e.currentTarget ? leftAt.get(e.currentTarget) : undefined;
  if (e.key !== 'Tab' || !from?.isConnected) return;
  const stops = tabStops(e.currentTarget);
  const to = stops[stops.indexOf(from) + (e.shiftKey ? -1 : 1)];
  if (!to) return;
  e.preventDefault();
  to.focus();
  if (to instanceof HTMLInputElement) to.select(); // as Tab does: the next number is typed over
}

/**
 * After row `i` of a list in `root` is removed, its button gone with it: the next row's (`buttons`) takes the focus, at the
 * end the last row's, and once no row is left `empty`, so keyboard work goes on where it was.
 */
export function focusAfterRemoval(root: HTMLElement | null, buttons: string, i: number, empty: string): void {
  requestAnimationFrame(() => {
    const left = root?.querySelectorAll<HTMLElement>(buttons);
    const next = left?.[Math.min(i, left.length - 1)] ?? root?.querySelector<HTMLElement>(empty);
    next?.focus();
  });
}

/**
 * For buttons that Enter elsewhere gives the focus to (the next row's after a removal, the project's name after a rename):
 * the same press, held down, doesn't click them too.
 */
export const ignoreHeldEnter = (e: Pick<KeyboardEvent, 'key' | 'repeat' | 'preventDefault'>): void => {
  if (e.key === 'Enter' && e.repeat) e.preventDefault();
};

/**
 * Whether an Esc keydown is an open menu's or popover's to close it: not when something nearer took it
 * (defaultPrevented), nor when a dialog opened on top of it (a shortcut pressed while it was open), whose Esc it is.
 */
export function popupTakesEscape(e: Pick<KeyboardEvent, 'key' | 'defaultPrevented'>, popup: Node | null, openDialog: Node | null): boolean {
  if (e.key !== 'Escape' || e.defaultPrevented) return false;
  return !openDialog || openDialog.contains(popup);
}

/**
 * Whether the keyboard leaves an open menu or popover for another control, by Tab or by a shortcut such as `/`: it closes
 * then, as with a click elsewhere. Not for another window or the page (no control), nor for a dialog over it, which gives the
 * focus back.
 */
export const leavesPopup = (e: { relatedTarget: EventTarget | null; currentTarget: Node }): boolean =>
  e.relatedTarget instanceof Element && !e.currentTarget.contains(e.relatedTarget) && !e.relatedTarget.closest('dialog');

/**
 * Arrow-key focus in a list of `count` items (menu, segmented control): the index ↓/→ (next), ↑/← (previous),
 * Home or End moves to from `index`, wrapping at the ends; -1 = nothing focused yet. Null for any other key.
 */
export function moveIndex(key: string, index: number, count: number): number | null {
  if (count === 0) return null;
  switch (key) {
    case 'ArrowDown':
    case 'ArrowRight':
      return index < 0 ? 0 : (index + 1) % count;
    case 'ArrowUp':
    case 'ArrowLeft':
      return index < 0 ? count - 1 : (index - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}
