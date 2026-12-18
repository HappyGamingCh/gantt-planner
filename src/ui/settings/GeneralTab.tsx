import type { RefObject } from 'react';
import { isPlanDate, PLAN_DATE_MAX, PLAN_DATE_MIN } from '../../engine/dates';
import { formatTime, hourEnd, hourStart, hoursProblem, parseTime } from '../../engine/hours';
import type { Project, Task, TimeSettings } from '../../engine/types';
import { formatDate } from '../common/format';

export interface GeneralDraft {
  name: string;
  owner: string;
  projectStart: string;
  moveRoots: boolean;
  /** §5.14: the unit, and an hours plan's working hours as typed. */
  unit: TimeSettings['unit'];
  hoursPerDay: string;
  workStart: string;
  breakOn: boolean;
  breakStart: string;
  breakEnd: string;
}

/** The draft of a project's unit and hours (defaults: 8 hours from 08:00, a 12:00–13:00 break when one is ticked). */
export function generalTimeDraft(time: TimeSettings | undefined): Pick<GeneralDraft, 'unit' | 'hoursPerDay' | 'workStart' | 'breakOn' | 'breakStart' | 'breakEnd'> {
  return {
    unit: time?.unit ?? 'Days',
    hoursPerDay: String(time?.hoursPerDay ?? 8),
    workStart: formatTime(time?.workStart ?? 8 * 60),
    breakOn: time?.breakStart !== undefined,
    breakStart: formatTime(time?.breakStart ?? 12 * 60),
    breakEnd: formatTime(time?.breakEnd ?? 13 * 60),
  };
}

/**
 * The unit and hours a draft gives (§5.14), or a problem to show. `old`: the plan's; a plan without them that stays in
 * days keeps none (undefined), so its file gets no hours fields (§4.8).
 */
export function draftTime(draft: GeneralDraft, old: TimeSettings | undefined): { time?: TimeSettings; problem?: string } {
  if (draft.unit === 'Days' && old === undefined) return {};
  const hoursPerDay = Number(draft.hoursPerDay);
  const workStart = parseTime(draft.workStart);
  if (draft.unit === 'Days') return { time: { ...(old ?? { hoursPerDay: 8, workStart: 8 * 60 }), unit: 'Days' } };
  if (!Number.isInteger(hoursPerDay) || hoursPerDay < 1 || hoursPerDay > 24) return { problem: 'Hours per day is a whole number from 1 to 24' };
  if (workStart === undefined) return { problem: 'Work starts at a time of day, e.g. 08:00' };
  const time: TimeSettings = { unit: 'Hours', hoursPerDay, workStart };
  if (draft.breakOn) {
    const from = parseTime(draft.breakStart);
    const to = parseTime(draft.breakEnd);
    if (from === undefined || to === undefined) return { problem: 'The break is from one time to another, e.g. 12:00 to 13:00' };
    time.breakStart = from;
    time.breakEnd = to;
  }
  const problem = hoursProblem(time);
  return problem ? { problem } : { time };
}

/** "08:00–12:00, 13:00–17:00": an hours plan's working hours, for the tab to show. */
function workingHours(t: TimeSettings): string {
  const parts: string[] = [];
  let from = hourStart(0, t);
  for (let k = 1; k <= t.hoursPerDay; k++) {
    if (k === t.hoursPerDay || hourStart(k, t) !== hourEnd(k - 1, t)) {
      parts.push(`${formatTime(from)}–${formatTime(hourEnd(k - 1, t))}`);
      if (k < t.hoursPerDay) from = hourStart(k, t);
    }
  }
  return parts.join(', ');
}

/**
 * Settings › General (SPEC §7.14): name, owner, project start. In Plan mode a new start can take the root tasks on the
 * old one along (§8); Apply does both as one undo step.
 */
export function GeneralTab({
  project,
  roots,
  draft,
  onChange,
  onEnter,
  startInput,
}: {
  project: Project;
  /** Root tasks on the old Project Start (Plan mode). */
  roots: readonly Task[];
  draft: GeneralDraft;
  onChange: (draft: GeneralDraft) => void;
  /** Enter in a field applies the dialog. */
  onEnter: () => void;
  startInput: RefObject<HTMLInputElement>;
}) {
  const offer = isPlanDate(draft.projectStart) && draft.projectStart !== project.projectStart && roots.length > 0;
  const set = (fields: Partial<GeneralDraft>) => onChange({ ...draft, ...fields });
  const track = project.mode === 'Track';
  const { time, problem } = draftTime(draft, project.time);
  const converting = (project.time?.unit ?? 'Days') !== draft.unit;
  return (
    <div
      className="form"
      onKeyDown={(e) => {
        if (e.key === 'Enter') onEnter();
      }}
    >
      <label className="field">
        Project name
        <input value={draft.name} onChange={(e) => set({ name: e.target.value })} autoFocus />
      </label>
      <label className="field">
        Owner
        <input value={draft.owner} onChange={(e) => set({ owner: e.target.value })} placeholder="Shown as “Prepared by” on the report" />
      </label>
      <label className="field">
        Project start
        <input
          ref={startInput}
          type="date"
          min={PLAN_DATE_MIN}
          max={PLAN_DATE_MAX}
          value={draft.projectStart}
          onChange={(e) => set({ projectStart: e.target.value })}
        />
      </label>
      {offer && (
        <label className="check" title={roots.map((t) => `#${t.id} ${t.name}`).join('\n')}>
          <input type="checkbox" checked={draft.moveRoots} onChange={() => set({ moveRoots: !draft.moveRoots })} />
          Also move {roots.length === 1 ? 'the task that starts' : `${roots.length} tasks that start`} on {formatDate(project.projectStart)} to{' '}
          {formatDate(draft.projectStart)} (linked tasks follow)
        </label>
      )}
      <label className="field">
        Durations in
        <select value={draft.unit} disabled={track} title={track ? 'Switch to Plan mode to change the unit' : undefined} onChange={(e) => set({ unit: e.target.value as TimeSettings['unit'] })}>
          <option value="Days">Days</option>
          <option value="Hours">Hours</option>
        </select>
      </label>
      {converting && !track && (
        <p className="settings-note">
          Durations and lags will be converted{draft.unit === 'Hours' ? `: 1 day = ${time?.unit === 'Hours' ? time.hoursPerDay : Number(draft.hoursPerDay) || 8} hours` : ' to days, rounded up to half days'}.
        </p>
      )}
      {draft.unit === 'Hours' && (
        <div className="settings-hours">
          <label className="field">
            Hours per day
            <input type="number" min={1} max={24} step={1} value={draft.hoursPerDay} onChange={(e) => set({ hoursPerDay: e.target.value })} />
          </label>
          <label className="field">
            Work starts at
            <input type="time" step={60} value={draft.workStart} onChange={(e) => set({ workStart: e.target.value })} />
          </label>
          <label className="check">
            <input type="checkbox" checked={draft.breakOn} onChange={() => set({ breakOn: !draft.breakOn })} /> Break
          </label>
          {draft.breakOn && (
            <span className="settings-break">
              <input type="time" step={60} aria-label="Break from" value={draft.breakStart} onChange={(e) => set({ breakStart: e.target.value })} />
              to
              <input type="time" step={60} aria-label="Break to" value={draft.breakEnd} onChange={(e) => set({ breakEnd: e.target.value })} />
            </span>
          )}
          {problem ? (
            <p className="settings-error" role="alert">
              {problem}
            </p>
          ) : (
            time?.unit === 'Hours' && <p className="settings-hint">Working hours: {workingHours(time)}</p>
          )}
        </div>
      )}
    </div>
  );
}
