import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Plan, TimeSettings } from '../../src/engine/types';
import { parseTable } from '../../src/excel/clipboardText';
import { pasteRows, pasteState } from '../../src/store/pasteTasks';
import { useStore } from '../../src/store/store';
import { PasteDialog } from '../../src/ui/paste/PasteDialog';
import { AS_FOUND, previewOf, withUse, type Choices, type Preview } from '../../src/ui/paste/preview';
import { makeProject, makeTask } from '../engine/helpers';
import { ids, load, result, small, state, task } from '../store/editHelpers';
import { lines, select } from '../store/pasteHelpers';
import type { FakeElement } from './fakeDom';
import { key, mounted } from './mount';

// The Paste dialog (SPEC §7.15): what it reads, shows and says before anything is added.

const see = (text: string, choices: Partial<Choices> = {}): Preview => previewOf(pasteState()!, null, parseTable(text), { ...AS_FOUND, ...choices });
const says = (p: Preview) => p.notes.map((n) => (n.tone === 'info' ? n.text : `${n.tone}: ${n.text}`));
const uses = (p: Preview) => p.columns.map((c) => c.use);
const table = (p: Preview) => p.lines.map((l) => l.cells.map((c) => (c.tone ? `${c.tone}: ${c.text}` : c.text)));

beforeEach(() => load(small()));

