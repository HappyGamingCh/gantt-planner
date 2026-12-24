import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Plan } from '../../src/engine/types';
import { CalendarTab, NOTHING_TYPED } from '../../src/ui/settings/CalendarTab';
import { ResourcesTab } from '../../src/ui/settings/ResourcesTab';
import { SettingsDialog } from '../../src/ui/settings/SettingsDialog';
import { resourceDrafts, type SettingsTab } from '../../src/store/settings';
import { useStore } from '../../src/store/store';
import { makeProject, makeTask } from '../engine/helpers';
import { load, small, state } from '../store/editHelpers';
import type { FakeElement } from './fakeDom';
import { key, mounted, rule, styles } from './mount';

const noop = () => {};
const count = (html: string, part: string) => html.split(part).length - 1;

const plan: Plan = {
  project: makeProject({ mode: 'Track', workingDays: [1, 2, 3, 4, 5, 6] }),
  tasks: [makeTask(1, { assigned: ['ACME'] }), makeTask(2, { assigned: ['acme', 'NewCo'] })],
  resources: [{ name: 'ACME', type: 'Contractor', color: '#0D9488' }, { name: 'Spare' }],
  holidays: [
    { date: '2026-12-31', description: 'New Year’s Eve' },
    { date: '2026-12-06', description: '' },
  ],
};

/** The Calendar tab's fields over the list, nothing typed. */
const fields = { typed: NOTHING_TYPED, onTyped: noop, addRow: { current: null } };

/** Markup of the dialog; React warns that its layout effects (showModal, focus) do nothing on the server. */
function dialogMarkup(tab: 'general' | 'calendar' | 'resources') {
  const quiet = vi.spyOn(console, 'error').mockImplementation(noop);
  try {
    return renderToStaticMarkup(createElement(SettingsDialog, { plan, tab }));
  } finally {
    quiet.mockRestore();
  }
}

describe('Settings dialog — SPEC §7.14', () => {
  it('three tabs; the one it was opened on is selected and its panel shown', () => {
    const html = dialogMarkup('calendar');
    expect(html).toContain('<h2');
    expect(html).toContain('>Settings</h2>');
    expect(html).toMatch(/role="tablist" aria-label="Settings"/);
    expect(count(html, 'role="tab"')).toBe(3);
    expect(html).toMatch(/role="tab" class="settings-tab" aria-selected="true"[^>]*>Calendar<\/button>/);
    expect(html).toMatch(/role="tab" class="settings-tab" aria-selected="false"[^>]*tabindex="-1"[^>]*>General<\/button>/);
    // All three panels are there, so what is typed in one stays while another shows; each tab names its own.
    const panels = (markup: string) => [...markup.matchAll(/<div class="settings-panel" role="tabpanel" id="([^"]+)" aria-labelledby="[^"]+-(\w+)"( hidden="")?>/g)].map(([, id, tab, hidden]) => ({ id, tab, shown: !hidden }));
    expect(panels(html).map((p) => [p.tab, p.shown])).toEqual([['general', false], ['calendar', true], ['resources', false]]);
    expect(panels(dialogMarkup('general')).map((p) => p.shown)).toEqual([true, false, false]);
    expect([...html.matchAll(/aria-controls="([^"]+)"/g)].map(([, id]) => id)).toEqual(panels(html).map((p) => p.id));
  });

  it('Calendar: the days Monday first, ticked as the project works; the last ticked day can’t be unticked', () => {
    const html = renderToStaticMarkup(
      createElement(CalendarTab, { project: plan.project, workingDays: [1, 2, 3, 4, 5, 6], onWorkingDays: noop, holidays: plan.holidays, onHolidays: noop, ...fields, holidaysLocked: false }),
    );
    const boxes = [...html.matchAll(/<input type="checkbox"[^>]*>/g)].map(([tag]) => [/aria-label="(\w+)"/.exec(tag)![1], tag.includes('checked=""')]);
    expect(boxes).toEqual([
      ['Monday', true],
      ['Tuesday', true],
      ['Wednesday', true],
      ['Thursday', true],
      ['Friday', true],
      ['Saturday', true],
      ['Sunday', false],
    ]);
    expect(html).toContain('6 working days a week.');
    expect(html).toContain('>Holidays (2)</legend>');
    expect(html).toContain('>Sun 6 Dec 2026</span>'); // listed as given: the dialog sorts its draft
    expect(html).toContain('not a working day anyway');
    expect(html).toContain('aria-label="Remove holiday 31 Dec 2026"');
    expect(html).toContain('The baseline stays as it is'); // Track mode
    const one = renderToStaticMarkup(createElement(CalendarTab, { project: plan.project, workingDays: [3], onWorkingDays: noop, holidays: [], onHolidays: noop, ...fields, holidaysLocked: false }));
    expect(one).toContain('<input type="checkbox" disabled="" aria-label="Wednesday" checked=""/>');
    expect(one).toContain('1 working day a week.');
  });

  it('Calendar: a Holidays sheet the app can’t write is read-only; unreadable Working Days are named', () => {
    const html = renderToStaticMarkup(
      createElement(CalendarTab, { project: plan.project, workingDays: [1, 2, 3, 4, 5], onWorkingDays: noop, holidays: [], onHolidays: noop, ...fields, holidaysLocked: true, unreadDays: 'weekdays' }),
    );
    expect(html).toContain('no Date header in row 1');
    expect(html).not.toContain('>Add</button>');
    expect(html).toContain('Working Days (“weekdays”) couldn’t be read');
  });

  it('Resources: each with its color, type and tasks; a name in use can’t be removed', () => {
    const drafts = resourceDrafts(plan);
    const html = renderToStaticMarkup(createElement(ResourcesTab, { drafts, onDrafts: noop, tasks: plan.tasks, locked: false, showProblems: false, focus: null }));
    expect(html).toContain('>Resources (3)</legend>');
    expect(html).toContain('aria-label="Color of ACME: #0D9488"');
    expect(html).toContain('>2 tasks</span>'); // ACME, any case
    expect(html).toContain('>Unused</span>');
    expect(html).toMatch(/aria-label="Remove ACME" title="Used by 2 tasks: remove it from them first" aria-disabled="true"/);
    expect(html).toMatch(/aria-label="Remove Spare" title="Remove" aria-disabled="false"/);
    const bad = renderToStaticMarkup(createElement(ResourcesTab, { drafts: [...drafts, { id: 9, name: 'acme' }], onDrafts: noop, tasks: plan.tasks, locked: false, showProblems: true, focus: null }));
    expect(bad).toContain('aria-invalid="true"');
    expect(bad).toContain('Another resource has this name');
    expect(renderToStaticMarkup(createElement(ResourcesTab, { drafts, onDrafts: noop, tasks: plan.tasks, locked: true, showProblems: false, focus: null }))).toContain('no Name header in row 1');
  });
});

