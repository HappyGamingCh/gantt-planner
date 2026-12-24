import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '../../src/engine/types';
import { emptyLayout } from '../../src/excel/read';
import { createTemplate } from '../../src/excel/template';
import type { FileSession } from '../../src/store/state';
import { useStore, type State } from '../../src/store/store';
import { Header, ModeSwitch } from '../../src/ui/header/Header';
import { makeProject } from '../engine/helpers';
import { load, small, state } from '../store/editHelpers';
import { setText, type FakeElement } from './fakeDom';
import { key, mounted, rule } from './mount';

const render = (mode: 'Plan' | 'Track') => renderToStaticMarkup(createElement(ModeSwitch, { mode }));

describe('header mode switch — SPEC §7.1, §7.4', () => {
  it('each option names its purpose in a tooltip and keeps its plain text (the icon is aria-hidden)', () => {
    const html = render('Track');
    expect(html).toContain('title="Plan mode: build and adjust the baseline (dates, durations, links)" role="radio" aria-checked="false"');
    expect(html).toContain('title="Track mode: update progress against the baseline" role="radio" aria-checked="true"');
    // QA reads the lit option's textContent: an svg (no text) and the label
    expect(html).toMatch(/aria-checked="true" tabindex="0"><svg[^>]*aria-hidden="true"[^>]*>.*?<\/svg>Track<\/button>/);
  });

  it('Track: neutral switch and a "Baseline locked" caption the group points at', () => {
    const html = render('Track');
    expect(html).toContain('<div class="mode-switch mode-switch-track">');
    expect(html).toContain('<div class="segmented segmented-mode" role="radiogroup" aria-label="Mode" aria-describedby="mode-caption">');
    expect(html).toMatch(/<span id="mode-caption" class="mode-caption"><svg[^>]*>.*?<\/svg>Baseline locked<\/span>/);
  });

  it('Plan: the violet switch and an "Editing the baseline" pill', () => {
    const html = render('Plan');
    expect(html).toContain('<div class="mode-switch mode-switch-plan">');
    expect(html).toMatch(/aria-checked="true" tabindex="0"><svg[^>]*>.*?<\/svg>Plan<\/button>/);
    expect(html).toMatch(/<span id="mode-caption" class="mode-caption mode-caption-plan"><svg[^>]*>.*?<\/svg>Editing the baseline<\/span>/);
  });
});

