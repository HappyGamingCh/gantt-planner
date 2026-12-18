// Scope on screen (SPEC §7.5, §7.8, §7.9, §9.3): chips, marks, the KPI caption and the report's Scope changes.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { computePlan } from '../../src/engine/compute';
import type { Plan } from '../../src/engine/types';
import { rowsOf } from '../../src/store/selectors';
import { drawerChips } from '../../src/ui/drawer/logic';
import { MarkLabel, PlanMark, TrackMark } from '../../src/ui/gantt/bars';
import { makeScale } from '../../src/ui/gantt/scale';
import { scopeCaption, tasksCaption } from '../../src/ui/kpi/KpiStrip';
import { scopeChanges } from '../../src/ui/report/reportData';
import { makeProject, makeTask } from '../engine/helpers';

const plan = (mode: 'Plan' | 'Track'): Plan => ({
  project: makeProject({ mode, statusDate: '2026-11-04' }),
  tasks: [
    makeTask(1, { plannedStart: '2026-11-02', plannedDuration: 2, plannedFinish: '2026-11-03' }),
    makeTask(2, { plannedStart: '2026-11-04', plannedDuration: 2, plannedFinish: '2026-11-05', predecessorsText: '1', scope: 'Cancelled' }),
    makeTask(3, { plannedStart: '2026-11-06', plannedDuration: 1, plannedFinish: '2026-11-06', predecessorsText: '2', scope: 'Addition' }),
    makeTask(4, { plannedStart: '2026-11-02', plannedDuration: 0, scope: 'Cancelled' }),
  ],
  resources: [],
  holidays: [],
});
const scale = makeScale('2026-10-30', '2026-11-12', 'day', 1000);
const svg = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement('svg', null, el));

describe('Scope on screen', () => {
  for (const mode of ['Plan', 'Track'] as const) {
    it(`${mode} mode: a cancelled task is a dashed outline labelled "Cancelled", never dragged`, () => {
      const rows = rowsOf(plan(mode), computePlan(plan(mode)));
      const Mark = mode === 'Plan' ? PlanMark : TrackMark;
      const bar = svg(createElement(Mark, { row: rows[1]!, top: 0, rowHeight: 36, scale, critical: false, onDragStart: () => {} }));
      expect(bar).toContain('class="bar-cancelled"');
      expect(bar).not.toMatch(/bar-plan|bar-rest|bar-done|bar-handle/);
      expect(svg(createElement(Mark, { row: rows[3]!, top: 0, rowHeight: 36, scale, critical: false }))).toContain('class="ms-cancelled"');
      expect(svg(createElement(MarkLabel, { row: rows[1]!, mode, top: 0, rowHeight: 36, scale }))).toContain('>Cancelled</text>');
    });
  }

  it('drawer chips: only "Cancelled" for a cancelled task; an addition adds "Addition"', () => {
    const r = computePlan(plan('Track'));
    expect(drawerChips(r.tasks[1]!)).toEqual([{ label: 'Cancelled', slug: 'cancelled' }]);
    expect(drawerChips(r.tasks[2]!).map((c) => c.label)).toContain('Addition');
  });

  it('the Tasks caption names the cancelled tasks and additions (milestones are counted apart)', () => {
    const { summary } = computePlan(plan('Track'));
    expect(summary.scope).toEqual({ cancelled: 1, added: 1 });
    expect(scopeCaption(summary)).toEqual(['1 cancelled', '1 added']);
    expect(tasksCaption(summary)).toEqual(['1 cancelled', '1 added']); // the only milestone is cancelled
  });

  it('the report lists additions, then cancelled tasks', () => {
    const rows = rowsOf(plan('Track'), computePlan(plan('Track')));
    expect(scopeChanges(rows).map((row) => row.task.id)).toEqual([3, 2, 4]);
  });
});
