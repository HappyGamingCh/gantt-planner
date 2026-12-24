// Main view (SPEC §7.3): header, KPI strip, toolbar, then the grid and the Gantt side by side, sharing the vertical
// scroll. A splitter sets the grid width. The drawer and the Issues panel slide over the Gantt side.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from 'react';
import { GRID_WIDTH, ROW_HEIGHTS, SHEET_ROOM, TASK_WIDTH, TIMELINE_HEIGHT } from '../../config';
import { planCalendar } from '../../engine/compute';
import type { ComputeResult, Plan } from '../../engine/types';
import { assigneeInfo, assigneeNames, rowsOf, shownRows } from '../../store/selectors';
import { setGridWidth, setTaskWidth, useStore } from '../../store/store';
import { TaskDrawer } from '../drawer/TaskDrawer';
import { Gantt, LABEL_ROOM, rowDates } from '../gantt/Gantt';
import { ganttRange, hoursOf, makeScale, type GanttScale } from '../gantt/scale';
import { Grid } from '../grid/Grid';
import { autoGridWidth, columnsWidth, visibleColumns } from '../grid/columns';
import { clamp, maxPane, paneWidth, savedTaskWidth, taskDrag, taskExtra, taskMin } from '../grid/gridWidth';
import { GRID_ID } from '../common/focus';
import { useDragX } from '../common/useDragX';
import { useToday } from '../common/useToday';
import { Header } from '../header/Header';
import { IssuesPanel } from '../issues/IssuesPanel';
import { KpiStrip } from '../kpi/KpiStrip';
import { Toolbar } from '../toolbar/Toolbar';
import { EmptyPlan } from './EmptyPlan';
import { RowHover } from './RowHover';
import { keepCentre, quarterIn, revealLeft } from './scroll';
import './MainView.css';

/** `hidden` while the report shows: it stays mounted, so its scroll and active cell are there on Back (§9.1). */
export function MainView({ hidden = false }: { hidden?: boolean }) {
  const plan = useStore((s) => s.plan);
  const result = useStore((s) => s.result);
  const density = useStore((s) => s.density);
  const main = useRef<HTMLDivElement>(null);
  useFocusOnReturn(main, hidden);
  if (!plan || !result) return null;
  return (
    // mode-plan re-points --head-bg (tokens.css): the grid header row and the timeline band turn violet (§7.1, §7.3).
    <div ref={main} className={`main mode-${plan.project.mode.toLowerCase()}`} hidden={hidden} style={{ '--row-h': `${ROW_HEIGHTS[density]}px`, '--timeline-h': `${TIMELINE_HEIGHT}px` } as CSSProperties}>
      {/* First Tab stop (§10): skips the header and toolbar, about 20 stops, straight to the task grid. */}
      <a
        className="skip-link"
        href={`#${GRID_ID}`}
        onClick={(e) => {
          e.preventDefault(); // no hash change, no jump of the panes
          document.getElementById(GRID_ID)?.focus();
        }}
      >
        Skip to task grid
      </a>
      <Header />
      <KpiStrip plan={plan} result={result} />
      <Toolbar plan={plan} />
      <Workspace plan={plan} result={result} />
    </div>
  );
}