describe('what the tasks will get', () => {
  it('a plain table: each column named, the tasks as the plan calculates them', () => {
    const p = see(lines('No. | Activity | Start | Days | Finish', '1 | Leak test | 09-11-26 | 2 | 10-11-26', '2 | Dry out | 11-11-26 | 1 | 11-11-26'));
    expect(p.columns).toEqual([
      { index: 0, name: 'No.', use: 'id' },
      { index: 1, name: 'Activity', use: 'name' },
      { index: 2, name: 'Start', use: 'plannedStart' },
      { index: 3, name: 'Days', use: 'plannedDuration' },
      { index: 4, name: 'Finish', use: 'plannedFinish' },
    ]);
    expect(table(p)).toEqual([
      ['1', 'Leak test', '09 Nov 26', '2d', '10 Nov 26'],
      ['2', 'Dry out', '11 Nov 26', '1d', '11 Nov 26'],
    ]);
    expect(says(p)).toEqual(['They go at the end.', 'Dates: 9 Nov 2026 to 11 Nov 2026.']);
  });

  it('is what the paste makes', () => {
    const p = see(lines('Activity | Crew | Start | Finish | Days', 'Leak test | Acme | 09-11-26 | 13-11-26 | 3', 'Dry out | | | 20-11-26 |', 'Box up | | TBA | | 2'));
    pasteRows(p.read.rows, { seen: true, leftOut: 0 });
    expect([5, 6, 7].map((id) => [result(id).plannedStart, result(id).plannedDuration, result(id).plannedFinish])).toEqual([
      ['2026-11-09', 3, '2026-11-11'],
      ['2026-11-20', 1, '2026-11-20'],
      ['2026-11-02', 2, '2026-11-03'],
    ]);
    expect(table(p)).toEqual([
      ['Leak test', 'Acme', '09 Nov 26', 'changed: 13 Nov → 11 Nov 26', '3d'],
      ['Dry out', '', 'default: 20 Nov 26', '20 Nov 26', 'default: 1d'],
      ['Box up', '', 'unreadable: TBA → 02 Nov 26', 'default: 03 Nov 26', '2d'],
    ]);
    expect(says(p)).toEqual([
      'They go at the end.',
      'Dates: 9 Nov 2026 to 20 Nov 2026.',
      "error: 1 cell can't be read (red): the task gets the value after the arrow.",
      "warning: 1 finish will differ from Excel because Duration is used. Set Duration to Don't use to keep the dates.",
      'New assignee: Acme.',
    ]);
  });

  it('Duration set to Don’t use: the dates stay as in Excel', () => {
    const p = see(lines('Activity | Start | Finish | Days', 'Leak test | 09-11-26 | 13-11-26 | 3'), { columns: [[3, '']] });
    expect(table(p)).toEqual([['Leak test', '09 Nov 26', '13 Nov 26', 'unused: 3']]);
    expect(says(p)).toEqual(['It goes at the end.', 'Dates: 9 Nov 2026 to 13 Nov 2026.']);
  });

  it('links and non-working days that move a start are marked and explained', () => {
    const p = see(lines('No. | Activity | Start | Days | Predecessors', '1 | Leak test | 09-11-26 | 2 |', '2 | Dry out | 16-11-26 | 1 | 1', '3 | Box up | 17-11-26 | 1 | 9'));
    expect(table(p).map((r) => [r[2], r[4]])).toEqual([
      ['09 Nov 26', ''],
      ['changed: 16 Nov → 11 Nov 26', '1'],
      ['17 Nov 26', 'changed: 9'],
    ]);
    expect(says(p).slice(2)).toEqual(['1 start will differ from Excel: links and non-working days set it.', 'warning: 1 link is left out: a link must name one task of the list, and no major task.']);
  });

  it('a finish that would differ without the duration too: the true reason, no advice', () => {
    load({ ...small(), project: makeProject({ workingDays: [1, 2, 3, 4, 5, 6] }) });
    // Task 6 ends on a Sunday, Task 7 before its start; Task 5 has a duration that says something else.
    const p = see(lines('Activity | Start | Days | Finish', 'Leak test | 09-11-26 | 2 | 12-11-26', 'Dry out | 09-11-26 | 6 | 15-11-26', 'Box up | 09-11-26 | | 06-11-26'));
    expect(table(p).map((r) => r[3])).toEqual(['changed: 12 Nov → 10 Nov 26', 'changed: 15 Nov → 14 Nov 26', 'changed: 6 Nov → 09 Nov 26']);
    expect(says(p).slice(2)).toEqual([
      "warning: 1 finish will differ from Excel because Duration is used. Set Duration to Don't use to keep the dates.",
      '2 finishes will differ from Excel: the start, links and non-working days set them.',
    ]);
  });

  it('durations that are rounded: the copied one in front, and a line', () => {
    const p = see(lines('Activity | Days', 'Leak test | 0.2', 'Dry out | 1.3', 'Box up | 2'));
    expect(table(p).map((r) => r[1])).toEqual(['changed: 0.2d → 0d', 'changed: 1.3d → 1.5d', '2d']);
    expect(says(p)).toEqual(['They go at the end.', 'warning: 2 durations are rounded to half days.']);
  });

  it('a Level and links that can’t be read are red', () => {
    const p = see(lines('Level | No. | Activity | Days | Predecessors', '1 | 1 | Pump | 2 |', '#REF! | 2 | Dry out | 1 | #N/A'));
    expect(table(p)[1]).toEqual(['unreadable: #REF! → 1', '2', 'Dry out', '1d', 'unreadable: #N/A']);
    expect(says(p)).toContain("error: 2 cells can't be read (red): the task gets the value after the arrow.");
  });

  it('links without the row numbers: which column to set, if there is one', () => {
    const line = (p: Preview) => says(p).filter((s) => s.includes('left out'));
    const text = lines('Ref | Activity | Men | Predecessors', '11 | Leak test | 2 |', '12 | Dry out | 3 | 11');
    expect(line(see(text))).toEqual(['warning: 1 link is left out: set the column with the row numbers to No. (for links).']);
    expect(line(see(text, withUse(AS_FOUND, 0, 'id')))).toEqual([]); // as told
    load({ ...small(), tasks: [makeTask(1, { extra: { Item: 'P-1' } })] }); // under a name of the plan's own
    const own = see(lines('Item | Activity | Days | Predecessors', '1 | Leak test | 2 |', '2 | Dry out | 1 | 1'));
    expect([own.columns[0]!.use, line(own)]).toEqual(['extra:Item', ['warning: 1 link is left out: set the column with the row numbers to No. (for links).']]);
    const none = ['warning: 1 link is left out: no column is set to No. (for links).'];
    expect(line(see(lines('Tag | Activity | Men | Predecessors', 'P-1 | Leak test | 2 |', 'P-2 | Dry out | 3 | 11')))).toEqual(none);
    // The numbers are the Levels: 2 names one task, but not by a No. column.
    expect(line(see(lines('No. | Activity | Days | Predecessors', '1 | Pump | |', '1.1 | Leak test | 1 |', '2 | Dry out | 1 |', '3 | Box up | 1 | 2')))).toEqual(none);
  });

  it('links that can’t be read are counted apart from links to no pasted task', () => {
    const line = (...rows: string[]) => says(see(lines(...rows))).filter((s) => s.includes('left out'));
    expect(line('No. | Activity | Predecessors', '1 | Leak test |', '2 | Dry out | 1SF', '3 | Box up | 2FS+1 wk', '4 | Paint | 3FS+50%, 2', '5 | Start up | 4FS+8 hrs; 9')).toEqual([
      "warning: 4 links are left out: they can't be read.",
      'warning: 1 link is left out: a link must name one task of the list, and no major task.',
    ]);
    expect(line('No. | Activity | Predecessors', '1 | Pump |', '1.1 | Leak test |', '1.2 | Dry out | 1.1')).toEqual(["warning: 1 link is left out: it can't be read."]); // No. is the Level
    for (const unit of ['h', 'weeks']) expect(line(`No. | Activity | Duration (${unit}) | Predecessors`, '1 | Leak test | 8 |', '2 | Dry out | 8 | 1FS+4'), unit).toEqual(["warning: 1 link is left out: it can't be read."]); // none of this plan's
  });

  it('major tasks are bold with their tasks indented, and what was copied for them is replaced, never red', () => {
    const p = see(lines('Activity | Start | Days', 'Pump | TBA |', 'Remove | 09-11-26 | 2', 'Refit | 12-11-26 | 1'), { majors: true });
    expect(p.lines.map((l) => [l.major, l.indent])).toEqual([[false, 0], [false, 0], [false, 0]]); // TBA is a value: no row with only a name
    const q = see(lines('Activity | Start | Days', 'Pump | |', 'Remove | 09-11-26 | 2', 'Refit | 12-11-26 | 1'));
    expect(q.lines.map((l) => [l.major, l.indent])).toEqual([[true, 0], [false, 1], [false, 1]]);
    expect([q.read.headings, q.majors]).toEqual([1, true]);
    expect(table(q)[0]).toEqual(['Pump', 'default: 09 Nov 26', 'default: 4d']);
    expect(see(lines('Activity | Start | Days', 'Pump | |', 'Remove | 09-11-26 | 2'), { majors: false }).lines[0]!.major).toBe(false);
    const levels = see(lines('Level | Activity | Start | Days', '1 | Pump | TBA | 9', '2 | Remove | 09-11-26 | 2'));
    expect(table(levels)[0]).toEqual(['1', 'Pump', 'default: 09 Nov 26', 'changed: 9d → 2d']);
    expect(says(levels).some((n) => n.includes("can't be read"))).toBe(false);
  });
});

