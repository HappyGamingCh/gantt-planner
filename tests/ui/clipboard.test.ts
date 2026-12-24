import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isOneValue } from '../../src/store/paste';
import { useStore, type State } from '../../src/store/store';
import { dateBoxValue } from '../../src/ui/common/dateBox';
import { Dialog } from '../../src/ui/common/Dialog';
import { GRID_ID } from '../../src/ui/common/focus';
import { ToastHost, toastMs } from '../../src/ui/common/Toast';
import { clipboardFree, useClipboard, type KeyboardAt } from '../../src/ui/grid/useClipboard';
import { ids, load, small, state } from '../store/editHelpers';
import { mounted } from './mount';

// When Ctrl+C and Ctrl+V are the grid's, and what they do in a date box (SPEC §7.15). The clipboard itself needs a browser.

const NOWHERE: KeyboardAt = { field: false, sheet: false, menu: false, editing: false };

describe('the grid takes the keys', () => {
  beforeEach(() => load(small()));

  it('in the main view, wherever the focus is but in a field, a panel, a menu or an editor', () => {
    expect(clipboardFree(state(), NOWHERE)).toBe(true);
    for (const where of ['field', 'sheet', 'menu', 'editing'] as const) expect(clipboardFree(state(), { ...NOWHERE, [where]: true }), where).toBe(false);
  });

  it('not without a plan, in the report, under a dialog or while a file opens', () => {
    const free = (fields: Partial<State>) => clipboardFree({ ...state(), ...fields }, NOWHERE);
    expect(free({ plan: null })).toBe(false);
    expect(free({ view: 'report' })).toBe(false);
    expect(free({ dialog: { kind: 'paste', rows: [] } })).toBe(false);
    expect(free({ busy: 'opening' })).toBe(false);
    expect(free({ busy: 'saving' })).toBe(true); // a save takes the plan as it was when it started
  });
});

it('a task’s name box keeps one value; a list or a table goes into the plan', () => {
  expect(['', 'Leak test', 'Leak test\r\n', '\t\tLeak test\t\r\n', '"two\nlines"'].map(isOneValue)).toEqual([true, true, true, true, true]);
  expect(['Leak test\r\nDry out\r\n', 'Leak test\t2'].map(isOneValue)).toEqual([false, false]);
});

describe('on the page', () => {
  const { classed, focused, mount, named, send } = mounted();
  beforeEach(() => load(small()));
  afterEach(() => useStore.setState({ dialog: null, toast: null }));

  it('a list pasted in a task’s name box goes below it, and the keyboard back to the grid: the box is gone', async () => {
    const Grid = () => {
      useClipboard({ active: null, columns: [], mode: 'Plan', editing: true });
      return createElement('div', { id: GRID_ID, 'aria-label': 'Tasks' }, createElement('input', { 'aria-label': 'Name of task 2' }));
    };
    await mount(createElement(Grid));
    const box = Object.assign(named('Name of task 2'), { dataset: { taskName: '2' } });
    Object.defineProperty(document, 'activeElement', { value: box, configurable: true });
    const event = await send(box, 'paste', { clipboardData: { getData: () => 'Leak test\r\nDry out\r\n' } } as object);
    expect(event.defaultPrevented).toBe(true);
    expect(ids()).toEqual([1, 2, 5, 6, 3, 4]);
    expect(focused).toEqual(['Tasks']);
  });

  it('what a paste into an open dialog says is over the dialog, not on the page behind it', async () => {
    useStore.setState({ dialog: { kind: 'about' }, toast: { id: 1, message: '“TBA” is not a date', action: { label: 'Undo', run: () => {} } } });
    const about = createElement(Dialog, { title: 'About', children: '', actions: [], onCancel: () => {} });
    await mount(createElement('main', null, createElement(ToastHost), about));
    const said = () => classed('toast').map((el) => [el.parentNode!.parentNode!.localName, el.textContent]);
    expect(said()).toEqual([['dialog', '“TBA” is not a date']]); // without Undo, which acts on the page
    await act(async () => useStore.setState({ dialog: null }));
    expect(said()).toEqual([['main', '“TBA” is not a dateUndo']]);
  });
});

describe('Ctrl+V in a date box', () => {
  const NEAR = '2026-11-02';
  it('takes a date as people and Excel write it', () => {
    for (const text of ['2026-11-09', '09-11-26', '9 Nov 26\r\n', '9/11/2026', '9 พ.ย. 69']) expect(dateBoxValue(text, NEAR), text).toEqual({ value: '2026-11-09' });
    expect(dateBoxValue('11/25/2026', NEAR)).toEqual({ value: '2026-11-25' });
    expect(dateBoxValue('2026-11-09 13:00', NEAR)).toEqual({ value: '2026-11-09' }); // a box without a time
  });

  it('a box with a time takes the time too, or the day’s own', () => {
    expect(dateBoxValue('2026-11-09 13:30', NEAR, '08:00')).toEqual({ value: '2026-11-09T13:30' });
    expect(dateBoxValue('9 Nov 26', NEAR, '17:00')).toEqual({ value: '2026-11-09T17:00' });
  });

  it('leaves the box as it is and says why for anything else', () => {
    expect(dateBoxValue('TBA', NEAR)).toEqual({ message: '“TBA” is not a date' });
    expect(dateBoxValue('', NEAR)).toEqual({ message: 'Nothing to paste: copy the date again' });
    expect(dateBoxValue('9 Nov 26\r\n10 Nov 26\r\n', NEAR)).toEqual({ message: 'This box takes one date: copy one cell' });
  });
});

it('a long toast stays longer, up to 12 seconds', () => {
  expect([toastMs('Saved'), toastMs('x'.repeat(60)), toastMs('x'.repeat(100)), toastMs('x'.repeat(900))]).toEqual([4000, 4000, 6000, 12000]);
});
