// What a browser makes of the page and its style sheets, as far as it can be read from them (SPEC §7.2, §7.4, §9, §10): the
// tests have no layout. Each was seen wrong in Chrome and Edge.
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TIMELINE_HEIGHT } from '../../src/config';
import { computePlan } from '../../src/engine/compute';
import { sampleData } from '../../src/sample/sampleData';
import { rowsOf } from '../../src/store/selectors';
import { HEAD_HEIGHT } from '../../src/ui/print/printLayout';
import { GanttAppendix } from '../../src/ui/report/GanttAppendix';
import { rule, styles } from './mount';

describe('the page itself — SPEC §1.2, §10', () => {
  it('isn’t translated by the browser, which rewrites the texts that React goes on to change, and task names with them', () => {
    const page = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
    expect(page).toContain('<html lang="en" translate="no">');
    expect(page).toContain('<meta name="google" content="notranslate" />'); // nor offers to
  });

  it('is light also where Windows is dark: the scroll bars of the report and Print Gantt too', () => {
    expect(styles('../styles/tokens.css')).toMatch(/:root \{ color-scheme: light;/);
  });

  it('stays when the panes are swiped past their end: no Back, no Forward to the report', () => {
    expect(styles('main/MainView.css')).toContain('.pane-grid, .pane-gantt { overscroll-behavior-x: contain; }');
  });
});

describe('report and Print Gantt — SPEC §9.1–§9.4', () => {
  it('the toolbar stays when a sheet wider than the window is scrolled sideways; it takes no room on paper', () => {
    expect(rule('report/Report.css', '.report-toolbar')).toMatch(/^position: fixed; inset: 0 0 auto;/);
    expect(styles('report/Report.css')).toContain('.report { min-height: 100%; padding-top: var(--header-h);');
    expect(rule('report/Report.css', '.report')).toContain('padding-top: 0;'); // the last one: in print
  });

  it('a dialog or an overlay open over them isn’t printed on every page', () => {
    expect(styles('common/controls.css')).toContain('@media print { .toast, .dialog, .busy-overlay, .drop-overlay { display: none !important; } }');
  });

  it('“No progress reported yet” stands in the corner the Planned curve leaves empty', () => {
    expect(rule('report/Report.css', '.chart-note')).toMatch(/^position: absolute; right: 24px; bottom: 96px;/);
  });

  it('the label column of the Gantt appendix is as high as the timeline with its rule, as in Print Gantt: the rows meet level', () => {
    const html = renderToStaticMarkup(createElement(GanttAppendix, { plan: sampleData, rows: rowsOf(sampleData, computePlan(sampleData)), band: { title: 'Pump works', meta: '' } }));
    expect(html).toContain(`<div class="appendix-head" style="height:${HEAD_HEIGHT}px">`);
    expect(HEAD_HEIGHT).toBe(TIMELINE_HEIGHT + 1);
  });
});

describe('narrow windows — SPEC §7.4, §7.6', () => {
  it('an hours plan’s toolbar in Plan mode has room for a count of ten filters where its labels go, and where its gaps shrink', () => {
    expect(rule('toolbar/Toolbar.css', '.toolbar-hours.toolbar-plan .toolbar-label', 'max-width: 1266px')).toContain('position: absolute;');
    expect(rule('toolbar/Toolbar.css', '.toolbar-hours.toolbar-plan', 'max-width: 1010px')).toContain('gap: 2px;');
  });

  it('near 960 px the header’s buttons leave the file’s name some room beside an hours plan’s date and an Issues badge', () => {
    expect(rule('header/Header.css', '.header-actions', 'max-width: 1009px')).toBe('gap: var(--sp-1);');
    expect(rule('header/Header.css', '.header-actions > .btn:not(.header-print)', 'max-width: 1009px')).toBe('padding: 0 var(--sp-2);');
  });
});