describe('Settings dialog in use — SPEC §7.14', () => {
  const ui = mounted();
  /** The dialog on `tab`, opened over `plan`. */
  const open = async (tab: SettingsTab, plan = small()) => {
    load(plan);
    useStore.setState({ dialog: { kind: 'projectSettings', tab } });
    await ui.mount(createElement(SettingsDialog, { plan, tab }));
  };
  const isOpen = () => state().dialog !== null; // Apply, when it is not refused, closes it
  const go = (tab: string) => ui.send(ui.button(tab), 'click');
  const apply = () => ui.send(ui.button('Apply'), 'click');
  const shown = () => ui.classed('settings-tab').find((tab) => tab.getAttribute('aria-selected') === 'true')!.textContent;
  const reasons = () => ui.classed('settings-error').map((p) => p.textContent);

  it('the arrow keys go round the tabs: no tab takes the focus into its fields', async () => {
    await open('calendar');
    const seen: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      await ui.send(ui.button(shown()), 'keydown', key('ArrowLeft'));
      seen.push([shown(), ui.focused.at(-1)]);
    }
    expect(seen).toEqual([['General', 'General'], ['Resources', 'Resources'], ['Calendar', 'Calendar']]);
  });

  it('working hours that can’t be: Apply scrolls the reason into view, from another tab too', async () => {
    await open('general', { ...small(), project: makeProject({ time: { unit: 'Hours', hoursPerDay: 8, workStart: 8 * 60 } }) });
    await ui.type(ui.field('Hours per day'), '19');
    for (const tab of ['General', 'Resources']) {
      ui.scrolled.length = 0;
      await go(tab);
      await apply();
      expect([shown(), ui.scrolled, isOpen()]).toEqual(['General', ['The working day ends after midnight'], true]);
    }
  });

  // 8 typed over the 8 shown is no new value for React, so only the browser's own event tells of it.
  it.each([
    ['Hours per day', '8', { workStart: '8', break: 'lunch' }],
    ['Work starts at', '08:00', { hoursPerDay: 'eight', break: 'lunch' }],
  ] as const)('%s typed again to the value it shows: the file’s unreadable text there goes, that of fields only looked at stays (§4.7)', async (field, value, left) => {
    const project = makeProject({ workingDaysText: '7 days a week', time: { unit: 'Hours', hoursPerDay: 8, workStart: 8 * 60 }, timeText: { hoursPerDay: 'eight', workStart: '8', break: 'lunch' } });
    await open('general', { ...small(), project });
    await ui.type(ui.field(field), value);
    await go('Calendar');
    await apply();
    expect([isOpen(), state().plan!.project.workingDaysText, state().plan!.project.timeText]).toEqual([false, '7 days a week', left]);
  });

  it('a time typed over itself sends no input event at all: its digits are the answer (§7.14); Tab through it is none', async () => {
    const project = makeProject({ time: { unit: 'Hours', hoursPerDay: 8, workStart: 8 * 60 }, timeText: { workStart: '8 am', break: 'lunch' } });
    for (const [typed, left] of [['Tab', { workStart: '8 am', break: 'lunch' }], ['0', { break: 'lunch' }]] as const) {
      await open('general', { ...small(), project });
      await ui.send(ui.field('Work starts at'), 'keydown', key(typed));
      await apply();
      expect([isOpen(), state().plan!.project.timeText], typed).toEqual([false, left]);
    }
  });

  it('Hours per day is a text box: over a number box the wheel would change the hours instead of scrolling the tab', async () => {
    await open('general', { ...small(), project: makeProject({ time: { unit: 'Hours', hoursPerDay: 8, workStart: 8 * 60 } }) });
    expect(ui.field('Hours per day').getAttribute('type')).toBeNull();
    await ui.type(ui.field('Hours per day'), '10');
    await apply();
    expect([isOpen(), state().plan!.project.time?.hoursPerDay]).toEqual([false, 10]);
  });

  it('the Break times look like the other fields, and a check row’s fill ends with the panel: no sideways scroll bar (§7.2)', () => {
    expect(styles('common/controls.css').match(/:where\(\.field input, \.field select, \.settings-break input,/g)).toHaveLength(4); // the skin: at rest, hover, focus, off
    expect(rule('settings/Settings.css', '.settings-break input')).toContain('height: var(--control-h-lg);');
    expect(rule('settings/Settings.css', '.settings-panel .check')).toBe('margin-inline: calc(-1 * var(--sp-1)); padding-inline: var(--sp-1);');
  });

  it('a Project start typed only in part is refused at its field, from any tab; a cleared one keeps the old date', async () => {
    await open('general');
    const start = ui.field('Project start');
    await ui.typeInPart(start);
    await apply();
    await go('Calendar');
    await apply();
    expect([shown(), isOpen()]).toEqual(['General', true]);
    expect(ui.asked).toEqual(['Project start', 'Project start']); // the browser says why there, and gives it the focus
    await ui.type(start, '');
    await apply();
    expect([isOpen(), state().plan!.project.projectStart]).toEqual([false, '2026-11-02']);
  });

  it('a holiday typed but not added stays while another tab shows, and Apply adds it in the same undo step', async () => {
    await open('calendar');
    await ui.type(ui.field('From'), '2026-11-04');
    await ui.type(ui.field('To'), '2026-11-05');
    await ui.type(ui.field('Description'), 'Site closed');
    await go('General');
    await ui.type(ui.field('Project name'), 'Pump works');
    await go('Calendar');
    expect(['From', 'To', 'Description'].map((label) => ui.field(label).value)).toEqual(['2026-11-04', '2026-11-05', 'Site closed']);
    await apply();
    expect(isOpen()).toBe(false);
    expect(state().plan).toMatchObject({
      project: { name: 'Pump works' },
      holidays: [{ date: '2026-11-04', description: 'Site closed' }, { date: '2026-11-05', description: 'Site closed' }],
    });
    expect(state().undo).toHaveLength(1);
  });

  it('a holiday that can’t be added is refused with the reason under it, by Add, Enter and Apply alike', async () => {
    await open('calendar');
    const [from, to] = [ui.field('From'), ui.field('To')];
    await ui.type(from, '2026-11-09');
    await ui.typeInPart(to);
    const incomplete = ['Enter a complete date, or clear every part'];
    await ui.send(ui.button('Add'), 'click');
    expect([reasons(), from.value]).toEqual([incomplete, '2026-11-09']); // not a holiday of one day, with the boxes emptied
    await ui.send(to, 'keydown', key('Enter'));
    expect([reasons(), ui.classed('holiday-list').length]).toEqual([incomplete, 0]);
    await go('Resources');
    await apply();
    expect([shown(), ui.focused.at(-1), reasons(), isOpen()]).toEqual(['Calendar', 'To (optional)', incomplete, true]);
    await ui.type(to, '2026-11-06');
    await apply();
    expect([ui.focused.at(-1), reasons(), isOpen()]).toEqual(['To (optional)', ['The end date is before the start date'], true]); // at the wrong one of the two

    await ui.type(from, '');
    await ui.type(to, '');
    await ui.type(ui.field('Description'), 'Site closed');
    await apply();
    expect([ui.focused.at(-1), reasons(), isOpen()]).toEqual(['From', ['Choose a date'], true]);
    await ui.type(ui.field('Description'), '');
    await apply();
    expect([isOpen(), state().plan!.holidays]).toEqual([false, []]);
  });

  it('a resource name that can’t be: Apply brings up its field and scrolls the reason under it into view, from another tab too', async () => {
    await open('resources', { ...small(), resources: [{ name: 'Crew A' }, { name: 'Crew B' }] });
    await ui.type(ui.classed('resource-name')[1]!, 'Crew B, Crew C');
    for (const tab of ['Resources', 'General']) {
      ui.scrolled.length = 0;
      await go(tab);
      await apply();
      expect([shown(), ui.focused.at(-1), ui.scrolled, isOpen()]).toEqual(['Resources', 'Name', ['A name can’t contain , or ; (they separate names in Assigned)'], true]);
    }
  });

  it('Esc with a color palette open closes the palette, wherever in the dialog the focus is; the next one is the dialog’s', async () => {
    await open('resources', { ...small(), resources: [{ name: 'Crew A' }, { name: 'Crew B' }] });
    const swatch = ui.classed('swatch-button')[1]!;
    const palettes = () => ui.classed('resource-palette');
    const esc = async (on: FakeElement) => (await ui.send(on, 'keydown', key('Escape'))).defaultPrevented; // else the browser asks the dialog to close
    // A color, a button of the dialog, the dialog itself (after a click beside the fields)
    for (const on of [() => palettes()[0]!.children[2]!, () => ui.button('Apply'), () => ui.classed('dialog-settings')[0]!]) {
      await ui.send(swatch, 'click');
      expect(palettes()).toHaveLength(1);
      expect([await esc(on()), palettes().length, ui.focused.at(-1)]).toEqual([true, 0, 'Color of Crew B: #0D9488']);
      expect(await esc(swatch)).toBe(false);
    }
    await ui.send(swatch, 'click');
    await go('General');
    expect(await esc(ui.button('General'))).toBe(false); // the palette is out of sight
    await go('Resources');
    await ui.send(ui.named('Remove Crew B'), 'click'); // its palette goes with it
    expect(await esc(ui.named('Remove Crew A'))).toBe(false);
  });

  it('after a removal the next row’s × has the focus, at the end the last row’s, then the button that adds one', async () => {
    const holidays = [1, 2, 3].map((d) => ({ date: `2026-12-0${d}`, description: '' }));
    await open('calendar', { ...small(), holidays, resources: [{ name: 'Crew A' }, { name: 'Crew B' }] });
    const remove = async (label: string) => {
      await ui.send(ui.named(label), 'click');
      return ui.focused.at(-1);
    };
    /** Whether Enter clicks the button: the first press, and what the browser repeats while it is held down. */
    const clicks = async (label: string) => [
      !(await ui.send(ui.named(label), 'keydown', key('Enter'))).defaultPrevented,
      !(await ui.send(ui.named(label), 'keydown', key('Enter', { repeat: true }))).defaultPrevented,
    ];
    expect(await remove('Remove holiday 2 Dec 2026')).toBe('Remove holiday 3 Dec 2026');
    expect(await clicks('Remove holiday 3 Dec 2026')).toEqual([true, false]); // or a long press removes this one too
    expect(await remove('Remove holiday 3 Dec 2026')).toBe('Remove holiday 1 Dec 2026');
    expect(await remove('Remove holiday 1 Dec 2026')).toBe('Add');
    await go('Resources');
    expect(await remove('Remove Crew A')).toBe('Remove Crew B');
    expect(await clicks('Remove Crew B')).toEqual([true, false]);
    expect(await remove('Remove Crew B')).toBe('Add resource');
  });

  it('a Project Start on a day off: the option names the working days its tasks start on, the old one and the new', async () => {
    await open('general', { ...small(), project: makeProject({ projectStart: '2026-11-01', workingDays: [1, 2, 3, 4, 5, 6] }) }); // a Sunday
    await ui.type(ui.field('Project start'), '2026-11-02'); // the Monday they start on already
    expect(ui.classed('check')).toEqual([]);
    await ui.type(ui.field('Project start'), '2026-11-08'); // the next Sunday
    expect(ui.classed('check')[0]!.textContent).toBe('Also move 2 tasks that start on 02 Nov 26 to 09 Nov 26 (linked tasks follow)');
  });

  it('the focus ring of a color swatch shows on the color in use too (§7.2)', () => {
    expect(rule('settings/Settings.css', '.swatch-button:focus-visible')).toBe('outline-color: var(--focus);');
    const css = styles('settings/Settings.css');
    expect(css.indexOf('.swatch-button:focus-visible')).toBeGreaterThan(css.indexOf(".swatch-button[aria-pressed='true']")); // the later of two equals wins
  });
});