function Workspace({ plan, result }: { plan: Plan; result: ComputeResult }) {
  const selection = useStore((s) => s.selection);
  const zoom = useStore((s) => s.zoom);
  const panel = useStore((s) => s.panel);
  const drawerId = useStore((s) => s.drawerId);
  const session = useStore((s) => s.session);
  const reveal = useStore((s) => s.reveal);
  const filters = useStore((s) => s.filters);
  const pinned = useStore((s) => s.pinned);
  const gridWidth = useStore((s) => s.gridWidth);
  const taskWidth = useStore((s) => s.taskWidth);
  const columns = useStore((s) => s.columns);
  const colorBy = useStore((s) => s.colorBy);
  const critical = useStore((s) => s.critical);
  const rowHeight = ROW_HEIGHTS[useStore((s) => s.density)];
  const workspace = useRef<HTMLElement>(null);
  const gridPane = useRef<HTMLDivElement>(null);
  const ganttPane = useRef<HTMLDivElement>(null);
  const ganttWidth = useWidth(ganttPane);
  const workspaceWidth = useWidth(workspace);
  const today = useToday();

  const { project } = plan;
  const hours = hoursOf(project.time);
  const maxId = Math.max(0, ...plan.tasks.map((t) => t.id));
  const shownColumns = (taskWidth?: number) => visibleColumns(columns[project.mode], hours !== undefined, taskWidth, maxId);
  const fit = columnsWidth(shownColumns());
  // §7.3: the grid fits its visible columns (up to 60 % of the window) until the splitter sets a width for this mode,
  // and grows by what the Task column was widened (§7.7). The drawer and the Issues panel lie over the Gantt only: while
  // one is open the grid is drawn narrower where it has to be; its own width stays, and comes back.
  const base = gridWidth[project.mode] ?? autoGridWidth(fit, workspaceWidth);
  const extra = taskExtra(taskWidth);
  const room = drawerId !== null || panel === 'issues' ? SHEET_ROOM : undefined;
  const pane = paneWidth(base, extra, workspaceWidth, room);
  // The splitter asks for a pane `width`. A move that leaves the pane as it is drawn, cut off by the window or the drawer,
  // leaves its saved width too.
  const setPane = (width: number) => {
    const next = clamp(width - extra, GRID_WIDTH.min, GRID_WIDTH.max);
    setGridWidth(project.mode, paneWidth(next, extra, workspaceWidth, room) === pane ? gridWidth[project.mode] : next);
  };
  const taskLeast = taskMin(pane, extra, base);
  const resizeTask = (drawn: number) => {
    const { from, saved } = taskDrag(drawn, taskLeast, gridWidth[project.mode], pane, fit);
    return { from, to: (width: number) => setTaskWidth(savedTaskWidth(width), { [project.mode]: saved }) };
  };
  const all = useMemo(() => rowsOf(plan, result), [plan, result]);
  const collapsed = useStore((s) => s.collapsed);
  const rows = useMemo(() => shownRows(all, filters, pinned, collapsed), [all, filters, pinned, collapsed]);
  const info = useMemo(() => assigneeInfo(plan), [plan]);
  const suggestions = useMemo(() => assigneeNames(plan), [plan]);
  const calendar = useMemo(() => planCalendar({ project, holidays: plan.holidays }), [project, plan.holidays]);
  const range = useMemo(() => ganttRange(rowDates(all), project.statusDate, calendar), [all, project.statusDate, calendar]);
  const scale = useMemo(() => makeScale(range.start, range.end, zoom, Math.max(200, ganttWidth - LABEL_ROOM), hours), [range, zoom, ganttWidth, hours]);

  // Another file or a new plan (session + 1) starts at the first row and column: the panes stay mounted, so they'd
  // keep the last file's scroll. The Grid is keyed by session, so its active cell and editor go too. The Gantt's
  // horizontal position is the next effect's.
  useLayoutEffect(() => {
    gridPane.current?.scrollTo({ top: 0, left: 0 });
    ganttPane.current?.scrollTo({ top: 0 });
  }, [session]);

  // On open and mode change, show the status date (Track) or the project start (Plan). A zoom change keeps the date
  // at the centre of the pane in view; from a view with nothing to scroll (Fit) it goes to SD / project start too.
  // Not on every recompute, so the user's own scrolling isn't undone.
  const target = project.mode === 'Track' ? project.statusDate : result.summary.plannedStart;
  const measured = ganttWidth > 0;
  const lastLeft = useRef(0); // the pane's scrollLeft as onScroll last saw it: a chart drawn shorter clamps it before the effects run
  const lastTop = useRef(0); // and its scrollTop
  const aimAgain = useRef(false); // the pane went to its date while its width was about to change
  const owed = useRef(0); // px the range's start moved right that the pane, at its left end, couldn't follow
  const shown = useRef<{ scale: GanttScale; session: typeof session; mode: typeof project.mode; measured: boolean } | null>(null); // before this render
  useLayoutEffect(() => {
    const pane = ganttPane.current;
    const before = shown.current;
    if (!pane) return;
    const zoomOnly = before !== null && before.session === session && before.mode === project.mode && before.measured === measured;
    const couldScroll = before !== null && before.scale.width + LABEL_ROOM > pane.clientWidth + 1;
    pane.scrollLeft = zoomOnly && couldScroll ? keepCentre(before.scale, scale, lastLeft.current, pane.clientWidth) : quarterIn(scale.x(target), pane.clientWidth);
    aimAgain.current = !(zoomOnly && couldScroll) && pane.clientWidth !== ganttWidth;
    owed.current = 0;
  }, [session, zoom, project.mode, measured]);
  // On open and on a mode change the grid's width changes too, and with it, a moment later, the Fit scale: once more then.
  useLayoutEffect(() => {
    const pane = ganttPane.current;
    if (!pane || !aimAgain.current || pane.clientWidth !== ganttWidth) return;
    aimAgain.current = false;
    pane.scrollLeft = quarterIn(scale.x(target), pane.clientWidth);
  }, [ganttWidth]);
  // The first bar moved, so the range starts on another day: what is on screen stays there. What the pane couldn't follow
  // is made up when the start comes back (Undo), or the first bar would end up out of view.
  useLayoutEffect(() => {
    const pane = ganttPane.current;
    const before = shown.current;
    if (!pane || !before || before.session !== session || before.mode !== project.mode || before.scale.px !== scale.px) return;
    if (before.scale.start === scale.start) return;
    const left = Math.max(pane.scrollLeft, lastLeft.current) - owed.current + scale.x(before.scale.start);
    pane.scrollLeft = left;
    lastLeft.current = pane.scrollLeft;
    owed.current = Math.max(0, -left);
  }, [scale.start]);
  useLayoutEffect(() => {
    shown.current = { scale, session, mode: project.mode, measured }; // after the effect above, which needs the old scale
  });

  // Another row height (§7.6 Density): the rows in view stay in view, the selected one where it is, else the first one at the top.
  // Both panes at once, as either may be clamped by now.
  const drawnHeight = useRef(rowHeight);
  useLayoutEffect(() => {
    const [grid, gantt] = [gridPane.current, ganttPane.current];
    const old = drawnHeight.current;
    drawnHeight.current = rowHeight;
    if (!grid || !gantt || old === rowHeight) return;
    const top = Math.max(gantt.scrollTop, lastTop.current);
    const room = gantt.clientHeight - TIMELINE_HEIGHT - 1; // under the header and its rule
    const i = rows.findIndex((row) => row.task.id === selection.at(-1));
    const shows = i * old >= top && (i + 1) * old <= top + room;
    grid.scrollTop = gantt.scrollTop = shows ? Math.max(top + i * (rowHeight - old), (i + 1) * rowHeight - room) : (top / old) * rowHeight;
  }, [rowHeight]);

  // Bring the focused task into view when asked (Issues panel, successors), not on every selection.
  useEffect(() => {
    const pane = ganttPane.current;
    const i = rows.findIndex((row) => row.task.id === selection.at(-1));
    if (!reveal || !pane || i < 0) return;
    pane.scrollTop = Math.max(0, i * rowHeight - pane.clientHeight / 3);
    pane.scrollLeft = revealLeft(rows[i]!.r, project.mode, scale, pane.clientWidth); // the bar as drawn in this mode
  }, [reveal]);

  // The panes scroll together vertically (the grid can scroll itself to keep its active cell in view). A pane that is
  // where the other one put it has nothing to answer: by then the other may be further on (a held arrow key).
  const put = useRef(new Map<HTMLElement, number>());
  const follow = (from: RefObject<HTMLDivElement | null>, to: RefObject<HTMLDivElement | null>) => () => {
    const [a, b] = [from.current, to.current];
    if (!a || !b || put.current.get(a) === a.scrollTop) return;
    put.current.delete(a);
    b.scrollTop = a.scrollTop;
    put.current.set(b, b.scrollTop);
  };

  return (
    <main className="workspace" ref={workspace} style={{ '--grid-pane': `${pane}px` } as CSSProperties}>
      <div
        className="pane pane-grid"
        ref={gridPane}
        style={{ width: pane }}
        onScroll={follow(gridPane, ganttPane)}
        onWheel={(e) => {
          // Shift + wheel scrolls sideways and Ctrl + wheel zooms the page: the rows stay.
          if (ganttPane.current && e.deltaY && !e.shiftKey && !e.ctrlKey) ganttPane.current.scrollTop += e.deltaY;
        }}
      >
        <Grid
          key={session}
          rows={rows}
          tasks={plan.tasks}
          mode={project.mode}
          columns={shownColumns(taskLeast)}
          taskWidth={Math.max(taskLeast, pane - (fit - TASK_WIDTH.min))}
          onResizeTask={resizeTask}
          info={info}
          suggestions={suggestions}
          selection={selection}
        />
        {rows.length === 0 && all.length > 0 && <p className="no-match">No task matches the search or filters.</p>}
        {all.length === 0 && <EmptyPlan mode={project.mode} />}
      </div>
      <Splitter
        width={pane}
        min={GRID_WIDTH.min + extra}
        max={maxPane(extra, workspaceWidth, room)}
        onChange={setPane}
        onFit={() => setGridWidth(project.mode, null)}
      />
      <div
        className="pane pane-gantt"
        ref={ganttPane}
        // What the grid gives up to the drawer stays out of the Gantt pane: a wider one would scroll a chart at its end back.
        style={{ marginRight: paneWidth(base, extra, workspaceWidth) - pane }}
        onScroll={(e) => {
          lastLeft.current = e.currentTarget.scrollLeft;
          lastTop.current = e.currentTarget.scrollTop;
          if (lastLeft.current > 0) owed.current = 0; // scrolled since
          follow(ganttPane, gridPane)();
        }}
      >
        <Gantt
          rows={rows}
          mode={project.mode}
          scale={scale}
          calendar={calendar}
          rowHeight={rowHeight}
          statusDate={project.statusDate}
          statusTime={project.statusTime}
          today={today}
          holidays={plan.holidays}
          workingDays={project.workingDays}
          selection={selection}
          info={info}
          colorBy={colorBy}
          critical={critical}
          paneWidth={ganttWidth}
        />
      </div>
      <RowHover root={workspace} />
      {drawerId !== null && <TaskDrawer plan={plan} result={result} suggestions={suggestions} order={rows.map((row) => row.task.id)} />}
      {drawerId === null && panel === 'issues' && <IssuesPanel />}
    </main>
  );
}

