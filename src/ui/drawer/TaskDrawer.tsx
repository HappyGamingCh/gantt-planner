// Task drawer (SPEC §7.9): every field of one task. Plan mode puts the plan first and folds the actuals away;
// Track mode puts progress and actuals first and shows the plan read-only (except tasks added this session).
import { ChevronDown, ChevronUp, Lock, Trash2, X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import type { ComputeResult, Plan, TimeSettings } from '../../engine/types';
import { deleteTasks, editTask, finishSetByLink, leafIdsOf, readOnlyReason, setScope, type EditField } from '../../store/edit';
import { successorsOf } from '../../store/predecessors';
import { isMadeUp } from '../../store/rules';
import { closeDrawer, drawerFocused, nameFocused, openDrawer, revealTask, useStore, type ScopeChoice } from '../../store/store';
import { AssigneeInput } from '../common/AssigneeInput';
import { restoreFocus, tabFromField } from '../common/focus';
import { dayEnd, formatTime as clock, hoursPerDayOf } from '../../engine/hours';
import { formatVariance, placeText, unitOf } from '../common/format';
import { Segmented, type SegmentedOption } from '../common/Segmented';
import { DateField, DaysField, ProgressField, TextField } from './fields';
import { drawerChips, neighbours } from './logic';
import { PredecessorEditor } from './PredecessorEditor';
import { SummaryDetails } from './SummaryDetails';
import './Drawer.css';

/** §5.13 Scope, in the drawer's own words. */
const SCOPES: readonly SegmentedOption<ScopeChoice>[] = [
  { value: 'Original', label: 'Original', title: 'Work in the original plan' },
  { value: 'Addition', label: 'Addition', title: 'Work added after the plan was agreed' },
  { value: 'Cancelled', label: 'Cancelled', title: "Planned work that won't be done: the tasks after it still follow it, but it isn't counted" },
];

/** `order`: the task IDs of the rows as shown (search and filters applied), for the previous / next buttons. */
export function TaskDrawer({ plan, result, suggestions, order }: { plan: Plan; result: ComputeResult; suggestions: readonly string[]; order: readonly number[] }) {
  const id = useStore((s) => s.drawerId);
  const focus = useStore((s) => s.nameFocus !== null && s.nameFocus === s.drawerId);
  useEffect(() => {
    if (focus) nameFocused();
  }, [focus]);
  // Opened from the keyboard (Enter on the ID, Shift+F2): the drawer takes the focus, so Tab reaches its fields and
  // one Esc closes it. Closing it gives the focus back to the grid when it would fall to the page.
  const aside = useRef<HTMLElement>(null);
  const takeFocus = useStore((s) => s.drawerFocus);
  useEffect(() => {
    if (!takeFocus) return;
    aside.current?.focus({ preventScroll: true });
    drawerFocused();
  }, [takeFocus]);
  useEffect(() => () => restoreFocus(null), []);
  const task = plan.tasks.find((t) => t.id === id);
  const r = result.tasks.find((t) => t.id === id);
  if (!task || !r) return null;
  const mode = plan.project.mode;
  const reason = (field: EditField) => readOnlyReason(field, task, r, mode) ?? undefined;
  const locked = (field: EditField) => reason(field) !== undefined;
  const edit = (field: EditField) => (value: string | number | string[]) => editTask(task.id, field, value);
  const successors = successorsOf(r, hoursPerDayOf(plan.project.time)).map((l) => ({ id: l.predId, name: plan.tasks.find((t) => t.id === l.predId)?.name, type: l.type }));
  const { prev, next } = neighbours(plan.tasks, order, task.id);
  const go = (to: number) => {
    revealTask(to);
    openDrawer(to);
  };
  // Fields below are keyed by task: switching tasks starts each from the plan, never from another task's draft.

  const assigned = (
    <Section key="assigned" title="Assigned">
      <AssigneeInput key={task.id} names={task.assigned} suggestions={suggestions} onChange={edit('assigned')} />
    </Section>
  );
  const predecessors = (
    <Section key="predecessors" title="Predecessors" locked={reason('predecessorsText')}>
      <PredecessorEditor key={task.id} task={task} tasks={plan.tasks} editable={!locked('predecessorsText')} />
    </Section>
  );
  // An hours plan's dates carry their times (§7.9): `2026-11-02T13:00` for the date-time fields.
  const hours = plan.project.time?.unit === 'Hours' ? plan.project.time : undefined;
  const timeOf = (h: TimeSettings, minutes: number | undefined, kind: 'start' | 'finish') => clock(Math.min(23 * 60 + 59, minutes ?? (kind === 'start' ? h.workStart : dayEnd(h))));
  const at = (d: string | undefined, minutes: number | undefined, kind: 'start' | 'finish') => (!d || !hours ? d : `${d}T${timeOf(hours, minutes, kind)}`);
  const startTime = hours && timeOf(hours, undefined, 'start');
  const finishTime = hours && timeOf(hours, undefined, 'finish');
  const planned = (
    <Section key="planned" title="Planned" locked={reason('plannedDuration')}>
      <div className={hours ? 'drawer-row drawer-row-plan drawer-row-hours' : 'drawer-row drawer-row-plan'}>
        <DateField
          key={`start-${task.id}`}
          label="Start"
          value={at(r.plannedStart, r.plannedStartTime, 'start')}
          // Taken as shown (a made-up one, with Enter), a start in the afternoon stays there: its date alone is the morning (§8).
          onSave={(date) => editTask(task.id, 'plannedStart', r.plannedStartPM && date === r.plannedStart ? { date, afternoon: true } : date)}
          readOnly={locked('plannedStart')}
          hint={reason('plannedStart')}
          linked={r.links.length > 0}
          half={r.plannedStartPM ? 'afternoon' : undefined}
          dateTime={startTime}
          madeUp={isMadeUp(task, 'plannedStart')}
        />
        <DaysField key={`duration-${task.id}`} label="Duration" value={r.plannedDuration} onSave={edit('plannedDuration')} readOnly={locked('plannedDuration')} hint={reason('plannedDuration')} hoursPerDay={hours?.hoursPerDay} madeUp={isMadeUp(task, 'plannedDuration')} />
        <DateField
          key={`finish-${task.id}`}
          label="Finish"
          value={at(r.plannedFinish, r.plannedFinishTime, 'finish')}
          // Taken as shown (a made-up one, with Enter), a finish at midday stays there: its date alone is the end of that day (§8).
          onSave={(date) => editTask(task.id, 'plannedFinish', r.plannedFinishMidday && date === r.plannedFinish ? { date, afternoon: false } : date)}
          readOnly={locked('plannedFinish')}
          hint={reason('plannedFinish')}
          linked={finishSetByLink(r)}
          required="Finish can't be blank — change the duration instead"
          half={r.plannedFinishMidday ? 'midday' : undefined}
          dateTime={finishTime}
          madeUp={isMadeUp(task, 'plannedFinish')}
        />
      </div>
    </Section>
  );
  const progress = (
    <Section key="progress" title="Progress" locked={reason('progress')}>
      <ProgressField key={task.id} value={r.progress} onSave={edit('progress')} readOnly={locked('progress')} hint={reason('progress')} />
    </Section>
  );
  const actual = (
    <Section key="actual" title="Actual" locked={reason('actualStart')}>
      <div className={hours ? 'drawer-row drawer-row-stack' : 'drawer-row'}>
        <DateField key={`start-${task.id}`} label="Start" value={at(r.actualStart, r.actualStartTime, 'start')} onSave={edit('actualStart')} readOnly={locked('actualStart')} hint={reason('actualStart')} dateTime={startTime} />
        <DateField key={`finish-${task.id}`} label="Finish" value={at(task.actualFinish, r.actualFinishTime, 'finish')} onSave={edit('actualFinish')} readOnly={locked('actualFinish')} hint={reason('actualFinish')} dateTime={finishTime} />
      </div>
    </Section>
  );
  const forecast = (
    <Section key="forecast" title="Forecast">
      {r.status === 'Cancelled' ? (
        <p className="drawer-empty">Cancelled: no forecast.</p>
      ) : (
        <p className="drawer-value">
          {placeText(r, 'forecast', 'start')} → {placeText(r, 'forecast', 'finish')}
          {r.variance !== 0 && (
            <>
              {' · '}
              <span className={r.variance > 0 ? 'text-late' : 'text-early'}>{formatVariance(r.variance, unitOf(r))}</span>
            </>
          )}
        </p>
      )}
    </Section>
  );
  // §7.9: in Track mode after the forecast (cancelling is a tracking action), in Plan mode above Remarks.
  const scope = (
    <Section key="scope" title="Scope">
      <Segmented<ScopeChoice | ''> label="Scope" className="segmented segmented-scope" options={SCOPES} value={scopeValue(plan, result, task.id)} onChange={(v) => setScope(task.id, v === 'Original' || v === '' ? undefined : v)} />
    </Section>
  );
  const rest = [
    <Section key="successors" title="Successors">
      {successors.length === 0 ? (
        <p className="drawer-empty">No task depends on this one.</p>
      ) : (
        <ul className="succ-list">
          {successors.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                className="btn-link"
                onClick={() => {
                  revealTask(s.id);
                  openDrawer(s.id, { focus: true }); // this button goes: the drawer takes the focus
                }}
              >
                #{s.id} {s.name}
              </button>{' '}
              <span className="text-muted">({s.type})</span>
            </li>
          ))}
        </ul>
      )}
    </Section>,
    <Section key="remarks" title="Remarks">
      <TextField key={task.id} label="Remarks" value={task.remarks} onSave={edit('remarks')} multiline />
    </Section>,
  ];
  // A major task (§5.12): its roll-up, read-only, its tasks' Scope and its remarks.
  const sections = r.summary
    ? [<SummaryDetails key="summary" r={r} />, scope, rest[1]]
    : mode === 'Plan'
      ? [assigned, predecessors, planned, <details key="actuals" className="drawer-fold"><summary>Actual and forecast</summary>{progress}{actual}{forecast}</details>, rest[0], scope, rest[1]]
      : [progress, actual, forecast, scope, assigned, planned, predecessors, ...rest];

  return (
    <aside ref={aside} className="sheet drawer" aria-label={`Task ${task.id}`} tabIndex={-1} onKeyDown={tabFromField}>
      <div className="drawer-head">
        <span className="drawer-id">#{task.id}</span>
        {task.isNewThisSession && <span className="new-tag">New</span>}
        <div className="drawer-nav">
          <StepButtons prev={prev} next={next} go={go} />
          <button type="button" className="btn btn-icon btn-quiet" aria-label="Close" onClick={closeDrawer}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="drawer-name">
        <TextField key={task.id} label="Task name" value={task.name} onSave={edit('name')} autoFocus={focus} required="A task needs a name" nameOf={task.id} />
        <div className="drawer-chips">
          {drawerChips(r).map((chip) => (
            <span key={chip.label} className={`status-chip st-${chip.slug}`}>
              {chip.label}
            </span>
          ))}
        </div>
      </div>
      <div className="drawer-body">{sections}</div>
      <div className="drawer-foot">
        <button type="button" className="btn btn-danger" onClick={() => deleteTasks([task.id])}>
          <Trash2 size={16} aria-hidden="true" /> {r.summary ? 'Delete major task' : 'Delete task'}
        </button>
        <button type="button" className="btn btn-primary" onClick={closeDrawer}>
          Done
        </button>
      </div>
    </aside>
  );
}

