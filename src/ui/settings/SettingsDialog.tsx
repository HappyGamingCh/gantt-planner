import { useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ALL_WEEKDAYS } from '../../engine/calendar';
import { isPlanDate } from '../../engine/dates';
import type { Plan } from '../../engine/types';
import { SHEETS, findSheet, holidaysWithoutDate, resourcesWithoutName } from '../../excel/schema';
import { parseWorkingDays } from '../../excel/workingDays';
import { DATE_RANGE_MESSAGE, firstDay, rootsOnProjectStart } from '../../store/edit';
import { applySettings, firstNameProblem, resourceDrafts, sortedHolidays, type SettingsTab, type TextField } from '../../store/settings';
import { closeDialog, showToast, useStore } from '../../store/store';
import { Dialog } from '../common/Dialog';
import { addTyped, CalendarTab, halfTyped, NOTHING_TYPED } from './CalendarTab';
import { draftTime, GeneralTab, generalTimeDraft, type GeneralDraft } from './GeneralTab';
import { ResourcesTab } from './ResourcesTab';
import './Settings.css';

const TABS: readonly { id: SettingsTab; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'calendar', label: 'Calendar' },
  { id: 'resources', label: 'Resources' },
];

/**
 * Settings (SPEC §7.14), opened from More › Project settings…, Calendar… or Resources… on that tab. Every tab edits
 * a draft; Apply applies them all as one undo step, Cancel and Esc drop them. All three stay mounted, so a date typed
 * only in part is still in its box, and found by Apply, after a look at another tab.
 */
export function SettingsDialog({ plan, tab: openedOn = 'general' }: { plan: Plan; tab?: SettingsTab }) {
  const { project } = plan;
  const result = useStore((s) => s.result);
  const workbook = useStore((s) => s.file?.workbook);
  const [tab, setTab] = useState<SettingsTab>(openedOn);
  const [general, setGeneral] = useState<GeneralDraft>({ name: project.name, owner: project.owner, projectStart: project.projectStart, moveRoots: true, ...generalTimeDraft(project.time) });
  const [workingDays, setWorkingDays] = useState<number[]>(() => [...(project.workingDays ?? ALL_WEEKDAYS)]);
  const [holidays, setHolidays] = useState(() => sortedHolidays(plan.holidays));
  const [typed, setTyped] = useState(NOTHING_TYPED);
  const [initialResources] = useState(() => resourceDrafts(plan));
  const [resources, setResources] = useState(initialResources);
  const [showProblems, setShowProblems] = useState(false);
  const [focus, setFocus] = useState<{ id: number; n: number } | null>(null);
  const [set] = useState(() => new Set<TextField>()); // the fields the user sets, if only to what they show (§4.7)
  const startInput = useRef<HTMLInputElement>(null);
  const addRow = useRef<HTMLDivElement>(null);
  const ids = useId();

  const roots = project.mode === 'Plan' && result ? rootsOnProjectStart(plan, result) : [];
  const movesTo = isPlanDate(general.projectStart) ? firstDay({ project: { ...project, projectStart: general.projectStart, workingDays }, holidays }) : '';
  // Sheets Save leaves alone (§4.4, §4.5): what is edited there would be gone at the next open.
  const locked = useMemo(() => {
    const sheet = (name: string) => (workbook ? findSheet(workbook, name) : undefined);
    const holidaysSheet = sheet(SHEETS.holidays);
    const resourcesSheet = sheet(SHEETS.resources);
    return { holidays: holidaysSheet ? holidaysWithoutDate(holidaysSheet) : false, resources: resourcesSheet ? resourcesWithoutName(resourcesSheet) : false };
  }, [workbook]);
  const unreadDays = project.workingDaysText !== undefined && parseWorkingDays(project.workingDaysText.trim()) === null ? project.workingDaysText.trim() : undefined;

  /** Apply is refused: its tab comes up with the reason in view, which can stand below the part of the tab that shows. */
  const refuse = (where: SettingsTab, toField?: () => void) => {
    setTab(where);
    requestAnimationFrame(() => {
      document.getElementById(`${ids}-${where}-panel`)?.querySelector('.settings-error')?.scrollIntoView({ block: 'nearest' });
      toField?.();
    });
  };

  const apply = () => {
    // A start typed only in part, or outside 1950–2199 (a year typed in part): the field or a toast says why.
    const start = startInput.current;
    if (start?.validity.badInput || (general.projectStart !== '' && !isPlanDate(general.projectStart))) {
      return refuse('general', () => {
        if (start?.reportValidity() !== false) showToast(DATE_RANGE_MESSAGE);
      });
    }
    const { time, problem } = draftTime(general, project.time);
    if (problem) {
      showToast(problem);
      return refuse('general');
    }
    // Holiday dates typed but not added yet: Apply adds them, or says why it can't, as Add does.
    let days = holidays;
    const row = addRow.current;
    if (halfTyped(row) || typed.from !== '' || typed.to !== '' || typed.description.trim() !== '') {
      const added = addTyped(holidays, typed, row);
      if (added.message) {
        setTyped({ ...typed, message: added.message });
        return refuse('calendar', () => (row?.querySelector<HTMLInputElement>('input:invalid') ?? row?.querySelector('input'))?.focus());
      }
      days = added.list;
    }
    const bad = firstNameProblem(resources);
    if (bad >= 0) {
      setShowProblems(true);
      setFocus({ id: resources[bad]!.id, n: (focus?.n ?? 0) + 1 });
      return refuse('resources');
    }
    applySettings({ ...general, workingDays, holidays: days, initialResources, resources, time, set });
  };

  const onTabKey = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    const next = TABS[(TABS.findIndex((t) => t.id === tab) + step + TABS.length) % TABS.length]!;
    setTab(next.id);
    document.getElementById(`${ids}-${next.id}`)?.focus();
  };

  const panel = (id: SettingsTab, content: ReactNode) => (
    <div className="settings-panel" role="tabpanel" id={`${ids}-${id}-panel`} aria-labelledby={`${ids}-${id}`} hidden={tab !== id}>
      {content}
    </div>
  );
  return (
    <Dialog
      title="Settings"
      className="dialog dialog-settings"
      onCancel={closeDialog}
      actions={[
        { label: 'Apply', onClick: apply, primary: true },
        { label: 'Cancel', onClick: closeDialog },
      ]}
    >
      <div className="settings-tabs" role="tablist" aria-label="Settings" onKeyDown={onTabKey}>
        {TABS.map((t) => (
          <button
            key={t.id}
            id={`${ids}-${t.id}`}
            type="button"
            role="tab"
            className="settings-tab"
            aria-selected={tab === t.id}
            aria-controls={`${ids}-${t.id}-panel`}
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {panel('general', <GeneralTab project={project} roots={roots} startsOn={firstDay(plan)} movesTo={movesTo} draft={general} onChange={setGeneral} onSet={(field) => set.add(field)} onEnter={apply} startInput={startInput} />)}
      {panel(
        'calendar',
        <CalendarTab
          project={project}
          workingDays={workingDays}
          onWorkingDays={(days) => {
            set.add('workingDays');
            setWorkingDays(days);
          }}
          holidays={holidays}
          onHolidays={setHolidays}
          typed={typed}
          onTyped={setTyped}
          addRow={addRow}
          holidaysLocked={locked.holidays}
          unreadDays={unreadDays}
        />,
      )}
      {panel('resources', <ResourcesTab drafts={resources} onDrafts={setResources} tasks={plan.tasks} locked={locked.resources} showProblems={showProblems} focus={focus} />)}
    </Dialog>
  );
}
