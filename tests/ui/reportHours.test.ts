// The report in less common plans (SPEC §9.3): an hours plan's look-ahead, plans that end on a day off, names, and labels.
import type { Chart } from 'chart.js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { computePlan } from '../../src/engine/compute';
import type { Plan, Project, SCurvePoint, Task, TimeSettings } from '../../src/engine/types';
import { assigneeCount, rowsOf, type Row } from '../../src/store/selectors';
import { KpiStrip } from '../../src/ui/kpi/KpiStrip';
import { AttentionPage } from '../../src/ui/report/AttentionPage';
import { sCurveConfig } from '../../src/ui/report/charts';
import { keyMessages, lookAhead, workload } from '../../src/ui/report/reportData';
import { makeProject, makeTask } from '../engine/helpers';

const H8: TimeSettings = { unit: 'Hours', hoursPerDay: 8, workStart: 480, breakStart: 720, breakEnd: 780 };
const SD = '2026-11-13'; // Friday; every day of the week works unless a plan says otherwise
const at = (h: number, m = 0) => h * 60 + m;
const make = (tasks: Task[], project: Partial<Project> = {}): Plan => ({ project: makeProject({ mode: 'Track', projectStart: '2026-11-12', ...project }), tasks, resources: [], holidays: [] });
/** What the report's pages get: the tasks, without major and cancelled ones. */
const live = (rows: Row[]) => rows.filter(({ r }) => !r.summary && r.status !== 'Cancelled');
const ids = (rows: Row[]) => rows.map((row) => row.task.id);
const reportOf = (plan: Plan) => {
  const result = computePlan(plan);
  return { result, rows: live(rowsOf(plan, result)) };
};

describe('an hours plan’s look-ahead starts at the status time — §9.3', () => {
  const done = { progress: 100, actualStart: SD, actualStartTime: at(8), actualFinish: SD, actualFinishTime: at(10) };
  const job = [
    makeTask(2, { name: 'Open pump P-1', plannedStart: SD, plannedDuration: 2, assigned: ['Crew A'], ...done }),
    makeTask(3, { name: 'Change bearing', predecessorsText: '2', plannedDuration: 2, assigned: ['Crew B'] }),
    makeTask(4, { name: 'Align motor', predecessorsText: '3', plannedDuration: 3, assigned: ['Crew B'] }),
    makeTask(5, { name: 'Leak test', predecessorsText: '4', plannedDuration: 6, assigned: ['QC'] }),
  ];
  const planAt = (statusTime?: number) => make(job, { time: H8, statusDate: SD, statusTime });

  it('what is left of the status day is in it, inside an hour too', () => {
    for (const time of [at(10), at(10, 30)]) {
      const plan = planAt(time);
      const { result, rows } = reportOf(plan);
      expect(ids(lookAhead(rows, plan, 7))).toEqual([3, 4, 5]);
      expect(keyMessages(result, rows, plan, 7).at(-1)).toBe('Next 7 days: 3 tasks start and 3 tasks finish.');
      expect(workload(rows, ['Crew B'], plan, result.summary.forecastFinish)).toMatchObject({ columns: [SD, '2026-11-14'], counts: [[2, 0]] });
    }
  });

  it('without a status time the day is over: from the next day, as in a days plan', () => {
    const plan = planAt();
    const { result, rows } = reportOf(plan);
    expect(ids(lookAhead(rows, plan, 7))).toEqual([3, 4, 5]); // they were not done, so they go on tomorrow
    expect(workload(rows, ['Crew B'], plan, result.summary.forecastFinish).columns[0]).toBe('2026-11-14');
  });

  it('at 00:00 the day before is over and the whole status date is ahead', () => {
    // Saturday 00:00 is Friday 24:00 (§5.14): the same report as at the end of Friday.
    const facts = (statusDate: string, statusTime?: number) => {
      const plan = make(job, { time: H8, statusDate, statusTime });
      const { result, rows } = reportOf(plan);
      return [ids(lookAhead(rows, plan, 7)), workload(rows, ['Crew B', 'QC'], plan, result.summary.forecastFinish), keyMessages(result, rows, plan, 7), result.sCurve];
    };
    expect(facts('2026-11-14', 0)).toEqual(facts(SD));
    expect((facts('2026-11-14', 0)[1] as { columns: string[] }).columns[0]).toBe('2026-11-14');
  });

  it('tasks of one day are in the order of their times', () => {
    const day = '2026-11-14';
    const plan = make([makeTask(1, { plannedStart: day, plannedStartTime: at(15), plannedDuration: 2 }), makeTask(2, { plannedStart: day, plannedStartTime: at(11), plannedDuration: 1 }), makeTask(3, { plannedStart: day, plannedDuration: 2 })], { time: H8, statusDate: SD });
    expect(ids(lookAhead(reportOf(plan).rows, plan, 7))).toEqual([3, 2, 1]);
  });
});