/** Width of an element, kept up to date. */
function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // 0 = hidden under the report: keep the last width, so nothing re-lays out or scrolls back on return.
    const update = () => {
      if (el.clientWidth > 0) setWidth(el.clientWidth);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/** Back from the report: the grid gets the focus again, so the keyboard carries on from its active cell. */
function useFocusOnReturn(main: RefObject<HTMLElement | null>, hidden: boolean): void {
  const wasHidden = useRef(hidden);
  useEffect(() => {
    if (wasHidden.current && !hidden) main.current?.querySelector<HTMLElement>('.grid')?.focus({ preventScroll: true });
    wasHidden.current = hidden;
  }, [main, hidden]);
}

/** Draggable divider between grid and Gantt; arrow keys move it too. Double-click or Enter fits the columns again. */
function Splitter({ width, min, max, onChange, onFit }: { width: number; min: number; max: number; onChange: (width: number) => void; onFit: () => void }) {
  const { dragging, start } = useDragX();
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return; // Alt+Shift+→ indents (§7.12)
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault(); // the page doesn't scroll as well
      onChange(width + (e.key === 'ArrowLeft' ? -24 : 24));
    } else if (e.key === 'Enter') onFit();
  };
  return (
    <div
      className={dragging ? 'splitter dragging' : 'splitter'}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the task grid"
      title="Drag to resize · double-click to fit the columns"
      aria-valuenow={width}
      aria-valuetext={`${Math.round(width)} px`}
      aria-valuemin={Math.min(min, max)}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={(e) => start(e, (dx) => onChange(width + dx))}
      onKeyDown={onKeyDown}
      onDoubleClick={onFit}
    />
  );
}
