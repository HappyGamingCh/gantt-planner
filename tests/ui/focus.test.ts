// Where the keyboard focus goes when a field of the drawer is done with, and when the control that had it goes or is
// switched off (SPEC §7.6, §7.9, §7.11, §10): never to the page, where no key reaches anything. And what the browser does to
// a field, or with the second click of a double-click, that nobody asked for (§7.6, §7.7, §7.12). The drawer, the Issues
// panel, the toolbar and the toast mounted in a fake DOM with a focus (fakeFocus.ts); the grid is only the element that takes it.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Plan, Task } from '../../src/engine/types';
import type { Filters } from '../../src/store/store';
import { makeProject, makeTask } from '../engine/helpers';
import { findAll, fire, installFakeDom, type FakeDocument, type FakeElement } from './fakeDom';
import { installFocus, typeInto } from './fakeFocus';

let doc: FakeDocument;
let focused: () => FakeElement;
/** Runs `run` and what it leads to: effects, and the frame restoreFocus waits for. */
let step: (run: () => void) => Promise<void>;
let store: typeof import('../../src/store/store');
let edit: typeof import('../store/editHelpers');
let editTask: typeof import('../../src/store/edit').editTask;
let finishEdit: () => void;
let windowEvents: typeof import('../../src/ui/common/windowEvents');