describe('key messages in the less common cases — §9.3', () => {
  it('finished on a day off: on time, with the planned date', () => {
    // Mon–Sat, planned to Saturday the 14th, finished on Sunday.
    const plan = make([makeTask(1, { plannedStart: '2026-11-13', plannedDuration: 2, plannedFinish: '2026-11-14', progress: 100, actualStart: '2026-11-13', actualFinish: '2026-11-15' })], { statusDate: '2026-11-16', workingDays: [1, 2, 3, 4, 5, 6] });
    const { result, rows } = reportOf(plan);
    expect(keyMessages(result, rows, plan, 7)[1]).toBe('Finished on 15 Nov 2026, on time (planned 14 Nov 2026).');
  });

  it('this week’s figures are 100 or 0 only when they are exactly that', () => {
    const task = (id: number, done: boolean) => makeTask(id, { plannedStart: '2026-11-12', plannedDuration: 1, plannedFinish: '2026-11-12', ...(done ? { progress: 100, actualStart: '2026-11-12', actualFinish: '2026-11-12' } : {}) });
    const week = (count: number, isDone: (i: number) => boolean) => {
      const plan = make(Array.from({ length: count }, (_, i) => task(i + 1, isDone(i))), { statusDate: SD });
      const { result, rows } = reportOf(plan);
      return keyMessages(result, rows, plan, 7)[3];
    };
    expect(week(300, (i) => i === 0)).toBe('Last 7 days: +1% actual vs +100% planned.');
    expect(week(300, (i) => i > 0)).toBe('Last 7 days: +99% actual vs +100% planned.');
  });

  it('a completed task whose dates are after the status date doesn’t count as finishing', () => {
    const plan = make([makeTask(1, { plannedDuration: 2, progress: 100, actualStart: '2026-11-12', actualFinish: '2026-11-15' }), makeTask(2, { plannedStart: '2026-11-20', plannedDuration: 1, plannedFinish: '2026-11-20' })], { statusDate: SD });
    const { result, rows } = reportOf(plan);
    expect(keyMessages(result, rows, plan, 7).at(-1)).toBe('Next 7 days: 1 task starts and 1 task finishes.');
  });
});

describe('names — §9.3', () => {
  it('"Unassigned" typed as a name is nobody: one row with the tasks that have none', () => {
    const plan = make([['Unassigned'], [], ['unassigned ', 'Crew A']].map((assigned, i) => makeTask(i + 1, { plannedStart: '2026-11-16', plannedDuration: 1, assigned })), { statusDate: SD });
    const { result, rows } = reportOf(plan);
    const names = result.byAssignee.map((a) => [a.name, a.tasks]);
    expect(names).toEqual([['Crew A', 1], ['Unassigned', 2]]);
    const { columns, counts } = workload(rows, ['Crew A', 'Unassigned'], plan, result.summary.forecastFinish);
    expect(counts.map((row) => row[columns.indexOf('2026-11-16')])).toEqual([1, 2]);
  });

  it('the Assignees figure counts who a task or milestone names: not a major task’s or a cancelled one’s names', () => {
    const plan = make([
      makeTask(1, { level: 1, assigned: ['Supervisor'] }),
      makeTask(2, { level: 2, plannedDuration: 2, assigned: ['Crew A'] }),
      makeTask(3, { level: 2, plannedDuration: 2, assigned: ['Painter'], scope: 'Cancelled' }),
      makeTask(4, { level: 2, plannedDuration: 0, assigned: ['QC'] }),
    ]);
    expect(assigneeCount(rowsOf(plan, computePlan(plan)))).toBe(2); // Crew A and QC
  });
});

describe('what the pages show', () => {
  it('Scope changes writes its dates as the tables beside it do', () => {
    const plan = make([makeTask(1, { name: 'Weld crack', plannedStart: '2026-11-16', plannedDuration: 2, scope: 'Addition' })], { statusDate: SD });
    const { rows } = reportOf(plan);
    const html = renderToStaticMarkup(createElement(AttentionPage, { plan, rows, scoped: rows, days: 7 }));
    expect(html).toContain('16 Nov 2026');
    expect(html).not.toContain('16 Nov 26');
  });

  it('a figure longer than its card at narrow widths gets the smaller size', () => {
    const strip = (time?: TimeSettings) => {
      const plan = make([makeTask(1, { plannedStart: SD, plannedDuration: 4 })], { time, statusDate: SD });
      return renderToStaticMarkup(createElement(KpiStrip, { plan, result: computePlan(plan) }));
    };
    expect(strip(H8)).toContain('kpi-long');
    expect(strip()).not.toContain('kpi-long');
  });
});

describe('the S-curve chart — §9.3', () => {
  it('the status date’s second point has no name of its own on the axis', () => {
    const points: SCurvePoint[] = [
      { date: SD, planned: 25, actual: 25, forecast: 25 },
      { date: SD, planned: 100, actual: null, forecast: 100 },
    ];
    expect(sCurveConfig(points, SD, false).data.labels!.map(String).filter((label) => label !== '')).toHaveLength(2); // the day before, and the status date
  });

  it('the status label stays inside the chart wherever its line is', () => {
    const points: SCurvePoint[] = Array.from({ length: 28 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, '0')}`, planned: i * 3.7, actual: i <= 20 ? i * 3.7 : null, forecast: i >= 20 ? i * 3.7 : null }));
    const width = 79; // "Status 21 Nov", measured in Chrome
    for (let x = 480; x <= 600; x += 5) {
      const drawn: { text: string; from: number; to: number }[] = [];
      const ctx = {
        textAlign: 'left',
        save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, setLineDash() {},
        measureText: () => ({ width }),
        fillText(text: string, from: number) { drawn.push(this.textAlign === 'left' ? { text, from, to: from + width } : { text, from: from - width, to: from }); },
      };
      const chart = { ctx, chartArea: { left: 40, right: 600, top: 10, bottom: 300 }, scales: { x: { getPixelForValue: () => x } } } as unknown as Chart<'line'>;
      for (const plugin of sCurveConfig(points, '2026-11-21', true).plugins ?? []) {
        const hooks = plugin as { afterDatasetsDraw?: (c: Chart<'line'>) => void; afterDraw?: (c: Chart<'line'>) => void };
        hooks.afterDatasetsDraw?.(chart);
        hooks.afterDraw?.(chart);
      }
      const label = drawn.find((d) => d.text.startsWith('Status'))!;
      expect(label.from).toBeGreaterThanOrEqual(40);
      expect(label.to).toBeLessThanOrEqual(600);
    }
  });
});
