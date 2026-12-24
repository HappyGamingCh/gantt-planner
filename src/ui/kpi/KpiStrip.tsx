// KPI strip (SPEC §7.5): Track mode answers "are we on track?"; Plan mode describes the plan. A chevron collapses it
// to one line (§7.3); each card explains its figure in a tooltip.
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ComputeResult, Plan, ScheduleState } from '../../engine/types';
import { assigneeCount, rowsOf } from '../../store/selectors';
import { setFilters, toggleKpis, useStore, type Filters } from '../../store/store';
import { formatDate, formatDays, formatPct, formatPts, formatVariance, withClock } from '../common/format';
import { PLAN_DURATION_HINT, PLAN_HOURS_HINT, trackHints } from './hints';
import './KpiStrip.css';

/** The grid shows late tasks only (the status filter is exactly "Late"). */
export const isLateFilter = (f: Filters) => f.statuses.length === 1 && f.statuses[0] === 'Late';

/** "N late" on the Tasks card: late tasks only, or all again. Search and assignee filters stay. */
export function toggleLateFilter(): void {
  setFilters({ statuses: isLateFilter(useStore.getState().filters) ? [] : ['Late'] });
}

export function KpiStrip({ plan, result }: { plan: Plan; result: ComputeResult }) {
  const collapsed = useStore((s) => s.kpiCollapsed);
  const lateOn = useStore((s) => isLateFilter(s.filters));
  const toggle = collapsed ? 'Show key figures' : 'Collapse key figures';
  return (
    <section className={`kpis kpis-main kpis-${plan.project.mode.toLowerCase()}${collapsed ? ' kpis-collapsed' : ''}`} aria-label="Key figures">
      {plan.project.mode === 'Track' ? (
        <TrackCards result={result} lateOn={lateOn} onShowLate={toggleLateFilter} />
      ) : (
        <PlanCards plan={plan} result={result} />
      )}
      <button type="button" className="btn btn-icon btn-quiet kpi-toggle" aria-expanded={!collapsed} aria-label={toggle} title={toggle} onClick={toggleKpis}>
        {collapsed ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronUp size={16} aria-hidden="true" />}
      </button>
    </section>
  );
}

function Card({
  label,
  value,
  extra,
  caption,
  hint,
  children,
}: {
  label: string;
  value: ReactNode;
  extra?: ReactNode;
  caption?: ReactNode;
  hint?: string;
  children?: ReactNode;
}) {
  return (
    <div className="kpi" title={hint}>
      <div className="kpi-label">{label}</div>
      <div className={typeof value === 'string' && value.length > LONG_VALUE ? 'kpi-value kpi-long' : 'kpi-value'}>
        {value}
        {extra}
      </div>
      {caption && <div className="kpi-caption">{caption}</div>}
      {children}
    </div>
  );
}

/** A longer figure (`17 Oct 26 15:00`, "Hour 454 of 1360") is set smaller where the cards are narrow (KpiStrip.css). */
const LONG_VALUE = 12;

const STATE_CLASS: Record<ScheduleState, string> = { Ahead: 'good', 'On track': 'good', 'Slightly behind': 'risk', Behind: 'bad' };

const NO_TASKS = 'No tasks yet';

/**
 * Track-mode cards; the report's first page shows the same (§9.3). With `onShowLate` (main view only) the red
 * "N late" is a button that filters the grid to late tasks. A plan without tasks shows "—", not "On track".
 */
