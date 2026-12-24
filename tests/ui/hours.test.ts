// Hours plans in the UI (SPEC §5.14, §7.4–§7.9, §7.14): Settings drafts, cells, typed numbers, bars, drag, KPIs, print.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DEFAULT_COLUMNS } from '../../src/config';
import { createCalendar } from '../../src/engine/calendar';
import { compute } from '../../src/engine/compute';
import type { Plan, Task, TimeSettings } from '../../src/engine/types';
import { rowsOf } from '../../src/store/selectors';
import { cellText } from '../../src/ui/common/cellText';
import { parseDuration } from '../../src/ui/common/numbers';
import { parseLag } from '../../src/ui/drawer/logic';
import { span } from '../../src/ui/gantt/bars';
import { dragDates } from '../../src/ui/gantt/drag';
import { makeScale } from '../../src/ui/gantt/scale';
import { visibleColumns } from '../../src/ui/grid/columns';
import { KpiStrip, TrackCards } from '../../src/ui/kpi/KpiStrip';
import { printColumns } from '../../src/ui/print/printLayout';
import { draftTime, generalTimeDraft, type GeneralDraft } from '../../src/ui/settings/GeneralTab';
import { makeProject, makeTask } from '../engine/helpers';

// 8 hours from 08:00 with a 12:00–13:00 break: 08 09 10 11 · 13 14 15 16. Every day of the week works.
const H8: TimeSettings = { unit: 'Hours', hoursPerDay: 8, workStart: 480, breakStart: 720, breakEnd: 780 };
const MON = '2026-11-02';
const at = (h: number, m = 0) => h * 60 + m;

function hoursPlan(tasks: Task[], mode: 'Plan' | 'Track' = 'Plan', statusTime?: number): Plan {
  return { project: makeProject({ time: H8, mode, statusDate: MON, ...(statusTime !== undefined ? { statusTime } : {}) }), tasks, resources: [], holidays: [] };
}
const computed = (plan: Plan) => compute(plan.project, plan.tasks, createCalendar([], undefined, H8));

describe('Settings › General: the unit and working hours (§7.14)', () => {
  const draft = (fields: Partial<GeneralDraft>): GeneralDraft => ({ name: 'P', owner: '', projectStart: MON, moveRoots: true, ...generalTimeDraft(undefined), ...fields });

  it('opens with 8 hours from 08:00, and a 12:00–13:00 break once ticked', () => {
    expect(generalTimeDraft(undefined)).toEqual({ unit: 'Days', hoursPerDay: '8', workStart: '08:00', breakOn: false, breakStart: '12:00', breakEnd: '13:00' });
    expect(generalTimeDraft(H8)).toMatchObject({ unit: 'Hours', breakOn: true });
  });

  it('a plan without hours that stays in days gets none; hours are checked', () => {
    expect(draftTime(draft({}), undefined)).toEqual({});
    expect(draftTime(draft({ unit: 'Hours', breakOn: true }), undefined)).toEqual({ time: H8 });
    expect(draftTime(draft({ unit: 'Hours', hoursPerDay: '7.5' }), undefined).problem).toBe('Hours per day is a whole number from 1 to 24');
    expect(draftTime(draft({ unit: 'Hours', workStart: '' }), undefined).problem).toMatch(/^Work starts at a time of day/);
    expect(draftTime(draft({ unit: 'Hours', breakOn: true, breakStart: '12:30' }), undefined).problem).toMatch(/break starts on one of the working hours/);
    expect(draftTime(draft({ unit: 'Hours', hoursPerDay: '12', workStart: '16:00' }), undefined).problem).toBe('The working day ends after midnight');
  });

  it('back to days keeps the plan’s hours for next time', () => {
    expect(draftTime(draft({ unit: 'Days' }), H8)).toEqual({ time: { ...H8, unit: 'Days' } });
  });
});

