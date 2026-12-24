// The grid in the main view (SPEC §7.3, §7.6, §7.7, §7.12): what keys, the mouse and a finger do to the active cell, its
// editor, the rows and the two panes. Mounted in the fake DOM (fakeDom.ts), with what these tests need of a browser added
// below: its selectors for a cell, the window's listeners, and panes with a width.
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GRID_WIDTH, ROW_HEIGHTS, SHEET_ROOM, TIMELINE_HEIGHT } from '../../src/config';
import { computePlan } from '../../src/engine/compute';
import type { Plan, Project, Task } from '../../src/engine/types';
import { editTask, moveSelected } from '../../src/store/edit';
import { CLOSED, NO_FILTERS, setFilters, useStore } from '../../src/store/store';
import { undo } from '../../src/store/undo';
import { flushPendingEdit } from '../../src/ui/grid/pendingEdit';
import { makeProject, makeTask } from '../engine/helpers';
import { FakeElement, findAll, fire, hasClass, installFakeDom, setText, type FakeDocument } from './fakeDom';
import { rule } from './mount';

const cast = <T,>(value: unknown) => value as T;
const state = () => useStore.getState();
const ids = () => state().plan!.tasks.map((t) => t.id);

/** 1 Pumps › 2 Drain, 3 Seal · 4 Leak test (after 2 and 3) · 5 Paint. */
const plan = (project: Partial<Project> = {}, leakTest: Partial<Task> = {}): Plan => ({
  project: makeProject({ mode: 'Plan', ...project }),
  tasks: [
    makeTask(1, { name: 'Pumps', level: 1 }),
    makeTask(2, { name: 'Drain', level: 2, plannedDuration: 2 }),
    makeTask(3, { name: 'Seal', level: 2, plannedDuration: 2 }),
    makeTask(4, { name: 'Leak test', level: 1, plannedDuration: 2, assigned: ['Crew A', 'Crew B'], predecessorsText: '2,3', remarks: 'dry', ...leakTest }),
    makeTask(5, { name: 'Paint', level: 1, plannedDuration: 2 }),
  ],
  resources: [],
  holidays: [],
});
const load = (p: Plan) =>
  useStore.setState((s) => ({
    ...CLOSED,
    session: s.session + 1,
    plan: p,
    result: computePlan(p),
    cleanPlan: p,
    dirty: false,
    toast: null,
    selection: [],
    anchor: null,
    collapsed: [],
    filters: NO_FILTERS,
    drawerId: null,
    panel: null,
    gridWidth: { Plan: null, Track: null },
    taskWidth: null,
    columns: { Plan: ['assigned', 'duration', 'start', 'finish', 'predecessors', 'remarks'], Track: ['assigned', 'progress', 'actualStart', 'remarks'] },
  }));

let doc: FakeDocument;
let act: typeof import('react').act;
let root: { render: (element: unknown) => void; unmount: () => void };
const onWindow = new Map<string, Set<(event: object) => void>>();
const observers: (() => void)[] = [];

const all = (test: (el: FakeElement) => boolean) => findAll(doc.body, test);
const first = (className: string) => all(hasClass(className))[0]!;
const labelled = (label: string) => all((el) => el.getAttribute('aria-label') === label)[0]!;
const cell = (id: number, col: string) => all((el) => el.getAttribute('data-col') === col && el.parentNode?.getAttribute('data-row') === String(id))[0]!;
const row = (id: number) => all((el) => el.classList.contains('grid-row') && el.getAttribute('data-row') === String(id))[0]!;
const grid = () => doc.getElementById('task-grid')!;
const activeCells = () => all(hasClass('cell-active')).map((el) => `${el.parentNode?.getAttribute('data-row')} ${el.getAttribute('data-col')}`);
/** The open editor's box. */
const box = () => all((el) => ['INPUT', 'TEXTAREA'].includes(el.nodeName) && (el.classList.contains('cell-input') || ['Add assignee', 'Progress (%)'].includes(el.getAttribute('aria-label') ?? '')))[0]!;

/** An event on an element, or (`tell`) on the window. */
async function send(el: FakeElement, type: string, init: object = {}): Promise<ReturnType<typeof fire>> {
  let event: ReturnType<typeof fire> | undefined;
  await act(async () => void (event = fire(el, type, init)));
  return event!;
}
const tell = (type: string, init: object = {}) =>
  act(async () => [...(onWindow.get(type) ?? [])].forEach((fn) => fn({ type, defaultPrevented: false, preventDefault: () => {}, stopPropagation: () => {}, ...init })));
const key = (name: string, el = grid(), init: object = {}) => send(el, 'keydown', { key: name, ...init });
/** Clicks a cell, then F2. */
async function edit(id: number, col: string): Promise<FakeElement> {
  await send(cell(id, col), 'click');
  await key('F2');
  return box();
}
/** Time for what the browser does a moment later: a frame, a timeout. */
const settle = (ms = 0) => act(async () => void (await new Promise((done) => setTimeout(done, ms))));

/** Selectors the fake DOM has none for: the grid looks up its rows and cells and the other pane, a press asks what it is on. */
function selectors(): void {
  type Finder = { querySelector: (s: string) => FakeElement | null };
  cast<Finder>(grid()).querySelector = (s) => {
    const m = /\[data-row="(\d+)"\](?: \[data-col="(\w+)"\])?$/.exec(s);
    return (m && (m[2] ? cell(Number(m[1]), m[2]) : row(Number(m[1])))) ?? null;
  };
  cast<Finder>(first('workspace')).querySelector = (s) => (s === '.pane-gantt' ? first('pane-gantt') : null);
  cast<{ closest: (s: string) => FakeElement | null }>(FakeElement.prototype).closest = function (this: FakeElement, s: string) {
    const wanted = s.split(',').map((part) => part.trim());
    for (let el: FakeElement | null = this; el; el = el.parentNode)
      if (wanted.some((w) => (w.startsWith('.') ? el!.classList.contains(w.slice(1)) : w.startsWith('[') ? el!.hasAttribute(w.slice(1, -1)) : el!.localName === w))) return el;
    return null;
  };
}