describe('what it says', () => {
  it('where the tasks go', () => {
    const text = lines('Activity | Days', 'Leak test | 2', 'Dry out | 1');
    select(2);
    expect(says(see(text))[0]).toBe('They go below 2 · Task 2.');
    load({ project: makeProject(), tasks: [makeTask(1, { name: 'Pump', level: 1 }), makeTask(2, { level: 2, plannedDuration: 1 })], resources: [], holidays: [] });
    select(1);
    expect(says(see(text))[0]).toBe('They go inside 1 · Pump.');
    load({ project: makeProject(), tasks: [makeTask(1, { name: 'New task', plannedStart: '2026-11-02', plannedDuration: 1 })], resources: [], holidays: [] });
    expect(says(see(text))[0]).toBe('The first one fills the empty task 1, the others go below it.');
    expect(says(see(lines('Activity | Days', 'Leak test | 2')))[0]).toBe('It fills the empty task 1.');
    load({ project: makeProject(), tasks: [], resources: [], holidays: [] });
    expect(says(see(text))).toEqual([]);
  });

  it('dates before Project Start or far from it, and work that is late at once', () => {
    expect(says(see(lines('Activity | Start | Days', 'Leak test | 09-11-25 | 2', 'Dry out | 11-11-26 | 1')))[1]).toBe('warning: Dates: 9 Nov 2025 to 11 Nov 2026. Project Start is 2 Nov 2026.');
    expect(says(see(lines('Activity | Start | Days', 'Leak test | 09-11-28 | 2', 'Dry out | 09-11-28 | 1')))[1]).toBe('warning: Date: 9 Nov 2028. Project Start is 2 Nov 2026.');
    load(small('Track'));
    expect(says(see(lines('Activity | Start | Days', 'Leak test | 09-11-26 | 2', 'Dry out | 16-11-26 | 1')))[1]).toBe('warning: Dates: 9 Nov 2026 to 16 Nov 2026. 1 will show as Late until you enter progress.');
  });

  it('names already in the plan, rows without a name, cells Excel could not show', () => {
    const p = see(lines('Activity | Crew | Start | Days', 'Task 1 | #N/A | 09-11-26 | 2', ' | ACME | 10-11-26 | 1', 'Dry out | | #### | 1'));
    expect(says(p)).toEqual([
      'They go at the end.',
      'Date: 9 Nov 2026.',
      "error: 2 cells can't be read (red): the task gets the value after the arrow. #### in Excel: the column is too narrow, or the date is negative.",
      'warning: 1 of these names is already in the plan: it will be added again.',
      '1 row without a task name is left out.',
    ]);
    expect(says(see(lines('Activity | Days', 'Leak test | 2', 'Dry out | 1', 'Total | 3', ' | 3')))).toContain('2 rows without a task name are left out.');
    expect(says(see(lines('Activity | Crew', 'Leak test | #N/A', 'Dry out | ACME')))).toContain("error: 1 cell can't be read (red): left blank.");
  });

  it('dates that are not used, while the tasks have fewer than two of Start, Finish and Duration', () => {
    const line = (...rows: string[]) => says(see(lines(...rows))).find((s) => s.includes('Not used'));
    expect(line('Activity | Start | Finish', 'Leak test | 08:00 | 10:00')).toBe('warning: Not used: Start (08:00 …), Finish (10:00 …).');
    expect(line('Activity | Start | Delivery', 'Leak test | 09-11-26 | 20-10-26')).toBe('warning: Not used: Delivery (20-10-26 …).');
    expect(line('Activity | Actual Start | Actual Finish', 'Leak test | 09-11-26 | 10-11-26')).toBe('warning: Not used: Actual Start (09-11-26 …), Actual Finish (10-11-26 …).');
    expect(line('Activity | Crew | Duration', 'Leak test | ACME | one week')).toBe('warning: Not used: Duration (one week …).');
    expect(line('Activity | Start | Days | Delivery', 'Leak test | 09-11-26 | 2 | 20-10-26')).toBeUndefined();
    expect(line('Activity | Progress | Crew', 'Leak test | 50% | ACME')).toBeUndefined();
    expect(says(see(lines('Activity | Start | Delivery', 'Leak test | 09-11-26 | 20-10-26'), { columns: [[2, '']] })).some((s) => s.includes('Not used'))).toBe(false); // the user's choice
  });

  it('nor without a heading row the app knows', () => {
    const line = (...rows: string[]) => says(see(lines(...rows))).find((s) => s.includes('Not used'));
    expect(line('Leak test | 2/11 | 4/11', 'Dry out | 5/11 | 6/11')).toBe('warning: Not used: column 2 (2/11 …), column 3 (4/11 …).');
    expect(line('Leak test | 1 | Mon-02-Nov-26 | ########', 'Dry out | 2 | Wed-04-Nov-26 | ########')).toBe('warning: Not used: column 3 (Mon-02-Nov-26 …), column 4 (######## …).');
    expect(line('Activity | Commence | Stop', 'Leak test | 2/11 | 4/11')).toBe('warning: Not used: column 2 (Commence …), column 3 (Stop …).');
    expect(line('Leak test | 09-11-26 | 10-11-26', 'Dry out | 11-11-26 | 12-11-26')).toBeUndefined();
    expect(line('Leak test | ACME | sky lift', 'Dry out | ACME | hot work')).toBeUndefined();
  });

  it('dates nobody can read, also where some have none yet; sizes and tags are no dates', () => {
    const line = (...rows: string[]) => says(see(lines(...rows))).find((s) => s.includes('Not used'));
    expect(line('Leak test | 2/11 | ๓/๑๑', 'Dry out | TBA | TBA')).toBe('warning: Not used: column 2 (2/11 …), column 3 (๓/๑๑ …).');
    expect(line('Activity | Crew | Target', 'Leak test | ACME | 15/11', 'Dry out | ACME | 20/11')).toBe('warning: Not used: Target (15/11 …).');
    expect(line('Tag | Size | Activity | Start', 'SEP-101 | 3/4 | Leak test | 09-11-26', 'SEP-102 | 6 | Dry out | 10-11-26')).toBeUndefined();
    expect(line('Leak test | 3/4" | 09-11-26', 'Dry out | 1-1/2" | 10-11-26')).toBeUndefined();
    expect(line('No. | Activity | Days', '1-1 | Leak test | 2', '1-2 | Dry out | 1')).toBeUndefined();
  });

  it('which of two pairs is used: the word over them stands before the name', () => {
    const p = see(lines(' | | Actual | | Plan |', 'No. | Activity | Start | Finish | Start | Finish', '1 | Leak test | 11-11-26 | 12-11-26 | 09-11-26 | 10-11-26'));
    expect(p.columns.map((c) => [c.name, c.use])).toEqual([['No.', 'id'], ['Activity', 'name'], ['Actual · Start', ''], ['Actual · Finish', ''], ['Plan · Start', 'plannedStart'], ['Plan · Finish', 'plannedFinish']]);
  });

  it('new assignees, at most five by name, spelled as the plan has them', () => {
    load({ ...small(), resources: [{ name: 'ACME' }] });
    const p = see(lines('Activity | Crew', 'A one | acme', 'B two | N1, N2', 'C three | N3; N4', 'D four | N5, N6, N7'));
    expect(says(p)).toContain('New assignees: N1, N2, N3, N4, N5 and 2 more.');
    expect(table(p)[0]).toEqual(['A one', 'ACME']);
  });
});

