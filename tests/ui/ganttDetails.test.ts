// Gantt, timeline and print details (SPEC §7.8, §9.4): what each mark, label and column shows in the less common plans.
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DEFAULT_COLUMNS } from '../../src/config';
import { createCalendar } from '../../src/engine/calendar';
import { computePlan } from '../../src/engine/compute';
import type { Plan, Project, Task, TimeSettings } from '../../src/engine/types';
import { writtenValue } from '../../src/excel/writtenValues';
import { assigneeInfo, rowsOf } from '../../src/store/selectors';
import { cellText } from '../../src/ui/common/cellText';
import { MarkLabel, SummaryMark } from '../../src/ui/gantt/bars';
import { dragDates } from '../../src/ui/gantt/drag';
import { rowDates } from '../../src/ui/gantt/Gantt';
import { GanttTooltip } from '../../src/ui/gantt/GanttTooltip';
import { fittedScale, gridColumns, hourSegments, makeScale } from '../../src/ui/gantt/scale';
import { Timeline } from '../../src/ui/gantt/Timeline';
import { PrintLegend } from '../../src/ui/print/PrintLegend';
import { legendAssignees, printColumns } from '../../src/ui/print/printLayout';
import { AppendixLegend } from '../../src/ui/report/AppendixLegend';
import { makeProject, makeTask } from '../engine/helpers';

const H8: TimeSettings = { unit: 'Hours', hoursPerDay: 8, workStart: 480, breakStart: 720, breakEnd: 780 };
const MON = '2026-11-02';
const at = (h: number, m = 0) => h * 60 + m;
const make = (tasks: Task[], project: Partial<Project> = {}): Plan => ({ project: makeProject({ statusDate: MON, ...project }), tasks, resources: [], holidays: [] });
const rowsIn = (plan: Plan) => rowsOf(plan, computePlan(plan));
const html = <P extends object>(component: ComponentType<P>, props: P) => renderToStaticMarkup(createElement(component, props));
const texts = (markup: string) => [...markup.matchAll(/>([^<>]+)</g)].map((m) => m[1]!);

describe('major tasks (§5.12)', () => {
  it('their Actual Finish is the roll-up: shown once every task is completed', () => {
    const done = { progress: 100, actualStart: MON, actualFinish: '2026-11-04' };
    const rows = rowsIn(make([makeTask(1, { level: 1 }), makeTask(2, { level: 2, plannedDuration: 3, ...done })], { mode: 'Track', statusDate: '2026-11-05' }));
    expect(cellText('actualFinish', rows[0]!)).toBe('04 Nov 26');
  });

  it('blank while one is not, whatever the row said in the file; and that date does not stretch the chart', () => {
    const tasks = [makeTask(1, { level: 1, actualStart: MON, actualFinish: '2027-03-01', progress: 100 }), makeTask(2, { level: 2, plannedDuration: 3, progress: 50, actualStart: MON })];
    const rows = rowsIn(make(tasks, { mode: 'Track', statusDate: '2026-11-05' }));
    expect(cellText('actualFinish', rows[0]!)).toBe('');
    expect(rowDates(rows)).not.toContain('2027-03-01');
  });

  it('their actual dates have times in an hours plan, in the grid and in what Save writes', () => {
    const task = makeTask(2, { level: 2, plannedDuration: 4, plannedStart: MON, progress: 100, actualStart: MON, actualStartTime: at(10), actualFinish: '2026-11-03', actualFinishTime: at(11) });
    const [major, leaf] = rowsIn(make([makeTask(1, { level: 1 }), task], { time: H8, mode: 'Track', statusDate: '2026-11-04' }));
    expect([cellText('actualStart', major!), cellText('actualFinish', major!)]).toEqual(['02 Nov 26 10:00', '03 Nov 26 11:00']);
    for (const field of ['actualStart', 'actualFinish'] as const) expect(writtenValue(major!.task, major!.r, field)).toEqual(writtenValue(leaf!.task, leaf!.r, field));
  });

  it('a group of one milestone is a mark at its moment, wide enough for its two caps', () => {
    const plan = make([makeTask(1, { level: 1 }), makeTask(2, { level: 2, plannedDuration: 0, plannedStart: MON, plannedStartTime: at(13) })], { time: H8 });
    const markup = html(SummaryMark, { row: rowsIn(plan)[0]!, top: 0, rowHeight: 36, scale: makeScale(MON, '2026-11-04', 'hour', 1000, H8), mode: 'Plan' });
    expect(/<rect[^>]* x="([\d.]+)"[^>]* width="([\d.]+)"/.exec(markup)!.slice(1)).toEqual(['90', '12']); // round 13:00 = 96
  });
});