beforeAll(async () => {
  doc = installFakeDom();
  cast<{ oninput: null }>(doc).oninput = null; // react-dom looks for it when it loads: without it, it takes this for an old browser
  Object.defineProperty(FakeElement.prototype, 'classList', {
    configurable: true,
    get(this: FakeElement) {
      const names = () => this.className.split(/\s+/).filter(Boolean);
      const toggle = (name: string, on: boolean) => this.setAttribute('class', [...names().filter((n) => n !== name), ...(on ? [name] : [])].join(' '));
      return { contains: (name: string) => names().includes(name), add: (name: string) => toggle(name, true), remove: (name: string) => toggle(name, false), toggle };
    },
  });
  Object.assign(window, {
    setTimeout,
    clearTimeout,
    addEventListener: (type: string, fn: (event: object) => void) => void (onWindow.get(type) ?? onWindow.set(type, new Set()).get(type)!).add(fn),
    removeEventListener: (type: string, fn: (event: object) => void) => void onWindow.get(type)?.delete(fn),
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(update: () => void) {
        observers.push(update);
      }
      observe() {}
      disconnect() {}
    },
  );
  Object.assign(FakeElement.prototype, { setSelectionRange: () => {}, validity: { badInput: false } });
  // React looks at an input's type before it reports a change.
  Object.defineProperty(FakeElement.prototype, 'type', {
    get(this: FakeElement) {
      return this.getAttribute('type') ?? 'text';
    },
  });
  vi.spyOn(console, 'error').mockImplementation(() => {}); // React's dev warnings about the fake DOM
  // Imported once the fake DOM is in place: react-dom checks for a DOM when it loads.
  ({ act } = await import('react'));
  const { createRoot } = await import('react-dom/client');
  const { MainView } = await import('../../src/ui/main/MainView');
  const { useShortcuts } = await import('../../src/ui/common/windowEvents');
  const App = () => {
    useShortcuts();
    return createElement(MainView);
  };
  root = cast(createRoot(doc.body.appendChild(doc.createElement('div')) as unknown as HTMLElement));
  load(plan());
  await act(async () => root.render(createElement(App)));
});
beforeEach(async () => {
  await act(async () => load(plan()));
  selectors(); // another plan is another grid
});
afterAll(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('typing on a cell — §7.7', () => {
  it('a digit on a date cell goes on into the date box; the grid takes every other key', async () => {
    await send(cell(5, 'start'), 'click');
    expect((await key('1')).defaultPrevented).toBe(false); // the box has the focus by now: the browser types the digit there
    expect(box().getAttribute('type')).toBe('date');
    await key('Escape', box());
    expect((await key('x')).defaultPrevented).toBe(true);
    await key('Escape', box());
    await send(cell(5, 'duration'), 'click');
    expect((await key('1')).defaultPrevented).toBe(true); // a text box starts with it
    expect(box().value).toBe('1');
  });

  it('a remark keeps the order it is typed in: the caret goes behind the first character, then the box gets the focus', async () => {
    const caret = vi.spyOn(cast<{ setSelectionRange: (from: number, to: number) => void }>(FakeElement.prototype), 'setSelectionRange');
    const focus = vi.spyOn(FakeElement.prototype, 'focus');
    await send(cell(4, 'remarks'), 'click');
    await key('h');
    expect(box().nodeName).toBe('TEXTAREA');
    expect(caret).toHaveBeenLastCalledWith(1, 1);
    // The browser scrolls a long text to its caret when the box gets the focus, so the caret must be there first.
    expect(caret.mock.invocationCallOrder.at(-1)!).toBeLessThan(focus.mock.invocationCallOrder.at(-1)!);
    await key('Escape', box());
    await edit(4, 'remarks');
    expect(caret).toHaveBeenLastCalledWith(3, 3);
    caret.mockRestore();
    focus.mockRestore();
  });

  it('the wheel scrolls a remark longer than its box, and the rows once its text is at the end', async () => {
    const remark = await edit(4, 'remarks');
    Object.assign(remark, { scrollTop: 0, clientHeight: 126, scrollHeight: 270 });
    const wheel = async (deltaY: number) => {
      first('pane-gantt').scrollTop = 300;
      let kept = false;
      await send(remark, 'wheel', { deltaY, deltaX: 0, stopPropagation: () => void (kept = true) });
      return kept;
    };
    expect([await wheel(100), await wheel(-100)]).toEqual([true, false]);
    remark.scrollTop = 144;
    expect([await wheel(100), await wheel(-100)]).toEqual([false, true]);
  });
});

describe('leaving an editor — §7.7, §8', () => {
  it('links and names left as the cell shows them are no edit, however the file spells them', async () => {
    await act(async () => load(plan({}, { assigned: ['Crew A', 'Crew A', 'crew a'] })));
    selectors();
    for (const col of ['predecessors', 'assigned']) {
      await key('Enter', await edit(4, col));
      await edit(4, col);
      await act(async () => flushPendingEdit()); // Ctrl+S with a popover open
      if (all(hasClass('cell-editing')).length > 0) await send(box(), 'focusout');
      expect([state().undo.length, state().dirty], col).toEqual([0, false]);
    }
    expect(state().plan!.tasks[3]).toMatchObject({ predecessorsText: '2,3', assigned: ['Crew A', 'Crew A', 'crew a'] });
  });

  it('a cell that must have a value says why it keeps the old one; Esc says nothing', async () => {
    const blank = {
      task: "Task name can't be blank — press Ctrl+Delete to delete the task.",
      duration: "Duration can't be empty — 0 makes a milestone",
      finish: "Finish can't be blank — change the duration instead",
    };
    for (const [col, message] of Object.entries(blank))
      for (const leave of ['Enter', 'Tab', 'focusout', 'Escape']) {
        await act(async () => useStore.setState({ toast: null }));
        const input = await edit(5, col);
        setText(input, '');
        await send(input, 'input');
        await (leave === 'focusout' ? send(input, 'focusout') : key(leave, input));
        expect(all(hasClass('cell-editing')).length, `${col} ${leave}`).toBe(0);
        expect(state().toast?.message, `${col} ${leave}`).toBe(leave === 'Escape' ? undefined : message);
      }
    expect(state().plan!.tasks[4]).toMatchObject({ name: 'Paint', plannedDuration: 2 });
    expect(state().undo).toHaveLength(0);
  });

  it('a percent that can’t be saved says so as well, and the focus is left to the click that ended the edit', async () => {
    await act(async () => load(plan({ mode: 'Track' })));
    selectors();
    const input = await edit(5, 'progress');
    setText(input, '150');
    await send(input, 'input');
    const focus = vi.spyOn(grid(), 'focus');
    await act(async () => {
      flushPendingEdit(); // Ctrl+S, or a press outside the popover
      expect(focus).not.toHaveBeenCalled(); // the browser would take it to where the click lands, the page
    });
    expect(state().toast?.message).toBe('Enter a percent from 0 to 100 — the cell was not changed.');
    await settle();
    expect(focus).toHaveBeenCalled(); // it went nowhere: back to the grid
    expect(state().undo).toHaveLength(0);
  });

  it('a duration the app made up becomes the user’s when it is typed, or taken with Enter — §4.8, §5.11', async () => {
    const madeUp = () => act(async () => load(plan({}, { predecessorsText: '', plannedDuration: 1, durationMadeUp: true, unparsed: ['plannedDuration'] })));
    const leakTest = () => state().plan!.tasks[3]!;
    for (const col of ['duration', 'finish']) {
      await madeUp();
      selectors();
      await key('Tab', await edit(4, col)); // only looked at
      await key('Enter', await edit(4, col), { repeat: true }); // held down to go through the rows
      expect([leakTest().durationMadeUp, state().undo.length], col).toEqual([true, 0]);
      await key('Enter', await edit(4, col));
      expect([leakTest().plannedDuration, leakTest().durationMadeUp, leakTest().unparsed, state().undo.length], col).toEqual([1, undefined, undefined, 1]);
    }
    await madeUp();
    selectors();
    await send(await edit(4, 'duration'), 'input'); // "1" typed over the "1" shown
    await key('Tab', box());
    expect([leakTest().durationMadeUp, state().undo.length]).toEqual([undefined, 1]);
    await madeUp();
    selectors();
    await send(cell(4, 'finish'), 'click');
    await key('x'); // only opens the date box
    await key('Tab', box());
    expect([leakTest().durationMadeUp, state().undo.length]).toEqual([true, 0]);
    await key('5', await edit(4, 'finish')); // a day typed over itself: the browser sends no input event
    await key('Tab', box());
    expect([leakTest().durationMadeUp, state().undo.length]).toEqual([undefined, 1]);
    await key('Enter', await edit(4, 'duration')); // the user's own by now: nothing to save
    expect(state().undo).toHaveLength(1);
  });

  it('a finish at midday that the app made up is taken as it stands, not as the end of that day — §5.1', async () => {
    await act(async () => load(plan({}, { predecessorsText: '2', plannedDuration: 1, durationMadeUp: true, unparsed: ['plannedDuration'] })));
    await act(async () => editTask(2, 'plannedDuration', 0.5)); // the leak test starts in the afternoon
    selectors();
    expect(state().result!.tasks[3]).toMatchObject({ plannedStartPM: true, plannedFinishMidday: true });
    await key('Enter', await edit(4, 'finish'));
    expect(state().plan!.tasks[3]).toMatchObject({ plannedDuration: 1, durationMadeUp: undefined });
    expect(state().undo).toHaveLength(2);
  });

  it('a start in the afternoon that the app made up is taken as it stands too, not as that morning — §8', async () => {
    const placed = { plannedStart: '2026-11-04', plannedStartPM: true, predecessorsText: '', unparsed: ['plannedStart' as const] };
    await act(async () => load(plan({}, placed)));
    selectors();
    await key('Enter', await edit(4, 'start'));
    expect(state().plan!.tasks[3]).toMatchObject({ plannedStart: '2026-11-04', plannedStartPM: true, unparsed: undefined });
    expect([state().result!.tasks[3]!.plannedStartPM, state().undo.length]).toEqual([true, 1]);
  });

  it('an editor goes with its row: it neither comes back by itself, with the letter it was opened with, nor holds the keys', async () => {
    await send(cell(5, 'task'), 'click');
    await key('D');
    await act(async () => setFilters({ text: 'leak' })); // the browser takes the box away without a word
    await act(async () => setFilters({ text: '' }));
    expect(all(hasClass('cell-editing')).length).toBe(0);
    await send(cell(4, 'task'), 'click');
    await key('ArrowDown');
    expect([activeCells(), state().undo.length]).toEqual([['5 task'], 0]);
  });

  it('Today in the header first ends the edit of a cell, whose row may leave the filter with the new date', async () => {
    await act(async () => load(plan({ mode: 'Track', statusDate: '2026-11-03' })));
    selectors();
    await send(cell(5, 'task'), 'click');
    await key('D');
    const input = box();
    setText(input, 'Drain the sump');
    await send(input, 'input');
    Object.assign(input, { blur: () => fire(input, 'focusout') });
    Object.defineProperty(doc, 'activeElement', { value: input, configurable: true });
    await send(all((el) => el.localName === 'button' && el.textContent === 'Today')[0]!, 'click');
    Object.defineProperty(doc, 'activeElement', { value: null, configurable: true });
    expect(state().plan!.tasks[4]!.name).toBe('Drain the sump');
    expect(state().plan!.project.statusDate).not.toBe('2026-11-03');
  });

  it('Backspace held down to clear the text of the Assigned box stops there; pressed on its own it takes the last name off', async () => {
    const names = () => all(hasClass('tag-edit')).map((el) => el.firstChild!.textContent);
    const name = await edit(4, 'assigned');
    await key('Backspace', name, { repeat: true });
    expect(names()).toEqual(['Crew A', 'Crew B']);
    await key('Backspace', name);
    expect(names()).toEqual(['Crew A']);
    await key('Escape', box());
  });

  it('a press on another row doesn’t bring the rows back to the edited cell, or the click would be lost', async () => {
    const input = await edit(5, 'task');
    const into = vi.spyOn(FakeElement.prototype, 'scrollIntoView');
    await send(input, 'focusout'); // the press takes the focus
    expect(all(hasClass('cell-editing')).length).toBe(0);
    expect(into).not.toHaveBeenCalled();
    await key('ArrowUp');
    expect(into).toHaveBeenCalled();
    into.mockRestore();
  });
});

describe('the keyboard stays in the grid — §7.7', () => {
  it('a press on a popover’s text leaves the focus in its box, and doesn’t start a drag of the row under it', async () => {
    const name = await edit(4, 'assigned');
    let kept = false;
    const hint = first('cell-pop-hint');
    await send(hint, 'pointerdown', { stopPropagation: () => void (kept = true) });
    expect(kept).toBe(true);
    expect((await send(hint, 'mousedown')).defaultPrevented).toBe(true);
    expect((await send(name, 'mousedown')).defaultPrevented).toBe(false); // the box itself takes it
  });

  it('a press on a major task’s arrow gives the grid the focus, and an open editor saves', async () => {
    await edit(5, 'task');
    const focus = vi.spyOn(grid(), 'focus');
    expect((await send(first('outline-toggle'), 'mousedown')).defaultPrevented).toBe(true);
    expect(focus).toHaveBeenCalled();
  });

  it('the active cell is outlined in grey while the keyboard is elsewhere, the name alone is struck through (Grid.css)', () => {
    const css = readFileSync(new URL('../../src/ui/grid/Grid.css', import.meta.url), 'utf8');
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector!.replace(/\/\*[\s\S]*?\*\//g, '').trim(), body: body! }));
    const away = rules.find((r) => r.selector === '.grid:not(:focus) .cell-active:not(.cell-editing)'); // the Task column's handle lies in the grid
    expect(away?.body).toContain('var(--idle)'); // 3:1 on a selected row too (§7.1 rule 6)
    expect(rules.filter((r) => r.body.includes('line-through')).map((r) => r.selector)).toEqual([".grid-row.row-cancelled [data-col='task'] .task-name:not(.task-summary)"]);
    expect(rules.find((r) => r.selector === '.grid-row' && r.body.includes('touch-action'))?.body).toContain('pan-x'); // a finger can drag a row up and down
  });
});

/** A press of Ctrl with a key, heard by the window: whether the app took it, or it is the browser's. */
const press = async (init: object) => {
  const prevented = vi.fn();
  await tell('keydown', { ctrlKey: true, target: grid(), preventDefault: prevented, ...init });
  return prevented.mock.calls.length > 0;
};

describe('Ctrl+P — §7.12, §9.2', () => {
  afterEach(() => act(async () => useStore.setState({ view: 'main', dialog: null })));

  it('prints the report by the browser, but not a dialog open over it', async () => {
    await act(async () => useStore.setState({ view: 'report' }));
    expect(await press({ key: 'p', code: 'KeyP' })).toBe(false);
    await act(async () => useStore.setState({ dialog: { kind: 'about' } }));
    expect(await press({ key: 'p', code: 'KeyP' })).toBe(true);
    expect([state().view, state().dialog?.kind]).toEqual(['report', 'about']);
  });
});

describe('held down, a key acts once — §7.12, §7.15', () => {
  it('Ctrl+Enter adds one task, and Ctrl+V pastes once: the paste is the browser’s own answer to the key', async () => {
    await send(cell(5, 'task'), 'click');
    expect(await press({ key: 'Enter' })).toBe(true);
    expect(await press({ key: 'Enter', repeat: true })).toBe(true);
    expect([ids().length, state().undo.length]).toEqual([6, 1]);
    await key('Escape', box());
    expect([await press({ key: 'v', code: 'KeyV' }), await press({ key: 'v', code: 'KeyV', repeat: true })]).toEqual([false, true]);
    expect(await press({ key: 'ArrowDown', ctrlKey: false, repeat: true })).toBe(false); // the arrow keys go on
  });

  it('Ctrl+L links once, without a word about its own links; Ctrl+S and Ctrl+P aren’t given to the browser again either', async () => {
    await act(async () => useStore.setState({ selection: [4, 5], toast: null }));
    for (const repeat of [false, true]) expect(await press({ key: 'l', code: 'KeyL', repeat })).toBe(true);
    expect([state().plan!.tasks[4]!.predecessorsText, state().undo.length, state().toast]).toEqual(['4', 1, null]);
    await act(async () => useStore.setState({ view: 'print' })); // what the first Ctrl+P opened
    for (const [key, code] of [['p', 'KeyP'], ['s', 'KeyS'], ['o', 'KeyO']]) expect(await press({ key, code, repeat: true }), key).toBe(true);
    await act(async () => useStore.setState({ view: 'main' }));
  });

  it('Ctrl+A in the grid doesn’t select the words of the whole page; in an editor it selects its text', async () => {
    await send(cell(5, 'task'), 'click');
    expect((await key('a', grid(), { ctrlKey: true, code: 'KeyA' })).defaultPrevented).toBe(true);
    expect((await key('ฟ', grid(), { ctrlKey: true, code: 'KeyA' })).defaultPrevented).toBe(true); // a Thai layout
    expect([activeCells(), state().selection]).toEqual([['5 task'], [5]]);
    expect((await key('a', await edit(5, 'task'), { ctrlKey: true, code: 'KeyA' })).defaultPrevented).toBe(false);
    await key('Escape', box());
  });
});

describe('the active cell and the selection — §7.6, §7.7, §7.12', () => {
  it('stays in view when its row is moved or the search is cleared, not when a group is collapsed', async () => {
    await send(cell(4, 'task'), 'click');
    const into = vi.spyOn(FakeElement.prototype, 'scrollIntoView');
    await act(async () => useStore.setState({ collapsed: [1] }));
    await act(async () => useStore.setState({ collapsed: [] }));
    expect(into).not.toHaveBeenCalled(); // the arrow just clicked stays where it is
    await act(async () => moveSelected(1));
    expect(ids()).toEqual([1, 2, 3, 5, 4]);
    expect(into).toHaveBeenCalledTimes(1);
    await act(async () => setFilters({ text: 'leak' }));
    await act(async () => setFilters({ text: '' }));
    expect(into).toHaveBeenCalledTimes(3);
    into.mockRestore();
  });

  it('after a delete the row in its place is selected as well as outlined; a held key deletes one task', async () => {
    await send(cell(4, 'id'), 'click');
    await tell('keydown', { key: 'Delete', target: grid() });
    expect([ids(), activeCells(), state().selection]).toEqual([[1, 2, 3, 5], ['5 id'], [5]]);
    await tell('keydown', { key: 'Delete', target: grid(), repeat: true });
    await tell('keydown', { key: 'Delete', target: grid(), ctrlKey: true, repeat: true });
    expect(ids()).toEqual([1, 2, 3, 5]);
    await tell('keydown', { key: 'Delete', target: grid() }); // pressed again: the next one, as in Excel; now the last row
    expect([ids(), activeCells(), state().selection, state().undo.length]).toEqual([[1, 2, 3], ['3 id'], [3], 2]);
  });

  it('Delete held down on several rows doesn’t go on to clear a cell of the row now in their place', async () => {
    await act(async () => load(plan({}, { predecessorsText: '' }))); // nothing comes after 2 and 3, so no question first
    selectors();
    await send(cell(2, 'remarks'), 'click');
    await act(async () => useStore.setState({ selection: [3, 2] }));
    await tell('keydown', { key: 'Delete', target: grid() });
    expect([ids(), activeCells()]).toEqual([[1, 4, 5], ['4 remarks']]);
    await key('Delete', grid(), { repeat: true });
    expect([state().plan!.tasks[1]!.remarks, state().undo.length]).toEqual(['dry', 1]);
    await key('Delete'); // pressed again
    expect([state().plan!.tasks[1]!.remarks, state().undo.length]).toEqual(['', 2]);
  });

  it('selected rows inside a collapsed major task don’t count: Delete clears the active cell', async () => {
    await send(cell(4, 'remarks'), 'click');
    await act(async () => useStore.setState({ selection: [2, 3, 4], collapsed: [1] }));
    await key('Delete');
    expect(state().plan!.tasks[3]!.remarks).toBe('');
    expect(ids()).toEqual([1, 2, 3, 4, 5]);
  });

  it('a key in the row standing in for one in a collapsed major task selects it: the next acts on the row outlined', async () => {
    await send(cell(3, 'assigned'), 'click');
    await act(async () => useStore.setState({ collapsed: [1] }));
    expect([activeCells(), state().selection]).toEqual([['5 assigned'], [3]]);
    await key('ArrowRight');
    await act(async () => useStore.setState({ collapsed: [] }));
    expect([activeCells(), state().selection]).toEqual([['5 duration'], [5]]);
  });
});

describe('dragging a row — §7.7', () => {
  // One frame at a time: each frame at an edge scrolls and renders the rows, and act() would wait for the last of them.
  let next: FrameRequestCallback | undefined;
  const frame = () => act(async () => next?.(0));
  beforeEach(() => void vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((run) => ((next = run), 0)));
  afterEach(() => vi.mocked(requestAnimationFrame).mockRestore());

  const press = async (id: number, clientY: number) => {
    await send(findAll(cell(id, 'id'), (el) => el.hasAttribute('data-grip'))[0]!, 'pointerdown', { clientX: 10, clientY, pointerId: 1 });
    expect(all(hasClass('row-dragging')).length).toBe(1);
  };

  it('ends when the browser takes the finger for a scroll: nothing moves then, nor with the next click', async () => {
    await press(5, 10);
    await tell('pointercancel');
    expect(all(hasClass('row-dragging')).length).toBe(0);
    await tell('pointerup', { clientX: 10, clientY: 10 });
    expect([ids(), state().undo.length]).toEqual([[1, 2, 3, 4, 5], 0]);
  });

  it('its line keeps its indent when the grid is scrolled sideways: the Task column stays in view, and the line with it', async () => {
    const lineAt = () => parseFloat(String(first('row-drop-line').style.left));
    const pane = first('pane-grid');
    await press(5, 10);
    await tell('pointermove', { clientX: 10, clientY: 60, buttons: 1 });
    const left = lineAt();
    pane.scrollLeft = 96;
    await tell('pointermove', { clientX: 10, clientY: 60, buttons: 1 });
    expect(lineAt()).toBe(left + 96);
    pane.scrollLeft = 0;
    await tell('keydown', { key: 'Escape' });
  });

  it('the wheel moves other rows under the pointer: the line goes there without a move of the mouse', async () => {
    Object.defineProperty(FakeElement.prototype, 'offsetTop', { configurable: true, get(this: FakeElement) { return ids().indexOf(Number(this.getAttribute('data-row'))) * ROW_HEIGHTS.default; } });
    const pane = first('pane-grid');
    const at = vi.spyOn(grid(), 'getBoundingClientRect').mockImplementation(() => ({ x: 0, y: 0, top: -pane.scrollTop, bottom: 0, left: 0, right: 0, width: 0, height: 0 }));
    await press(5, 10);
    await tell('pointermove', { clientX: 10, clientY: 1, buttons: 1 }); // over the first row
    expect(first('row-drop-line').style.top).toBe('-1px');
    pane.scrollTop = 3 * ROW_HEIGHTS.default;
    await send(pane, 'scroll');
    expect(first('row-drop-line').style.top).toBe(`${3 * ROW_HEIGHTS.default - 1}px`);
    await tell('pointerup');
    expect(ids()).toEqual([1, 2, 3, 5, 4]);
    pane.scrollTop = 0;
    at.mockRestore();
    Reflect.deleteProperty(FakeElement.prototype, 'offsetTop');
  });

  it('ends with the first move without a button: it was released over another window, where the page doesn’t hear of it', async () => {
    await press(5, 10);
    await tell('pointermove', { clientX: 10, clientY: 60, buttons: 0 });
    expect(all(hasClass('row-dragging')).length).toBe(0);
    await tell('pointerup', { clientX: 10, clientY: 60 });
    expect([ids(), state().undo.length]).toEqual([[1, 2, 3, 4, 5], 0]);
  });

  it('scrolls the rows at an edge only once the pointer has moved towards it, and the bars with them', async () => {
    const pane = first('pane-grid');
    pane.scrollTop = first('pane-gantt').scrollTop = 500;
    const at = vi.spyOn(pane, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, top: 0, bottom: 300, left: 0, right: 500, width: 500, height: 300 });
    await press(5, 290); // the last row, partly under the edge
    await frame();
    expect(pane.scrollTop).toBe(500);
    await tell('pointermove', { clientX: 10, clientY: 280 }); // away from the edge
    await frame();
    expect(pane.scrollTop).toBe(500);
    await tell('pointermove', { clientX: 10, clientY: 299 });
    await frame();
    expect(pane.scrollTop).toBeGreaterThan(500);
    expect(first('pane-gantt').scrollTop).toBe(pane.scrollTop); // in that frame, or the lanes are a step behind the rows
    await tell('keydown', { key: 'Escape' });
    expect([all(hasClass('row-dragging')).length, state().undo.length]).toEqual([0, 0]);
    at.mockRestore();
  });
});

describe('the two panes — §7.3, §7.8', () => {
  /** The browser reports new widths: of the workspace, and of the Gantt pane. */
  const measure = async (workspace: number, gantt: number) => {
    first('workspace').clientWidth = workspace;
    first('pane-gantt').clientWidth = gantt;
    await act(async () => observers.forEach((update) => update()));
  };
  const paneWidth = () => parseFloat(String(first('pane-grid').style.width));

  it('scroll together: a pane doesn’t answer the scroll the other one caused', async () => {
    const [rows, bars] = [first('pane-grid'), first('pane-gantt')];
    rows.scrollTop = 100; // ↓ held: the grid keeps its active cell in view …
    await send(rows, 'scroll');
    expect(bars.scrollTop).toBe(100);
    rows.scrollTop = 136; // … and is a row further by the time the Gantt's own scroll event comes
    await send(bars, 'scroll');
    expect(rows.scrollTop).toBe(136);
    await send(rows, 'scroll');
    await send(bars, 'scroll');
    await send(bars, 'scroll');
    expect([rows.scrollTop, bars.scrollTop]).toEqual([136, 136]);
    for (const top of [400, 136]) {
      bars.scrollTop = top; // the user scrolls the Gantt, and back to where the grid had put it
      await send(bars, 'scroll');
      expect(rows.scrollTop).toBe(top);
    }
  });

  it('Shift + wheel and Ctrl + wheel over the grid leave the rows where they are', async () => {
    const [rows, bars] = [first('pane-grid'), first('pane-gantt')];
    bars.scrollTop = 0;
    await send(rows, 'wheel', { deltaY: 100, deltaX: 0, shiftKey: true });
    await send(rows, 'wheel', { deltaY: 100, deltaX: 0, ctrlKey: true });
    expect(bars.scrollTop).toBe(0);
    await send(rows, 'wheel', { deltaY: 100, deltaX: 0 });
    expect(bars.scrollTop).toBe(100);
  });

  it('the drawer and the Issues panel lie over the Gantt only: the grid gives way, and gets its width back', async () => {
    const freed = () => parseFloat(String(first('pane-gantt').style.marginRight));
    await act(async () => useStore.setState({ gridWidth: { Plan: GRID_WIDTH.max, Track: null } }));
    await measure(1280, 375);
    expect([paneWidth(), freed()]).toEqual([900, 0]);
    for (const open of [{ drawerId: 5 }, { panel: 'issues' as const }]) {
      await act(async () => useStore.setState(open));
      expect([paneWidth(), freed()]).toEqual([1280 - SHEET_ROOM, 900 - (1280 - SHEET_ROOM)]); // the Gantt gets no wider, or a chart at its end would scroll back
      expect(labelled('Resize the task grid').getAttribute('aria-valuemax')).toBe(String(1280 - SHEET_ROOM));
      await act(async () => useStore.setState({ drawerId: null, panel: null }));
      expect(paneWidth()).toBe(900);
    }
    expect(state().gridWidth.Plan).toBe(900);
  });

  it('a splitter move the pane can’t make, cut off by the window or the drawer, leaves its saved width', async () => {
    const splitter = labelled('Resize the task grid');
    await act(async () => useStore.setState({ gridWidth: { Plan: GRID_WIDTH.max, Track: null }, drawerId: 5 }));
    await measure(1280, 400);
    await key('ArrowRight', splitter);
    expect([paneWidth(), state().gridWidth.Plan]).toEqual([1280 - SHEET_ROOM, 900]);
    await send(splitter, 'pointerdown', { button: 0, clientX: 875, pointerId: 1 });
    await tell('pointermove', { clientX: 835 });
    expect([paneWidth(), state().gridWidth.Plan]).toEqual([835, 835]);
    await tell('pointermove', { clientX: 879 }); // back again, and a little too far
    await tell('pointerup');
    expect([paneWidth(), state().gridWidth.Plan]).toEqual([1280 - SHEET_ROOM, 900]);
    await key('ArrowLeft', splitter);
    expect([paneWidth(), state().gridWidth.Plan]).toEqual([851, 851]);
    await act(async () => useStore.setState({ gridWidth: { Plan: null, Track: null }, taskWidth: 800 })); // its columns alone are wider than that
    for (const arrow of ['ArrowRight', 'ArrowLeft']) await key(arrow, splitter);
    expect([paneWidth(), state().gridWidth.Plan]).toEqual([1280 - SHEET_ROOM, null]);
  });

  it('a mode change brings the chart to the status date also when the Fit scale follows a moment later', async () => {
    await act(async () => load(plan({ mode: 'Track', statusDate: '2027-02-15', projectStart: '2026-11-02' })));
    await act(async () => editTask(5, 'plannedDuration', 120)); // some months, so Fit has to scroll
    await act(async () => useStore.setState({ zoom: 'fit' }));
    await measure(1440, 556);
    await act(async () => useStore.setState((s) => ({ session: s.session + 1 }))); // opened with these widths: nothing to wait for
    const settled = first('pane-gantt').scrollLeft;
    expect(settled).toBeGreaterThan(0);
    // The Plan mode grid leaves the Gantt more room; in Track mode the pane is narrower at once, the scale only when it is measured.
    await act(async () => useStore.setState((s) => ({ plan: { ...s.plan!, project: { ...s.plan!.project, mode: 'Plan' } } })));
    await measure(1440, 1100);
    first('pane-gantt').clientWidth = 556;
    await act(async () => useStore.setState((s) => ({ plan: { ...s.plan!, project: { ...s.plan!.project, mode: 'Track' } } })));
    await measure(1440, 556);
    expect(first('pane-gantt').scrollLeft).toBe(settled);
    first('pane-gantt').scrollLeft = 7; // the user scrolls; another width later doesn't undo that
    await measure(1440, 500);
    expect(first('pane-gantt').scrollLeft).toBe(7);
  });

  it('Undo of a first bar moved later brings it back into view: the chart ends where it was', async () => {
    const tasks = [makeTask(1, { plannedStart: '2026-11-02', plannedDuration: 2 }), makeTask(2, { plannedStart: '2026-11-25', plannedDuration: 2 })];
    await act(async () => load({ ...plan({ statusDate: '2026-12-01' }), tasks }));
    await act(async () => useStore.setState({ zoom: 'day' }));
    await measure(1440, 600);
    const pane = first('pane-gantt');
    let left = 0;
    Object.defineProperty(pane, 'scrollLeft', { configurable: true, get: () => left, set: (x: number) => (left = Math.max(0, x)) }); // as a browser: never left of the chart
    for (const at of [0, 30]) {
      left = at;
      await act(async () => editTask(1, 'plannedStart', '2026-11-12')); // the range starts 10 days later: the pane has no room to follow
      expect(left).toBe(0);
      await act(async () => undo());
      expect(left).toBe(at);
    }
    Reflect.deleteProperty(pane, 'scrollLeft');
  });

  it('a first bar moved later leaves the others in place also with the chart at its end, which the browser has scrolled back by then', async () => {
    const tasks = [makeTask(1, { plannedStart: '2026-11-02', plannedDuration: 2 }), makeTask(2, { plannedStart: '2026-12-25', plannedDuration: 2 })];
    await act(async () => load({ ...plan({ statusDate: '2026-12-01' }), tasks }));
    await act(async () => useStore.setState({ zoom: 'day' }));
    await measure(1440, 600);
    const pane = first('pane-gantt');
    const chart = () => Number(first('gantt-chart').getAttribute('width'));
    let left = 0;
    // As a browser: never left of the chart, nor past its end as it is drawn now.
    Object.defineProperty(pane, 'scrollLeft', { configurable: true, get: () => (left = Math.min(left, chart() - 600)), set: (x: number) => (left = Math.max(0, Math.min(x, chart() - 600))) });
    pane.scrollLeft = chart(); // the end
    await send(pane, 'scroll');
    const [before, wide] = [left, chart()];
    await act(async () => editTask(1, 'plannedStart', '2026-11-12')); // the range starts 10 days later
    const shorter = wide - chart();
    expect([shorter, left]).toEqual([320, before - 320]);
    await act(async () => undo());
    expect([chart(), left]).toEqual([wide, before]);
    Reflect.deleteProperty(pane, 'scrollLeft');
  });

  it('another row density leaves the selected row where it is, or the first one shown: §7.6', async () => {
    const [rows, bars] = [first('pane-grid'), first('pane-gantt')];
    const { default: old, compact } = ROW_HEIGHTS;
    bars.clientHeight = TIMELINE_HEIGHT + 1 + 200; // room for 200 px of rows
    const change = async (top: number, selection: number[], density: 'compact' | 'default') => {
      await act(async () => useStore.setState({ selection, density: density === 'compact' ? 'default' : 'compact' }));
      bars.scrollTop = top;
      await send(bars, 'scroll');
      bars.scrollTop = top / 2; // a shorter list: the browser scrolls back before the app can look
      await act(async () => useStore.setState({ density }));
      expect(rows.scrollTop).toBe(bars.scrollTop);
      return bars.scrollTop;
    };
    expect(await change(2 * old, [], 'compact')).toBe(2 * compact); // the third row is still the first one shown
    expect(await change(20, [5], 'compact')).toBe(20 - 4 * (old - compact)); // the fifth stays at its height
    expect(await change(0, [5], 'default')).toBe(4 * (old - compact)); // it was the last one with room, and still is in view
    expect(await change(4 * old + 1, [1], 'compact')).toBeCloseTo(((4 * old + 1) / old) * compact); // the first is out of view: it doesn't count
    await act(async () => useStore.setState({ density: 'default' }));
    bars.clientHeight = 0;
  });

  it('Alt+Shift+← and → on the divider or the edge of the Task heading are Outdent and Indent (§7.12), not another width; the arrows alone are', async () => {
    await measure(1920, 1015);
    const widths = () => [state().gridWidth.Plan, state().taskWidth];
    for (const [label, arrow] of [['Resize the task grid', 'ArrowLeft'], ['Resize the Task column', 'ArrowRight']] as const) {
      const before = widths();
      expect((await key(arrow, labelled(label), { altKey: true, shiftKey: true })).defaultPrevented).toBe(false);
      expect((await key('Home', labelled(label), { ctrlKey: true })).defaultPrevented).toBe(false);
      expect(widths()).toEqual(before);
      expect((await key(arrow, labelled(label))).defaultPrevented).toBe(true);
      expect(widths()).not.toEqual(before);
    }
  });

  it('the hover card goes with the bars that scroll away under a resting pointer: the browser only says what is under it now', async () => {
    const mark = (id: number) => all((el) => el.classList.contains('mark') && el.getAttribute('data-row') === String(id))[0]!;
    const card = () => all(hasClass('gantt-tip')).map((el) => el.textContent.slice(0, 2));
    await send(mark(4), 'pointermove', { clientX: 5, clientY: 5, buttons: 0 });
    expect(card()).toEqual(['#4']);
    await send(mark(5), 'pointerover', { clientX: 5, clientY: 5, buttons: 0 });
    expect(card()).toEqual(['#5']);
    await send(first('gantt-chart'), 'pointerover', { clientX: 5, clientY: 5, buttons: 0 });
    expect(card()).toEqual([]);
  });

  it('the grid that has the keyboard without an active cell shows it round its pane, over the cells that stay in view (Grid.css)', async () => {
    await measure(1440, 700);
    expect(first('workspace').style['--grid-pane']).toBe(`${paneWidth()}px`);
    const ring = rule('grid/Grid.css', '.workspace:has(.grid:focus-visible):not(:has(.cell-active))::before');
    expect(ring).toContain('width: var(--grid-pane);');
    expect(ring).toContain('border: 2px solid var(--focus);');
    expect(Number(/z-index: (\d+)/.exec(ring)![1])).toBeGreaterThan(2); // Grid.css: the heading's ID and Task cells
  });

  it('an hours plan keeps its column widths when the search finds nothing', async () => {
    await act(async () => load(plan({ time: { unit: 'Hours', hoursPerDay: 8, workStart: 480 } })));
    const tracks = () => String(grid().style.gridTemplateColumns);
    const before = tracks();
    await act(async () => setFilters({ text: 'zzz' }));
    expect(all((el) => el.hasAttribute('data-row')).length).toBe(0);
    expect(tracks()).toBe(before);
  });

  it('the Task heading is called Task, and its handle says the width on screen — §10', async () => {
    expect(all((el) => el.getAttribute('role') === 'columnheader').map((el) => el.getAttribute('aria-label') ?? el.textContent)).toEqual(['ID', 'Task', 'Assigned', 'Duration', 'Start', 'Finish', 'Predecessors', 'Remarks']);
    await act(async () => useStore.setState({ gridWidth: { Plan: 900, Track: null }, columns: { Plan: ['assigned', 'duration'], Track: [] } }));
    await measure(1920, 1015);
    expect(labelled('Resize the Task column').getAttribute('aria-valuenow')).toBe(String(900 - 40 - 116 - 68)); // the pane's spare width with it
  });
});