beforeAll(async () => {
  doc = installFakeDom();
  focused = installFocus(doc);
  vi.stubGlobal('HTMLInputElement', class { static [Symbol.hasInstance] = (el: FakeElement) => el.localName === 'input'; });
  Object.assign(window, { addEventListener: doc.documentElement.addEventListener.bind(doc.documentElement) }); // the shortcuts: keys bubble that far
  vi.spyOn(console, 'error').mockImplementation(() => {}); // React's dev warnings about the fake DOM
  // Imported once the fake DOM is in place: react-dom checks for a DOM when it loads.
  const { act, createElement, Fragment } = await import('react');
  const { createRoot } = await import('react-dom/client');
  store = await import('../../src/store/store');
  edit = await import('../store/editHelpers');
  ({ editTask } = await import('../../src/store/edit'));
  windowEvents = await import('../../src/ui/common/windowEvents');
  ({ finishEdit } = windowEvents);
  const { GRID_ID } = await import('../../src/ui/common/focus');
  const { TaskDrawer } = await import('../../src/ui/drawer/TaskDrawer');
  const { IssuesPanel } = await import('../../src/ui/issues/IssuesPanel');
  const { Toolbar } = await import('../../src/ui/toolbar/Toolbar');
  const { ToastHost } = await import('../../src/ui/common/Toast');
  step = async (run) => {
    await act(async () => run());
    await act(() => new Promise<void>((done) => setTimeout(done, 0)));
  };
  const View = () => {
    windowEvents.useShortcuts();
    windowEvents.useFields();
    windowEvents.useKeyboardKept();
    windowEvents.useDoubleClicks();
    const { plan, result, drawerId, panel } = store.useStore();
    if (!plan || !result) return null;
    const main = createElement(
      'div',
      { className: 'main' },
      createElement('div', { id: GRID_ID, tabIndex: 0 }),
      createElement(Toolbar, { plan }),
      drawerId !== null && createElement(TaskDrawer, { plan, result, suggestions: [], order: plan.tasks.map((t) => t.id) }),
      drawerId === null && panel === 'issues' && createElement(IssuesPanel),
    );
    return createElement(Fragment, null, main, createElement(ToastHost));
  };
  const root = createRoot(doc.body.appendChild(doc.createElement('div')) as unknown as HTMLElement);
  await step(() => root.render(createElement(View)));
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Task 1 (3 d) → 2 (2 d) → 3 (1 d), and 4 with a duration the file has as text, "TBC": shown as 1 d. */
const plan = (mode: Plan['project']['mode'], fields: Partial<Task> = {}): Plan => ({
  project: makeProject({ mode }),
  tasks: [
    makeTask(1, { plannedDuration: 3 }),
    makeTask(2, { plannedDuration: 2, predecessorsText: '1', ...fields }),
    makeTask(3, { plannedDuration: 1, predecessorsText: '2' }),
    makeTask(4, { plannedDuration: 1, durationMadeUp: true, unparsed: ['plannedDuration'] }),
  ],
  resources: [],
  holidays: [],
});
/** Opens this plan's task in a fresh drawer. */
const open = async (id: number, mode: Plan['project']['mode'] = 'Plan', fields?: Partial<Task>) => {
  await step(store.closeDrawer);
  await step(() => (edit.load(plan(mode, fields)), store.openDrawer(id)));
};

const labelled = (label: string) => findAll(doc.body, (el) => el.getAttribute('aria-label') === label)[0]!;
const button = (text: string) => findAll(doc.body, (el) => el.localName === 'button' && el.textContent.trim() === text)[0]!;
/** A field of the drawer by its label: Start, Duration, Finish. */
const field = (label: string) => findAll(findAll(doc.body, (el) => el.localName === 'label' && el.textContent.startsWith(label))[0]!, (el) => el.localName === 'input')[0]!;
/** What has the focus, by its name. */
const at = () => {
  const el = focused();
  return el.id || el.getAttribute('aria-label') || (el.localName === 'input' ? el.parentNode!.parentNode!.textContent || el.parentNode!.textContent : el.textContent.trim()) || el.localName;
};

/** Types into a field as a person does: it has the focus first. */
const type = (el: FakeElement, text: string) => step(() => (el.focus(), typeInto(el, text)));
const press = (key: string, shiftKey = false) => step(() => void fire(focused(), 'keydown', { key, shiftKey }));
const ctrl = (key: string) => step(() => void fire(focused(), 'keydown', { key, ctrlKey: true }));
/** A press of the mouse gives the button the focus, then clicks it; `detail`: 2 for the second click of a double-click. */
const click = (el: FakeElement, detail = 1) => step(() => (el.focus(), void fire(el, 'click', { detail })));
const drawerOf = (id: number) => `Task ${id}`;
const GRID = 'task-grid';
const undoSteps = () => edit.state().undo.length;

describe('leaving a field of the drawer — SPEC §7.9', () => {
  beforeEach(() => open(2));

  it('Enter saves it and gives the drawer the focus; Tab and Shift+Tab go on from the field', async () => {
    await type(field('Duration'), '5');
    await press('Enter');
    expect(edit.task(2).plannedDuration).toBe(5);
    expect(at()).toBe(drawerOf(2));
    await press('Tab');
    expect(focused()).toBe(field('Finish'));
    await step(() => field('Duration').focus());
    await press('Enter');
    await press('Tab', true);
    expect(focused()).toBe(button('Add predecessor')); // Start is set by the link: not a field here
  });

  it('Ctrl+Z then takes the change back, and one Esc closes the drawer', async () => {
    await type(field('Duration'), '5');
    await press('Enter');
    await ctrl('z');
    expect([edit.task(2).plannedDuration, at()]).toEqual([2, drawerOf(2)]);
    await press('Escape');
    expect([edit.state().drawerId, at()]).toEqual([null, GRID]);
  });

  it('a link’s lag too, pasted with the minus sign the app itself writes', async () => {
    await type(labelled('Lag in working days'), '−2');
    await press('Enter');
    expect([edit.task(2).predecessorsText, at()]).toEqual(['1FS-2', drawerOf(2)]);
    await press('Tab');
    expect(at()).toBe('Remove link to 1');
  });

  it('Ctrl+S does the same', async () => {
    await type(field('Duration'), '6');
    await step(finishEdit);
    expect(edit.task(2).plannedDuration).toBe(6);
    expect(at()).toBe(drawerOf(2));
    await press('Tab');
    expect(focused()).toBe(field('Finish'));
  });

  it('Tab still goes on from it after a look at another window, which takes the focus and gives it back', async () => {
    await type(field('Duration'), '5');
    await press('Enter');
    await step(() => void fire(focused(), 'blur')); // the window's: the drawer stays the page's active element
    await press('Tab');
    expect(focused()).toBe(field('Finish'));
  });

  it('Esc puts the value back and gives the drawer the focus, from a link’s type and lag and the Assigned box too', async () => {
    await type(field('Duration'), '5');
    await press('Escape');
    expect(field('Duration').value).toBe('2');
    expect(at()).toBe(drawerOf(2));
    for (const [label, text] of [['Link type', ''], ['Lag in working days', '4'], ['Add assignee', 'Crew A']] as const) {
      await (text ? type(labelled(label), text) : step(() => labelled(label).focus()));
      await press('Escape');
      expect([label, at()]).toEqual([label, drawerOf(2)]);
    }
    expect(undoSteps()).toBe(0);
  });

  it('a drawer that has the focus for another reason leaves Tab to the browser', async () => {
    await step(() => labelled(drawerOf(2)).focus());
    let taken = true;
    await step(() => void (taken = fire(focused(), 'keydown', { key: 'Tab' }).defaultPrevented));
    expect(taken).toBe(false);
  });
});

describe('a value that is only the app’s own, confirmed in the drawer — SPEC §4.8, §5.11', () => {
  const duration = () => field('Duration');
  beforeEach(() => open(4));

  it('is the user’s once it is typed the same, or confirmed with Enter: one undo step', async () => {
    await type(duration(), '1'); // over the "1" shown: no change to React
    await step(() => duration().blur());
    expect(edit.task(4)).toMatchObject({ plannedDuration: 1, unparsed: undefined, durationMadeUp: undefined });
    expect(undoSteps()).toBe(1);
    await open(4);
    await step(() => duration().focus());
    await press('Enter');
    expect(edit.task(4).durationMadeUp).toBeUndefined();
    expect(undoSteps()).toBe(1);
  });

  it('a finish at midday is taken as it stands, not as the end of that day (§5.1)', async () => {
    await open(3, 'Plan', { plannedDuration: 1.5 }); // task 2 ends at midday
    await step(() => edit.load({ ...edit.state().plan!, tasks: edit.state().plan!.tasks.map((t) => (t.id === 3 ? { ...t, plannedDuration: 1, durationMadeUp: true, unparsed: ['plannedDuration'] } : t)) }));
    await step(() => store.openDrawer(3));
    expect(edit.result(3)).toMatchObject({ plannedStartPM: true, plannedFinishMidday: true });
    await step(() => field('Finish').focus());
    await press('Enter');
    expect(edit.task(3)).toMatchObject({ plannedDuration: 1, durationMadeUp: undefined, unparsed: undefined });
    expect(undoSteps()).toBe(1);
  });

  it('a start in the afternoon stays there too, not on the morning its date alone would be (§8)', async () => {
    await open(3, 'Plan', { plannedDuration: 1.5 }); // task 2 ends at midday
    const placed = { plannedStart: edit.result(3).plannedStart, plannedStartPM: true, predecessorsText: '', unparsed: ['plannedStart' as const] };
    await step(() => edit.load({ ...edit.state().plan!, tasks: edit.state().plan!.tasks.map((t) => (t.id === 3 ? { ...t, ...placed } : t)) }));
    await step(() => store.openDrawer(3));
    expect(edit.result(3)).toMatchObject({ plannedStartPM: true });
    await step(() => field('Start').focus());
    await press('Enter');
    expect(edit.task(3)).toMatchObject({ plannedStart: placed.plannedStart, plannedStartPM: true, unparsed: undefined });
    expect([edit.result(3).plannedStartPM, undoSteps()]).toEqual([true, 1]);
  });

  it('so is one the file leaves blank, in a plan just opened (§5.4); one worked out from the file’s finish is no edit', async () => {
    const [plannedStart, plannedFinish] = ['2026-11-04', '2026-11-06'];
    for (const [fields, days, steps] of [[{}, 1, 1], [{ predecessorsText: '', plannedStart, plannedFinish }, 3, 0]] as const) {
      await open(2, 'Plan', { plannedDuration: undefined, ...fields });
      await type(duration(), String(days));
      await press('Enter');
      expect(undoSteps()).toBe(steps);
      expect(edit.state().result!.issues.filter((i) => i.taskId === 2)).toEqual([]);
    }
  });

  it('stays the app’s when the field is only passed through or left with Esc', async () => {
    await step(() => duration().focus());
    await step(() => duration().blur());
    await type(duration(), '1');
    await press('Escape');
    expect(edit.task(4)).toMatchObject({ durationMadeUp: true, unparsed: ['plannedDuration'] });
    expect(undoSteps()).toBe(0);
  });
});

describe('what the browser does to a field that nobody asked for — SPEC §7.7, §7.9, §7.12', () => {
  beforeEach(() => open(2));

  it('a look at another window sends a field the events of leaving it: nothing half typed is saved, and it is typed on', async () => {
    const box = field('Duration');
    await type(box, '1');
    await step(() => void fire(box, 'focusout')); // the box stays the page's active element, so it is the window's
    expect([edit.task(2).plannedDuration, undoSteps()]).toEqual([2, 0]);
    const select = vi.fn();
    Object.defineProperty(box, 'select', { value: select });
    await step(() => void fire(box, 'focusin'));
    expect(select).not.toHaveBeenCalled(); // or the next digit would go over the first
    await step(() => typeInto(box, '12'));
    await step(() => field('Finish').focus());
    expect([edit.task(2).plannedDuration, undoSteps()]).toEqual([12, 1]);
  });

  it('Ctrl+Z takes back what was typed in the field that has the keyboard; the browser’s own turns to the last one typed in', async () => {
    const refused = async (el: FakeElement, inputType: string) => {
      let taken = false;
      await step(() => void (taken = fire(el, 'beforeinput', { inputType }).defaultPrevented));
      return taken;
    };
    await type(labelled('Remarks'), 'dry');
    await step(() => field('Duration').focus());
    expect([await refused(labelled('Remarks'), 'historyUndo'), await refused(labelled('Remarks'), 'historyRedo')]).toEqual([true, true]);
    expect([await refused(field('Duration'), 'historyUndo'), await refused(field('Duration'), 'insertText')]).toEqual([false, false]);
  });

  it('Ctrl+S leaves the keyboard in the search box and on a tick box of the Filter: they are no edit to end', async () => {
    const search = doc.getElementById('task-search')!;
    await type(search, 'task');
    await step(finishEdit);
    expect(focused()).toBe(search);
    await step(() => store.setFilters({ text: '' }));
    const filter = findAll(doc.body, (el) => el.localName === 'button' && el.textContent.trim() === 'Filter')[0]!;
    await click(filter);
    const box = findAll(doc.body, (el) => el.localName === 'label' && el.textContent.trim() === 'Late')[0]!.children[0]!;
    await step(() => box.focus());
    await step(finishEdit);
    expect(focused()).toBe(box);
    await click(filter);
  });
});

describe('a control that a key takes away — SPEC §7.9, §7.11, §10', () => {
  /** Ctrl+Z, and the next frame: useKeyboardKept looks two frames on. */
  const undo = async () => (await ctrl('z'), await step(() => {}));

  it('a link’s × whose link Ctrl+Z takes back: the drawer has the keyboard', async () => {
    await open(2);
    await step(() => editTask(2, 'predecessorsText', '1, 4'));
    await step(() => labelled('Remove link to 4').focus());
    await undo();
    expect([edit.task(2).predecessorsText, at()]).toEqual(['1', drawerOf(2)]);
  });

  it('the panel’s “No errors or warnings” when Ctrl+Z brings the problem back: its selected tab', async () => {
    await step(store.closeDrawer);
    await step(() => (edit.load({ ...plan('Plan'), tasks: [makeTask(1, { plannedDuration: 3, predecessorsText: '99' })] }), store.useStore.setState({ panel: 'issues', issuesTab: 'problems' })));
    await click(button('Remove link'));
    expect(at()).toBe('No errors or warnings.');
    await undo();
    expect([edit.task(1).predecessorsText, at()]).toEqual(['99', 'issues-tab-problems']);
    await step(() => store.useStore.setState({ panel: null }));
  });

  it('a toast’s Undo when Ctrl+Z is pressed on it: the grid', async () => {
    await open(4);
    await step(store.closeDrawer);
    await step(() => store.select(4));
    await click(labelled('Delete'));
    await step(() => button('Undo').focus());
    await undo();
    expect([edit.ids(), at()]).toEqual([[1, 2, 3, 4], GRID]);
  });

  it('left for the page by a click it isn’t given back, whatever changes then', async () => {
    await open(2);
    await step(() => labelled('Remove link to 1').focus());
    await step(() => labelled('Remove link to 1').blur());
    await step(() => editTask(2, 'predecessorsText', ''));
    await step(() => {});
    expect(focused()).toBe(doc.body);
  });
});

describe('the second click of a double-click — SPEC §7.6', () => {
  /** Two clicks at one place: on `el`, then on what is there by then. Whether that one got the second. */
  const twice = async (el: FakeElement, then: () => FakeElement) => {
    const got = vi.fn();
    await step(() => void (fire(el, 'mousedown', { detail: 1 }), el.focus(), fire(el, 'click', { detail: 1 })));
    const next = then();
    next.addEventListener('click', got);
    await step(() => void (fire(next, 'mousedown', { detail: 2 }).defaultPrevented || next.focus(), fire(next, 'click', { detail: 2 })));
    next.removeEventListener('click', got);
    return got.mock.calls.length > 0;
  };

  it('is for the control the first one was on: not for the ×, or the fix, of the row that has moved up into its place', async () => {
    await open(2, 'Plan', { assigned: ['Crew A', 'Crew B', 'Crew C'], predecessorsText: '1, 4' });
    expect(await twice(labelled('Remove Crew A'), () => labelled('Remove Crew B'))).toBe(false);
    expect([edit.task(2).assigned, at()]).toEqual([['Crew B', 'Crew C'], 'Add assignee']); // nor does it take the keyboard
    expect(await twice(labelled('Remove link to 1'), () => labelled('Remove link to 4'))).toBe(false);
    expect(edit.task(2).predecessorsText).toBe('4');
    await step(store.closeDrawer);
    const tasks = [1, 2].map((id) => makeTask(id, { plannedDuration: 3, predecessorsText: '99' }));
    await step(() => (edit.load({ ...plan('Plan'), tasks }), store.useStore.setState({ panel: 'issues', issuesTab: 'problems' })));
    expect(await twice(button('Remove link'), () => button('Remove link'))).toBe(false);
    expect([edit.task(1).predecessorsText, edit.task(2).predecessorsText, undoSteps()]).toEqual(['', '99', 1]);
    await step(() => store.useStore.setState({ panel: null }));
  });

  it('counts on the same control, and on a tick box pressed by its words', async () => {
    await open(1);
    expect(await twice(labelled('Next task'), () => labelled('Next task'))).toBe(true);
    expect(edit.state().drawerId).toBe(3);
    await step(store.closeDrawer);
    const filter = findAll(doc.body, (el) => el.localName === 'button' && el.textContent.trim() === 'Filter')[0]!;
    await click(filter);
    const words = findAll(doc.body, (el) => el.localName === 'label' && el.textContent.trim() === 'Late')[0]!;
    await step(() => void (fire(words, 'click', { detail: 1 }), fire(words.children[0]!, 'click', { detail: 1 }))); // the browser's own click on its box
    expect(fire(words, 'mousedown', { detail: 2 }).defaultPrevented).toBe(false);
    await click(filter);
  });
});

describe('a control of the drawer that goes — SPEC §7.9, §10', () => {
  it('an assignee’s × leaves it to the text box, where the next name is typed', async () => {
    await open(2, 'Plan', { assigned: ['Crew A', 'Crew B'] });
    await click(labelled('Remove Crew A'));
    expect([edit.task(2).assigned, at()]).toEqual([['Crew B'], 'Add assignee']);
    await type(focused(), 'Crew C');
    await press('Enter');
    expect(edit.task(2).assigned).toEqual(['Crew B', 'Crew C']);
  });

  it('whose Ctrl+Z puts the name back as long as it is empty; then the keys are its text’s', async () => {
    await open(2, 'Plan', { assigned: ['Crew A', 'Crew B'] });
    await click(labelled('Remove Crew A'));
    await ctrl('z');
    expect([edit.task(2).assigned, at()]).toEqual([['Crew A', 'Crew B'], 'Add assignee']);
    await ctrl('y');
    await type(focused(), 'Crew C');
    await ctrl('z');
    expect(edit.task(2).assigned).toEqual(['Crew B']);
    await press('Escape');
  });

  it('the chips are the task’s names also after the × of a name Excel had twice', async () => {
    await open(2, 'Plan', { assigned: ['Crew A', 'crew a', 'Crew A', 'Crew B'] });
    await click(labelled('Remove Crew A'));
    expect(edit.task(2).assigned).toEqual(['crew a', 'Crew B']);
    expect(findAll(doc.body, (el) => el.classList.contains('tag-edit')).map((el) => el.textContent)).toEqual(['crew a×', 'Crew B×']);
  });

  it('a link’s ×, a task picked and Esc in the picker give it to "Add predecessor"', async () => {
    await open(2);
    await click(labelled('Remove link to 1'));
    expect([edit.task(2).predecessorsText, at()]).toEqual(['', 'Add predecessor']);
    await click(button('Add predecessor'));
    await type(labelled('Find a task by ID or name'), '4');
    await press('Enter');
    expect([edit.task(2).predecessorsText, at()]).toEqual(['4', 'Add predecessor']);
    await click(button('Add predecessor'));
    await press('Escape');
    expect(at()).toBe('Add predecessor');
  });

  it('the picker comes into view as it opens, with its list', async () => {
    await open(2);
    const shown: string[] = [];
    vi.spyOn(Object.getPrototypeOf(doc.body) as FakeElement, 'scrollIntoView').mockImplementation(function (this: FakeElement) {
      shown.push(this.className);
    });
    await click(button('Add predecessor'));
    expect(shown).toContain('picker');
  });

  it('a successor pressed: the drawer of that task has it', async () => {
    await open(2);
    await click(button('#3 Task 3'));
    expect([edit.state().drawerId, at()]).toEqual([3, drawerOf(3)]);
  });
});

describe('the progress slider — SPEC §7.9', () => {
  it('a finger that scrolls the drawer from the slider changes nothing, and the keyboard steps still say how to save', async () => {
    await open(1, 'Track');
    const slider = () => labelled('Progress');
    await step(() => void fire(slider(), 'pointerdown'));
    await type(slider(), '50'); // the browser moves the slider to the finger, then takes the touch for a scroll
    await step(() => void fire(slider(), 'pointercancel'));
    expect(slider().value).toBe('0');
    await type(slider(), '5');
    expect(findAll(doc.body, (el) => el.classList.contains('progress-hint')).map((el) => el.textContent)).toEqual(['Enter saves · Esc cancels']);
    await press('Enter');
    expect([edit.task(1).progress, at()]).toEqual([5, drawerOf(1)]);
  });
});

describe('the Issues panel and the toolbar — SPEC §7.6, §7.11', () => {
  const filterButton = () => findAll(doc.body, (el) => el.localName === 'button' && el.textContent.trim().startsWith('Filter'))[0]!;
  beforeEach(async () => {
    await open(2);
    await step(store.closeDrawer);
  });

  it('opened from the keyboard the Issues panel takes the focus, on its selected tab: Tab would come to it last', async () => {
    for (const [keyboard, to] of [[true, 'issues-tab-problems'], [false, 'Redo']] as const) {
      Object.defineProperty(labelled('Redo'), 'matches', { value: (selector: string) => selector === ':focus-visible' && keyboard, configurable: true });
      await step(() => labelled('Redo').focus());
      await step(() => store.useStore.setState({ panel: 'issues', issuesTab: 'problems' }));
      expect(at()).toBe(to);
      await step(() => store.useStore.setState({ panel: null }));
    }
    Reflect.deleteProperty(labelled('Redo'), 'matches');
  });

  it('closing the Issues panel gives the grid the focus', async () => {
    await step(() => store.useStore.setState({ panel: 'issues' }));
    await click(labelled('Close issues'));
    expect([edit.state().panel, at()]).toEqual([null, GRID]);
  });

  it('Delete gives it the focus before the button is off; the second click of a double-click deletes nothing more', async () => {
    await step(() => store.select(4));
    await click(labelled('Delete'));
    expect([edit.ids(), at()]).toEqual([[1, 2, 3], GRID]);
    await step(() => store.select(3));
    await click(labelled('Delete'), 2);
    expect([edit.ids(), at()]).toEqual([[1, 2, 3], GRID]);
  });

  it('Link, Unlink, Outdent and Indent keep it, or give it to the grid when their rows leave the filter with the click', async () => {
    const done = { plannedDuration: 12, progress: 100, actualStart: '2026-11-02', actualFinish: '2026-11-13' };
    const outline = [makeTask(1, { name: 'Valve V-1' }), makeTask(2, { level: 2 }), makeTask(3, { level: 2, ...done }), makeTask(4, { level: 2 })];
    const use = async (label: string, filters: Partial<Filters>, ...ids: number[]) => {
      await step(() => (edit.load({ ...plan('Plan'), tasks: outline }), store.setFilters(filters), store.useStore.setState({ selection: ids })));
      await click(labelled(label));
      return [undoSteps(), at()];
    };
    expect(await use('Outdent', {}, 4)).toEqual([1, 'Outdent']);
    expect(await use('Outdent', { text: 'valve' }, 4)).toEqual([1, GRID]); // no longer a task of Valve V-1
    expect(await use('Link', {}, 3, 4)).toEqual([1, 'Link']);
    expect(await use('Link', { statuses: ['Completed', 'Late'] }, 3, 4)).toEqual([1, GRID]); // 4 after 3: not late any more
  });

  it('a filter’s × and Show all tasks give it the focus; Clear filters the Filter button, whose panel stays open', async () => {
    await step(() => store.setFilters({ text: 'task', statuses: ['Late'] }));
    await click(labelled('Remove filter Late'));
    expect([edit.state().filters.statuses, at()]).toEqual([[], GRID]);
    await click(button('Show all tasks'));
    expect([edit.state().filters.text, at()]).toEqual(['', GRID]);
    await step(() => store.setFilters({ statuses: ['Late'] }));
    await click(filterButton());
    await click(button('Clear filters'));
    expect(edit.state().filters.statuses).toEqual([]);
    expect([focused() === filterButton(), filterButton().getAttribute('aria-expanded')]).toEqual([true, 'true']);
    await click(filterButton());
  });

  it('the Filter’s list has no name typed only on a major task’s row', async () => {
    await step(() => edit.load({ ...plan('Track'), tasks: [makeTask(1, { level: 1, assigned: ['Crew Z'] }), makeTask(2, { level: 2, assigned: ['Crew A'] })] }));
    await click(filterButton());
    expect(findAll(doc.body, (el) => el.classList.contains('filter-names')).map((el) => el.textContent.trim())).toEqual(['Crew A']);
    await click(filterButton());
  });
});