export function TrackCards({ result, onShowLate, lateOn = false }: { result: ComputeResult; onShowLate?: () => void; lateOn?: boolean }) {
  const s = result.summary;
  const { completed, inProgress, notStarted, late, total } = s.counts;
  // Progress and Schedule are means over the tasks (milestones excluded); the dates need at least one row.
  const noWork = total === 0;
  const empty = noWork && s.milestones.total === 0;
  const hints = trackHints(s);
  const share = (n: number) => `${total > 0 ? (n / total) * 100 : 0}%`;
  // Captions (§7.5). Tasks counts milestones, not statuses: the report donut folds late tasks into its other buckets,
  // so status counts here would disagree with it.
  const milestones = <CaptionParts parts={tasksCaption(s)} />;
  const left = Math.max(0, s.durationDays - s.elapsedDays);
  // An hours plan counts hours and its dates have times (§7.5).
  const hours = s.plannedStartTime !== undefined;
  const lateLabel = onShowLate ? (
    <button type="button" className="kpi-state kpi-bad kpi-link" aria-pressed={lateOn} title={lateOn ? 'Remove the Late filter' : 'Show late tasks and milestones'} onClick={onShowLate}>
      {late} late
    </button>
  ) : (
    <span className="kpi-state kpi-bad">{late} late</span>
  );
  return (
    <>
      <Card label="Progress" value={noWork ? '—' : formatPct(s.actualPct)} caption={noWork ? NO_TASKS : `plan ${formatPct(s.plannedPct)}`} hint={noWork ? undefined : hints.progress}>
        {!noWork && (
          <div className="kpi-bar" aria-hidden="true">
            <span className="kpi-fill" style={{ width: `${s.actualPct}%` }} />
            <span className="kpi-marker" style={{ left: `${s.plannedPct}%` }} />
          </div>
        )}
      </Card>
      <Card
        label="Schedule"
        value={noWork ? '—' : formatPts(s.variancePts)}
        extra={!noWork && <span className={`kpi-state kpi-${STATE_CLASS[s.state]}`}>{s.state}</span>}
        caption={
          <>
            <abbr title="Schedule performance index">SPI</abbr> {noWork || s.spi === null ? '—' : s.spi.toFixed(2)}
          </>
        }
        hint={noWork ? undefined : hints.schedule}
      />
      <Card
        label="Finish"
        value={empty ? '—' : withClock(formatDate(s.forecastFinish), s.forecastFinishTime)}
        extra={
          !empty && (
            <span className={`kpi-chip ${s.finishVariance > 0 ? 'kpi-bad' : s.finishVariance < 0 ? 'kpi-good' : ''}`}>
              {s.finishVariance === 0 ? 'on time' : formatVariance(s.finishVariance, hours ? 'h' : 'd')}
            </span>
          )
        }
        caption={empty ? NO_TASKS : `planned ${withClock(formatDate(s.plannedFinish), s.plannedFinishTime)}`}
        hint={empty ? undefined : hints.finish}
      />
      <Card
        label="Tasks"
        value={noWork ? '0 tasks' : `${completed}/${total} done`}
        extra={late > 0 && lateLabel}
        caption={noWork || tasksCaption(s).length === 0 ? undefined : milestones}
        hint={noWork ? undefined : hints.tasks}
      >
        {!noWork && (
          <div className="kpi-bar kpi-stack" aria-hidden="true">
            <span className="st-completed" style={{ width: share(completed) }} />
            <span className="st-progress" style={{ width: share(inProgress) }} />
            <span className="st-late" style={{ width: share(late) }} />
            <span className="st-idle" style={{ width: share(notStarted) }} />
          </div>
        )}
      </Card>
      <Card
        label="Time"
        value={empty ? '—' : `${hours ? 'Hour' : 'Day'} ${s.elapsedDays} of ${s.durationDays}`}
        caption={empty ? undefined : `${left} working ${hours ? 'hour' : 'day'}${left === 1 ? '' : 's'} left`}
        hint={empty ? undefined : hints.time}
      >
        {!empty && (
          <div className="kpi-bar" aria-hidden="true">
            <span className="kpi-fill kpi-fill-time" style={{ width: `${s.durationDays > 0 ? (s.elapsedDays / s.durationDays) * 100 : 0}%` }} />
          </div>
        )}
      </Card>
    </>
  );
}

/** The Tasks card's caption (§7.5): milestones done / total, then the cancelled tasks and additions (§5.13), if any. */
export function tasksCaption(s: ComputeResult['summary']): string[] {
  return [...(s.milestones.total > 0 ? [`milestones ${s.milestones.done}/${s.milestones.total}`] : []), ...scopeCaption(s)];
}

/** "2 cancelled", "1 added" (§5.13): none, one or both. */
export function scopeCaption(s: ComputeResult['summary']): string[] {
  return [...(s.scope.cancelled > 0 ? [`${s.scope.cancelled} cancelled`] : []), ...(s.scope.added > 0 ? [`${s.scope.added} added`] : [])];
}

/** Caption parts joined with " · ", breaking only between them when the card is narrow (the report's cards). */
function CaptionParts({ parts }: { parts: string[] }) {
  if (parts.length === 1) return <>{parts[0]}</>;
  return (
    <span className="kpi-caption-parts">
      {parts.map((p, i) => (
        <span key={p}>
          {i > 0 && ' · '}
          <span className="kpi-nowrap">{p}</span>
        </span>
      ))}
    </span>
  );
}

function PlanCards({ plan, result }: { plan: Plan; result: ComputeResult }) {
  const s = result.summary;
  // An hours plan (§7.5): "32h", with the working days that makes.
  const perDay = s.plannedStartTime !== undefined && plan.project.time ? plan.project.time.hoursPerDay : undefined;
  const workDays = perDay === undefined ? 0 : Math.round((s.durationDays / perDay) * 10) / 10;
  return (
    <>
      <Card label="Start" value={withClock(formatDate(s.plannedStart), s.plannedStartTime)} />
      <Card label="Finish" value={withClock(formatDate(s.plannedFinish), s.plannedFinishTime)} />
      {perDay === undefined ? (
        <Card label="Duration" value={formatDays(s.durationDays)} caption="working days" hint={PLAN_DURATION_HINT} />
      ) : (
        <Card label="Duration" value={formatDays(s.durationDays, 'h')} caption={`${workDays} working day${workDays === 1 ? '' : 's'}`} hint={PLAN_HOURS_HINT} />
      )}
      <Card label="Tasks" value={String(s.counts.total)} caption={scopeCaption(s).length > 0 ? <CaptionParts parts={scopeCaption(s)} /> : undefined} hint="Tasks with a duration; milestones are counted separately." />
      <Card label="Milestones" value={String(s.milestones.total)} />
      <Card label="Assignees" value={String(assigneeCount(rowsOf(plan, result)))} />
    </>
  );
}