describe('header in use — SPEC §7.4, §10', () => {
  const ui = mounted();
  /** The header over the small plan with these project fields, opened from `file`. */
  const show = async (project: Partial<Project> = {}, file: Partial<FileSession> = {}) => {
    load({ ...small(), project: makeProject(project) });
    useStore.setState({ file: { name: 'plan.xlsx', workbook: createTemplate(), layout: emptyLayout(), splits: false, ...file }, savedAt: null, busy: null, fallback: false });
    await ui.mount(createElement(Header));
  };
  const set = (fields: Partial<State>) => act(async () => useStore.setState(fields));
  const off = (button: FakeElement) => [button.getAttribute('aria-disabled'), button.hasAttribute('disabled')];

  describe('Today', () => {
    const listeners = new Map<string, () => void>();
    beforeEach(() => {
      const listen = (type: string, run: unknown) => void listeners.set(type, run as () => void);
      vi.spyOn(window, 'addEventListener').mockImplementation(listen);
      vi.spyOn(document, 'addEventListener').mockImplementation(listen);
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    });
    afterEach(() => vi.useRealTimers());
    const hint = () => ui.classed('status-date-hint').map((el) => el.textContent);
    const statusDate = () => state().plan!.project.statusDate;

    it('follows the clock in a window left open overnight: the hint, whether it is off, and the day it sets', async () => {
      vi.setSystemTime(new Date(2026, 11, 23, 23, 59, 30));
      await show({ statusDate: '2026-12-23' });
      const today = ui.button('Today');
      expect([hint(), off(today)]).toEqual([[], ['true', false]]);
      await act(async () => void vi.advanceTimersByTime(60_000)); // midnight goes by, nothing is touched
      expect([hint(), off(today)]).toEqual([['Today is 24 Dec'], ['false', false]]);
      await ui.send(today, 'click');
      expect([statusDate(), hint(), off(today)]).toEqual(['2026-12-24', [], ['true', false]]);

      for (const [i, event] of ['focus', 'visibilitychange'].entries()) {
        vi.setSystemTime(new Date(2026, 11, 25 + i, 7, 0)); // the computer slept: the next look at the window counts
        await act(async () => listeners.get(event)!());
        expect(hint()).toEqual([`Today is ${25 + i} Dec`]);
      }
      vi.setSystemTime(new Date(2026, 11, 27, 0, 0, 10)); // seconds after midnight, before the timer
      await ui.send(today, 'click');
      expect(statusDate()).toBe('2026-12-27');
    });

    it('the today line of the chart moves on with it (§7.8)', async () => {
      const { MainView } = await import('../../src/ui/main/MainView'); // once the fake DOM is in place, for react-dom
      vi.setSystemTime(new Date(2026, 11, 23, 23, 59, 30));
      load({ ...small(), project: makeProject({ mode: 'Track', statusDate: '2026-12-23' }) });
      await ui.mount(createElement(MainView));
      const line = () => ui.classed('today-line').length > 0;
      expect(line()).toBe(false); // today is the status date, which has its own
      await act(async () => void vi.advanceTimersByTime(60_000));
      expect(line()).toBe(true);
    });

    it('does nothing when it is today already', async () => {
      vi.setSystemTime(new Date(2026, 11, 23, 9, 0));
      await show({ statusDate: '2026-12-23' });
      await ui.send(ui.button('Today'), 'click');
      expect(state()).toMatchObject({ undo: [], dirty: false });
    });
  });

  it('Save that is off keeps the focus (aria-disabled, never disabled) and a click on it does nothing', async () => {
    await show({}, { handle: {} as FileSystemFileHandle, splits: true }); // Save over it asks first: seen by its dialog
    const save = ui.button('Save');
    expect(off(save)).toEqual(['true', false]);
    await ui.send(save, 'click');
    expect(state().dialog).toBeNull();
    await set({ dirty: true });
    expect(off(save)).toEqual(['false', false]);
    await ui.send(save, 'click');
    expect(state().dialog?.kind).toBe('splits');
    await set({ dialog: null, busy: 'saving' });
    expect(off(save)).toEqual(['true', false]);
  });

  it('renaming the project by keyboard ends with the focus on its name; a click elsewhere takes it there', async () => {
    await show({ name: 'Pump works' });
    const name = () => ui.classed('name-button')[0]!;
    const rename = async (value: string, leave: (box: FakeElement) => Promise<unknown>) => {
      await ui.send(name(), 'click');
      const [box] = ui.classed('name-input');
      setText(box!, value);
      ui.focused.length = 0;
      await leave(box!);
      return [name().textContent, ui.focused];
    };
    expect(await rename('Pump works 2', async (box) => expect((await ui.send(box, 'keydown', key('Enter'))).defaultPrevented).toBe(true))).toEqual(['Pump works 2', ['Pump works 2']]);
    expect((await ui.send(name(), 'keydown', key('Enter', { repeat: true }))).defaultPrevented).toBe(true); // that press, held down, doesn't open the box again
    expect(await rename('Pump works 3', (box) => ui.send(box, 'keydown', key('Escape')))).toEqual(['Pump works 2', ['Pump works 2']]);
    const ctrlS = async (box: FakeElement) => {
      await ui.send(box, 'keydown', key('ห', { code: 'KeyS', ctrlKey: true })); // on a Thai layout; the window saves what is typed by leaving the box
      await ui.send(box, 'focusout');
    };
    expect(await rename('Pump works 4', ctrlS)).toEqual(['Pump works 4', ['Pump works 4']]);
    expect(await rename('Pump works 5', (box) => ui.send(box, 'focusout'))).toEqual(['Pump works 5', []]);
  });

  it('the file chip and Save tell a plan that is in its file from one that is not', async () => {
    await show({}, { name: 'sample-project.xlsx' });
    const said = () => [ui.classed('file-chip')[0]!.textContent.replace(/\d\d:\d\d/, 'hh:mm'), ui.button('Save').getAttribute('aria-disabled') === 'true' ? 'Save off' : 'Save on'];
    expect(said()).toEqual(['sample-project.xlsx·Not saved yet', 'Save on']);
    const file = { ...state().file!, name: 'plan.xlsx' };
    await set({ file }); // opened without a handle, as in fallback mode (§3.5)
    expect(said()).toEqual(['plan.xlsx·Saved', 'Save off']);
    await set({ dirty: true });
    expect(said()).toEqual(['plan.xlsx·Unsaved changes', 'Save on']);
    await set({ dirty: false, savedAt: new Date() }); // a download: the app can't tell whether it reached the disk
    expect(said()).toEqual(['plan.xlsx·Downloaded hh:mm', 'Save on']);
    await set({ file: { ...file, handle: {} as FileSystemFileHandle } });
    expect(said()).toEqual(['plan.xlsx·Saved hh:mm', 'Save off']);
    await set({ savedAt: null });
    expect(said()).toEqual(['plan.xlsx·Saved', 'Save off']);
  });

  it('an hours plan’s date and time make room for the file chip in a narrow window: their label goes, for the eye only', async () => {
    await show({ time: { unit: 'Hours', hoursPerDay: 8, workStart: 8 * 60 } });
    const [hours] = ui.classed('status-date');
    expect([hours!.className, hours!.children[0]!.textContent, hours!.children[0]!.getAttribute('for')]).toEqual(['status-date status-date-hours', 'Status date', 'status-date']);
    const css = (selector: string, media?: string) => rule('header/Header.css', selector, media);
    expect(css('.status-date-hours .status-date-label', 'max-width: 1199px')).toBe('position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%);');
    expect(css('.header', 'max-width: 1099px')).toBe('gap: var(--sp-3);');
    expect(css('.header-actions', 'max-width: 1099px')).toBe('gap: 6px;');
    expect(css('.file-chip > :not(.file-name, .file-opening, .file-hint)')).toBe('flex: none;'); // the names give way, never the save state
    await set({ busy: 'opening', opening: 'Annual shutdown.xlsx' });
    expect(ui.classed('file-opening').map((el) => el.textContent)).toEqual(['Opening Annual shutdown.xlsx…']);
    await show(); // a days plan keeps it
    expect(ui.classed('status-date')[1]!.className).toBe('status-date');
  });
});