describe('what the user can change', () => {
  it('a column set by hand leaves the one that had it, guessed or set', () => {
    const text = lines('Tag | Activity | Start', 'P-1 | Leak test | 09-11-26', 'P-2 | Dry out | 10-11-26');
    expect(uses(see(text))).toEqual(['', 'name', 'plannedStart']);
    const byTag = withUse(AS_FOUND, 0, 'name');
    expect(uses(see(text, byTag))).toEqual(['name', '', 'plannedStart']);
    expect(uses(see(text, withUse(byTag, 1, 'name')))).toEqual(['', 'name', 'plannedStart']);
    expect(uses(see(text, withUse(byTag, 1, 'remarks')))).toEqual(['name', 'remarks', 'plannedStart']);
  });

  it('running through a drop-down with the arrow keys clears no other column', () => {
    const text = lines('Leak test | ACME | 09-11-26 | 10-11-26 | sky lift', 'Dry out | Beta | 11-11-26 | 12-11-26 | hot work');
    let choices = AS_FOUND;
    for (const [column, use] of [[0, 'name'], [1, 'assigned'], [2, 'plannedStart'], [3, 'plannedFinish']] as const) choices = withUse(choices, column, use);
    for (const use of ['name', 'assigned', 'plannedStart', 'plannedDuration', 'plannedFinish', 'remarks'] as const) {
      choices = withUse(choices, 4, use);
      expect(uses(see(text, choices)).filter((u) => u === use)).toHaveLength(1); // never two
    }
    expect(uses(see(text, choices))).toEqual(['name', 'assigned', 'plannedStart', 'plannedFinish', 'remarks']);
  });

  it('column names or a first task: the check box says', () => {
    const text = lines('Leak test | 2', 'Dry out | 1');
    expect(see(text)).toMatchObject({ headed: false, heading: { first: 0, last: 0 } });
    expect(see(text).lines).toHaveLength(2);
    expect(see(text, { headed: true }).lines).toHaveLength(1);
    const titled = lines('Shutdown list |', 'Activity | Days', 'Leak test | 2');
    expect(see(titled)).toMatchObject({ headed: true, heading: { first: 1, last: 1 } });
    expect(table(see(titled, { headed: false })).map((r) => r[0])).toEqual(['Shutdown list', 'Activity', 'Leak test']);
  });

  it('the order of day and month, when nothing settles it', () => {
    const text = lines('Activity | Start | Days', 'Leak test | 11/2/2026 | 2', 'Dry out | 11/3/2026 | 1');
    expect(see(text).reading).toEqual({ order: 'dmy', ask: true, example: '11/2/2026' });
    expect(table(see(text))[0]![1]).toBe('11 Feb 26');
    expect(table(see(text, { order: 'mdy' }))[0]![1]).toBe('02 Nov 26');
    expect(see(text, { order: 'mdy' }).reading.ask).toBe(true); // the choice stays on the screen
  });

  it('the order is that of the dates used: codes and remarks don’t turn them round', () => {
    const p = see(lines('WBS | Activity | Start | Finish | Remarks', '1-13-01 | Leak test | 09/11/2026 | 10/11/2026 | 10/28/26', '1-13-02 | Dry out | 11/11/2026 | 12/11/2026 |'));
    expect(p.reading).toEqual({ order: 'dmy', ask: true, example: '09/11/2026' });
    expect(table(p)[0]!.slice(2, 4)).toEqual(['09 Nov 26', '10 Nov 26']);
  });

  it('without a column of names nothing can be added, and the cells are shown as copied', () => {
    const p = see(lines('Activity | Start', 'Leak test | 09-11-26'), { columns: [[0, '']] });
    expect(says(p)).toEqual(['error: No task names yet: set the column that has them to Task. To fill tasks already in the plan, copy one column at a time.']);
    expect(table(p)).toEqual([['unused: Leak test', 'unused: 09-11-26']]);
    expect(says(see(lines('Activity | Start | Ref', 'Leak test | 09-11-26 | #N/A'), { columns: [[0, ''], [2, 'name']] }))).toEqual(['error: No task names in this column.']);
  });
});