describe('a short major task (§7.8)', () => {
  it('its two caps meet in the middle of the bar and don’t cross', () => {
    const plan = (hours: number) => make([makeTask(1, { level: 1 }), makeTask(2, { level: 2, plannedDuration: hours, plannedStart: MON })], { time: H8 });
    const caps = (hours: number) => {
      const markup = html(SummaryMark, { row: rowsIn(plan(hours))[0]!, top: 0, rowHeight: 36, scale: makeScale(MON, '2026-11-04', 'week', 100, H8), mode: 'Plan' });
      const [, x, width] = /<rect[^>]* x="([\d.]+)"[^>]* width="([\d.]+)"/.exec(markup)!.map(Number);
      const [left, right] = [...markup.matchAll(/M([\d.]+),[\d.]+h(-?[\d.]+)/g)].map((m) => Number(m[1]) + Number(m[2])); // where each cap ends
      return { middle: x! + width! / 2, left: left!, right: right! };
    };
    const short = caps(2); // 3 px at the Week zoom
    expect([short.left, short.right]).toEqual([short.middle, short.middle]);
    const long = caps(16);
    expect(long.left).toBeLessThan(long.right);
  });
});

describe('the timeline says when at every scale (§7.8, §9.4)', () => {
  const header = (start: string, end: string, width: number) => texts(html(Timeline, { scale: fittedScale(start, end, width, 140), width, holidays: [] }));

  it('nine months on an A4 page name their months, January its year', () => {
    expect(header('2026-10-30', '2027-08-04', 485)).toEqual(expect.arrayContaining(['Nov', 'Dec', '2027', 'Feb', 'Jul']));
  });

  it('three years on an A4 page name their years; two months say "Nov 2026" and their weeks', () => {
    expect(header('2026-10-30', '2029-10-21', 485)).toEqual(['2027', '2028', '2029']);
    expect(header('2026-10-30', '2027-01-04', 485)).toEqual(expect.arrayContaining(['Nov 2026', 'Dec 2026', '2', '9']));
  });

  it('below 0.9 px a day the header names every year with room for it, a plan inside one year too, beside the status chip', () => {
    // Less than 28 px a month: January's own cell can't hold "2027".
    expect(header('2027-02-05', '2027-12-23', 285)).toEqual(['2027']);
    expect(header('2026-11-02', '2027-11-30', 350)).toEqual(['2026', '2027']);
    const start = '2026-11-02';
    const withStatus = html(Timeline, { scale: fittedScale(start, '2027-11-30', 350), width: 350, holidays: [], statusDate: '2027-01-30' });
    expect(texts(withStatus)).toEqual(['2027', 'Status · 30 Jan']); // the chip covers "2026"; "2027" stands right of it
    // The months keep their lines: full height at a new year, a tick below at the others.
    expect([...withStatus.matchAll(/class="tl-tick"/g)]).toHaveLength(11);
    expect([...withStatus.matchAll(/class="tl-line"/g)]).toHaveLength(3); // two years and the line between the tiers
  });

  it('where Mondays would stand closer than 8 px, the lines are the months’', () => {
    expect(gridColumns(fittedScale('2026-11-02', '2029-10-21', 485)).weeks.slice(0, 2)).toEqual([29, 60]); // 1 Dec, 1 Jan
    expect(gridColumns(fittedScale('2026-11-02', '2027-01-04', 485)).weeks.slice(0, 2)).toEqual([0, 7]);
  });

  it('one to four hours a day at the Hour zoom', () => {
    const days = (hoursPerDay: number) => texts(html(Timeline, { scale: makeScale(MON, '2026-11-04', 'hour', 1000, { unit: 'Hours', hoursPerDay, workStart: 480 }), width: 1000, holidays: [] }));
    expect(days(1)).toContain('2');
    expect(days(2)).toContain('2 Nov');
    expect(days(4)).toContain('Mon 2 Nov');
    expect(days(8)).toContain('Mon 2 Nov 2026');
  });

  it('hours that start at half past say so', () => {
    expect(hourSegments(1, { unit: 'Hours', hoursPerDay: 8, workStart: at(7, 30), breakStart: at(11, 30), breakEnd: at(12, 30) }).map((s) => s.label)).toEqual(['07:30', '', '09:30', '', '12:30', '', '14:30', '']);
    expect(hourSegments(1, H8).map((s) => s.label)).toEqual(['08', '09', '10', '11', '13', '14', '15', '16']);
    // An odd number of them: the last has no room before the next day's first.
    expect(hourSegments(2, { unit: 'Hours', hoursPerDay: 3, workStart: at(7, 30) }).map((s) => s.label)).toEqual(['07:30', '', '', '07:30', '', '']);
  });

  it('a week’s name that would run past the end is left out', () => {
    const scale = makeScale(MON, '2026-11-25', 'week', 1000); // 12 px a day; the last week is Mon 23 – Wed 25 Nov, 36 px
    expect(texts(html(Timeline, { scale, width: 21 * 12 + 36, holidays: [] })).at(-1)).toBe('W47 · 16 Nov');
    expect(texts(html(Timeline, { scale, width: 21 * 12 + 84, holidays: [] })).at(-1)).toBe('W48 · 23 Nov');
  });
});