/** The Scope shown (§7.9): the task's; a major task's when its leaf tasks all have one, none when they differ. */
function scopeValue(plan: Plan, result: ComputeResult, id: number): ScopeChoice | '' {
  const scopes = new Set(leafIdsOf(plan.tasks, id).map((leaf) => result.tasks.find((t) => t.id === leaf)?.scope ?? 'Original'));
  return scopes.size === 1 ? [...scopes][0]! : '';
}

/** Previous / next task. aria-disabled, not disabled: stepping onto the first / last row keeps the focus on the button pressed. */
export function StepButtons({ prev, next, go }: { prev?: number; next?: number; go: (id: number) => void }) {
  return (
    <>
      <button type="button" className="btn btn-icon btn-quiet" aria-label="Previous task" title="Previous task" aria-disabled={prev === undefined} onClick={() => prev !== undefined && go(prev)}>
        <ChevronUp size={16} aria-hidden="true" />
      </button>
      <button type="button" className="btn btn-icon btn-quiet" aria-label="Next task" title="Next task" aria-disabled={next === undefined} onClick={() => next !== undefined && go(next)}>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
    </>
  );
}

/** `locked`: why its values can't be changed here. */
function Section({ title, locked, children }: { title: string; locked?: string; children: ReactNode }) {
  return (
    <section className="drawer-section">
      <h3>
        {title}
        {locked && <Lock size={12} aria-label={locked} />}
      </h3>
      {children}
    </section>
  );
}