it('a table whose dates have names of their own keeps them', () => {
  expect(uses(see(lines('Activity | From | To | Days', 'Leak test | 09-11-26 | 10-11-26 | 2')))).toEqual(['name', 'plannedStart', 'plannedFinish', 'plannedDuration']);
});

it('an hours plan: durations in hours, days times its hours a day, dates with their time', () => {
  const time: TimeSettings = { unit: 'Hours', hoursPerDay: 8, workStart: 8 * 60, breakStart: 12 * 60, breakEnd: 13 * 60 };
  const plan: Plan = { ...small(), project: makeProject({ time }) };
  load(plan);
  const p = see(lines('Activity | Start | Days', 'Leak test | 09-11-26 13:00 | 2', 'Dry out | 11-11-26 10:30 | 1'));
  expect(table(p)).toEqual([
    ['Leak test', '09 Nov 26 13:00', '16h'],
    ['Dry out', 'changed: 11 Nov 10:30 → 11 Nov 26 10:00', '8h'],
  ]);
});

describe('the dialog', () => {
  const quietly = (run: () => string) => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      return run();
    } finally {
      quiet.mockRestore();
    }
  };
  const html = (text: string) => quietly(() => renderToStaticMarkup(createElement(PasteDialog, { plan: state().plan!, rows: parseTable(text) })));

  it('Enter adds: the Add button has the focus, and says how many', () => {
    const markup = html(lines('Activity | Days', 'Leak test | 2', 'Dry out | 1'));
    expect(markup).toContain('<button type="button" class="btn btn-primary" data-autofocus="">Add 2 tasks</button>');
    expect(markup).toContain('Column names in row 1');
    expect(markup).not.toContain('Rows with only a name');
    expect(markup.match(/data-autofocus/g)).toHaveLength(1);
  });

  it('nothing to add: the button is off and the first drop-down has the focus', () => {
    const markup = html(lines('09-11-26 | 2', '10-11-26 | 1'));
    expect(markup).toContain('disabled="" data-autofocus="">Add tasks</button>');
    expect(markup).toMatch(/<select aria-label="Use of column 1"[^>]*data-autofocus=""/);
  });

  describe('with the keyboard', () => {
    const { button, classed, mount, named, send } = mounted();
    // Both dates read both ways, so the dialog asks for the order.
    const rows = parseTable(lines('Activity | Start | Days', 'Leak test | 11/2/2026 | 2', 'Dry out | 11/3/2026 | 1'));
    beforeEach(async () => {
      vi.stubGlobal('HTMLButtonElement', class { static [Symbol.hasInstance] = (el: FakeElement) => el.localName === 'button'; });
      load(small());
      useStore.setState({ dialog: { kind: 'paste', rows } });
      await mount(createElement(PasteDialog, { plan: state().plan!, rows }));
    });

    it('Enter adds from a drop-down, a check box and the choice of the order of day and month', async () => {
      const checkBox = () => classed('check')[0]!.children[0]!;
      for (const control of [() => named('Use of column Start'), checkBox, () => button('2 Nov 2026')]) {
        useStore.setState({ dialog: { kind: 'paste', rows } });
        const before = ids().length;
        const event = await send(control(), 'keydown', key('Enter'));
        expect([ids().length - before, event.defaultPrevented, state().dialog]).toEqual([2, true, null]);
      }
    });

    it('the order chosen counts, and Enter on a button is the button’s', async () => {
      await send(button('2 Nov 2026'), 'click');
      await send(button('2 Nov 2026'), 'keydown', key('Enter'));
      expect(ids().slice(4).map((id) => task(id).plannedStart)).toEqual(['2026-11-02', '2026-11-03']);
      const event = await send(button('Cancel'), 'keydown', key('Enter'));
      expect([ids().length, event.defaultPrevented]).toEqual([6, false]);
    });
  });

  it('offers the plan’s own columns', () => {
    useStore.setState({ plan: { ...state().plan!, tasks: state().plan!.tasks.map((t) => (t.id === 1 ? { ...task(1), extra: { Area: 'North' } } : t)) } });
    const markup = html(lines('Activity | Area | Days', 'Leak test | South | 2'));
    expect(markup).toContain('<option value="extra:Area" selected="">Area</option>');
  });
});