describe('printed columns fit what they hold (§9.4)', () => {
  const width = (key: string, mode: 'Plan' | 'Track', hours = false, id = 0) => printColumns(DEFAULT_COLUMNS[mode], mode, 'A4', hours, id).columns.find((c) => c.key === key)!.width;

  it('a date with its time, an ID of any length, a late Forecast Finish in semibold', () => {
    expect(width('start', 'Plan', true)).toBeGreaterThanOrEqual(93); // "28 Nov 26 08:00" is up to 84.6 px, plus 8
    expect([99, 9999, 12000, 1000450010].map((id) => width('id', 'Plan', false, id))).toEqual([32, 35, 42, 75]); // 6.61 px a digit
    expect(width('forecastFinish', 'Track')).toBeGreaterThanOrEqual(61); // "28 May 27" is 52.2 px, plus 8
    expect(printColumns(DEFAULT_COLUMNS.Track, 'Track', 'A4').left).toEqual([]);
  });
});

describe('the hover card of a completed task (§7.8)', () => {
  const card = (fields: Partial<Task>, project: Partial<Project> = { time: H8 }) => {
    const [row] = rowsIn(make([makeTask(1, { plannedDuration: 4, plannedStart: MON, progress: 100, ...fields })], { mode: 'Track', statusDate: '2026-11-04', ...project }));
    const shown = texts(html(GanttTooltip, { row: row!, at: { x: 0, y: 0 } }));
    return shown[shown.indexOf('Actual') + 1];
  };

  it('gives the actual times as typed, inside an hour and after the last one', () => {
    expect(card({ actualStart: MON, actualStartTime: at(9, 20), actualFinish: MON, actualFinishTime: at(14, 30) })).toBe('2 Nov 2026 09:20 → 2 Nov 2026 14:30');
    expect(card({ actualStart: MON, actualStartTime: at(13), actualFinish: MON, actualFinishTime: at(20) })).toBe('2 Nov 2026 13:00 → 2 Nov 2026 20:00');
  });

  it('without them it gives the ones the calculation uses; a days plan has the days', () => {
    expect(card({ actualStart: MON, actualStartTime: at(9, 20) })).toBe('2 Nov 2026 09:20 → 4 Nov 2026 17:00'); // done as of the status date
    expect(card({ actualStart: MON, actualFinish: '2026-11-03' }, {})).toBe('2 Nov 2026 → 3 Nov 2026');
  });
});

describe('cancelled tasks (§5.13, §7.8)', () => {
  const plan = make(
    [makeTask(1, { level: 1, name: 'Pump P-2' }), makeTask(2, { level: 2, plannedDuration: 3, progress: 60, scope: 'Cancelled', assigned: ['Crew B'] }), makeTask(3, { level: 1, plannedDuration: 2, assigned: ['Crew A'] })],
    { mode: 'Track' },
  );
  const rows = rowsIn(plan);
  const scale = makeScale(MON, '2026-11-20', 'day', 1000);

  it('the tooltip gives no forecast', () => {
    expect(texts(html(GanttTooltip, { row: rows[1]!, at: { x: 0, y: 0 } }))).not.toContain('Forecast');
    expect(texts(html(GanttTooltip, { row: rows[2]!, at: { x: 0, y: 0 } }))).toContain('Forecast');
  });

  it('a major task with only cancelled tasks is an empty dashed bar labelled "Cancelled"', () => {
    for (const mode of ['Plan', 'Track'] as const) {
      expect(html(SummaryMark, { row: rows[0]!, top: 0, rowHeight: 36, scale, mode })).toMatch(/^<path class="bar-cancelled"/);
      expect(texts(html(MarkLabel, { row: rows[0]!, mode, top: 0, rowHeight: 36, scale }))).toEqual(['Cancelled']);
    }
  });

  it('a crew with only cancelled tasks is not in the legend: its bars have no colour', () => {
    expect(legendAssignees(rows, assigneeInfo(plan)).names.map((n) => n.name)).toEqual(['Crew A']);
  });
});

describe('drag and legends', () => {
  it('at the Day zoom half a day is the least a bar can be, however far its edge goes; a day at the other zooms', () => {
    const bar = rowsIn(make([makeTask(1, { plannedStart: MON, plannedDuration: 1 })]))[0]!.r;
    const cal = createCalendar([]);
    expect([-0.5, -1, -1.5, -2].map((d) => dragDates(bar, 'resize', d, cal, true).duration)).toEqual([0.5, 0.5, 0.5, 0.5]);
    expect([-1, -2].map((d) => dragDates(bar, 'resize', d, cal).duration)).toEqual([1, 1]);
  });

  it('an hours plan’s legends say hours', () => {
    const props = { mode: 'Track' as const, colorBy: 'status' as const, critical: false, assignees: { names: [], unassigned: false }, summary: false, milestone: false, links: false, nonwork: false };
    expect(html(PrintLegend, { ...props, hours: true })).toContain('+3h</span> = working hours late');
    expect(html(PrintLegend, props)).toContain('+3d</span> = working days late');
    expect(html(AppendixLegend, { nonwork: false, hours: true })).toContain('+3h</span> = working hours late');
  });
});