describe('typed numbers in an hours plan (§7.7, §7.9)', () => {
  it('durations are whole hours', () => {
    expect(parseDuration('4', 8)).toEqual({ value: 4, note: undefined });
    expect(parseDuration('2.6', 8)).toEqual({ value: 3, note: 'Rounded to 3 hours — whole hours' });
    expect(parseDuration('x', 8).error).toBe('Enter working hours, e.g. 4');
    expect(parseDuration('29201', 8).error).toBe('Duration must be 0–29200 hours');
  });

  it('lags are whole hours', () => {
    expect(parseLag('-2', 8)).toEqual({ lag: -2 });
    expect(parseLag('0.5', 8)).toEqual({ message: 'Lag must be a whole number of working hours, e.g. 2' });
  });
});

describe('cells, bars and drag in an hours plan', () => {
  const plan = hoursPlan([makeTask(1, { plannedStart: MON, plannedStartTime: at(11), plannedDuration: 3 }), makeTask(2, { plannedDuration: 0, predecessorsText: '1' })]);
  const result = computed(plan);
  const rows = rowsOf(plan, result);
  const [bar, milestone] = rows;

  it('cells show hours and times; date columns are wider', () => {
    expect(['duration', 'start', 'finish'].map((k) => cellText(k as 'duration', bar!))).toEqual(['3h', '02 Nov 26 11:00', '02 Nov 26 15:00']);
    expect(cellText('start', milestone!)).toBe('02 Nov 26 15:00'); // a milestone is a moment
    const width = (hours: boolean) => visibleColumns(DEFAULT_COLUMNS.Plan, hours).find((c) => c.key === 'start')!.width;
    expect(width(true) - width(false)).toBe(36);
    const printed = (hours: boolean) => printColumns(DEFAULT_COLUMNS.Plan, 'Plan', 'A3', hours).columns.find((c) => c.key === 'finish')!.width;
    expect(printed(true) - printed(false)).toBe(33); // "28 Nov 26 08:00" is up to 84.6 px, plus the cell's 8
  });

  it('a bar runs from its start time to its finish time; a milestone sits at its moment', () => {
    const scale = makeScale(MON, '2026-11-04', 'hour', 1000, H8); // 24 px an hour, 192 a day
    expect(span(bar!.r, 'Plan', scale)).toEqual({ x0: 72, x1: 144, milestone: false }); // 11:00 → 15:00 is 3 working hours + the break's place
    expect(span(milestone!.r, 'Plan', scale)).toEqual({ x0: 138, x1: 150, milestone: true });
  });

  it('drags by hours at the Hour zoom, by days at the others', () => {
    const cal = createCalendar([], undefined, H8);
    expect(dragDates(bar!.r, 'move', 1 / 8, cal)).toEqual({ start: MON, duration: 3, finish: MON, startTime: at(13), finishTime: at(16) }); // over the break
    expect(dragDates(bar!.r, 'resize', 2 / 8, cal)).toEqual({ start: MON, duration: 5, finish: MON, startTime: at(11), finishTime: at(17) });
    expect(dragDates(bar!.r, 'resize', -1, cal)).toMatchObject({ duration: 1 }); // at least an hour
    expect(dragDates(bar!.r, 'move', 1, cal)).toMatchObject({ start: '2026-11-03', startTime: at(11) });
  });
});

describe('key figures in an hours plan (§7.5)', () => {
  it('Plan mode: dates with times, the duration in hours with its working days', () => {
    const plan = hoursPlan([makeTask(1, { plannedStart: MON, plannedDuration: 20 })]);
    const html = renderToStaticMarkup(createElement(KpiStrip, { plan, result: computed(plan) }));
    expect(html).toContain('02 Nov 26 08:00');
    expect(html).toContain('04 Nov 26 12:00');
    expect(html).toContain('20h');
    expect(html).toContain('2.5 working days');
  });

  it('Track mode: hours elapsed and left, the finish variance in hours', () => {
    // 6 hours planned 08:00–15:00, nothing done by 13:30 (4 hours past): they run from 13:00 to Tuesday 10:00, 4 hours late.
    const plan = hoursPlan([makeTask(1, { plannedStart: MON, plannedDuration: 6, plannedFinish: MON, plannedFinishTime: at(15) })], 'Track', at(13, 30));
    const html = renderToStaticMarkup(createElement(TrackCards, { result: computed(plan) }));
    expect(html).toContain('Hour 4 of 6');
    expect(html).toContain('2 working hours left');
    expect(html).toContain('03 Nov 26 10:00');
    expect(html).toContain('+4h');
  });
});
