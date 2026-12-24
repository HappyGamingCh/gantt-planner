// Header (SPEC §7.4): name (click to rename) and file chip, Plan | Track, status date, issues badge, Open, Save, Report,
// Print Gantt, More.
import { Activity, CalendarDays, FileDown, FilePlus, Info, Keyboard, ListOrdered, Lock, MoreHorizontal, PencilLine, PencilRuler, Printer, SaveAll, Settings, Users } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { SAMPLE_FILE_NAME } from '../../sample/sampleWorkbook';
import { askRenumber, setMode, updateProject } from '../../store/edit';
import { askNewPlan, downloadTemplate, openPicked, save, saveAs } from '../../store/files';
import { changesUnsaved } from '../../store/selectors';
import { openSettings } from '../../store/settings';
import { openIssues, openPrint, openReport, useStore, type State } from '../../store/store';
import { AppMark } from '../common/AppMark';
import { ignoreHeldEnter } from '../common/focus';
import { formatTime } from '../common/format';
import { Menu } from '../common/Menu';
import { Segmented } from '../common/Segmented';
import { shortcutKey } from '../common/windowEvents';
import { IssuesBadge } from '../issues/IssuesBadge';
import { StatusDate } from './StatusDate';
import './Header.css';

// §7.4: each option says what its mode is for (icon + tooltip); the icon is aria-hidden, so the option's text (and
// QA's textContent) stays "Plan" / "Track".
const MODES = [
  {
    value: 'Plan',
    label: 'Plan',
    icon: <PencilRuler size={14} aria-hidden="true" />,
    title: 'Plan mode: build and adjust the baseline (dates, durations, links)',
  },
  { value: 'Track', label: 'Track', icon: <Activity size={14} aria-hidden="true" />, title: 'Track mode: update progress against the baseline' },
] as const;

/**
 * Whether the file holds the plan while nothing is unsaved: the one it was opened from or saved to. Not the sample, which
 * has none yet (§7.10), nor a download, which the app can't follow to the disk (§3.5): Save stays on for these.
 */
const inFile = (s: State) => !!s.file?.handle || (!s.savedAt && s.file?.name !== SAMPLE_FILE_NAME);

/** §7.4 Save is off while there is nothing to save. */
const canSave = (s: State) => !s.busy && (s.dirty || !inFile(s));

/** §7.4 The file chip's save state. */
function saveState(s: State): string {
  if (s.busy === 'opening') return s.opening ? `Opening ${s.opening}…` : 'Opening…';
  if (s.busy === 'saving') return 'Saving…';
  if (s.dirty) return 'Unsaved changes';
  // Without a handle, Save was a download (fallback, §3.5): the app can't tell that the file reached the disk.
  if (s.savedAt) return `${s.file?.handle ? 'Saved' : 'Downloaded'} ${formatTime(s.savedAt)}`;
  return inFile(s) ? 'Saved' : 'Not saved yet';
}

/** Fallback (§3.5): until the first download, the file chip says where Save will put the plan. */
export const downloadHint = (s: State) => s.fallback && !s.busy && !s.file?.handle && !s.savedAt;

export function Header() {
  const project = useStore((s) => s.plan?.project);
  const busy = useStore((s) => !!s.busy);
  const saves = useStore(canSave);
  const setDialog = (dialog: State['dialog']) => useStore.setState({ dialog });
  if (!project) return null;
  return (
    <header className="header">
      <div className="header-title">
        <AppMark />
        <div className="header-name">
          <ProjectName name={project.name} />
          <FileChip />
        </div>
      </div>
      <ModeSwitch mode={project.mode} />
      <div className="header-actions">
        <StatusDate date={project.statusDate} hours={project.time?.unit === 'Hours' ? project.time : undefined} statusTime={project.statusTime} />
        <IssuesBadge />
        <button type="button" className="btn" onClick={openPicked} disabled={busy} title="Open (Ctrl+O)">
          Open
        </button>
        {/* aria-disabled, not disabled, as Today is: a button that turns itself off keeps the keyboard focus (§10) */}
        <button type="button" className="btn btn-primary" onClick={() => saves && void save()} aria-disabled={!saves} title="Save (Ctrl+S)">
          Save
        </button>
        <button type="button" className="btn" onClick={openReport} title="Progress report to print or save as PDF">
          Report
        </button>
        {/* Below 1100 px only its icon shows (Header.css), so the project name and file chip keep their room */}
        <button type="button" className="btn header-print" onClick={openPrint} aria-label="Print Gantt" title="The grid and Gantt as shown, to print or save as PDF (Ctrl+P)">
          <Printer size={16} aria-hidden="true" />
          <span className="header-print-label">Print Gantt</span>
        </button>
        <Menu
          label="More"
          quiet
          icon={<MoreHorizontal size={18} aria-hidden="true" />}
          items={[
            { label: 'New plan', icon: <FilePlus size={16} />, onSelect: askNewPlan },
            { label: 'Save as…', icon: <SaveAll size={16} />, shortcut: 'Ctrl+Shift+S', onSelect: () => void saveAs() },
            { label: 'Download blank template', icon: <FileDown size={16} />, onSelect: () => void downloadTemplate() },
            'separator',
            { label: 'Project settings…', icon: <Settings size={16} />, onSelect: () => openSettings('general') },
            { label: 'Calendar…', icon: <CalendarDays size={16} />, onSelect: () => openSettings('calendar') },
            { label: 'Resources…', icon: <Users size={16} />, onSelect: () => openSettings('resources') },
            ...(project.mode === 'Plan' ? [{ label: 'Renumber IDs…', icon: <ListOrdered size={16} />, onSelect: askRenumber }] : []),
            'separator',
            { label: 'Keyboard shortcuts', icon: <Keyboard size={16} />, shortcut: '?', onSelect: () => setDialog({ kind: 'shortcuts' }) },
            { label: 'About', icon: <Info size={16} />, onSelect: () => setDialog({ kind: 'about' }) },
          ]}
        />
      </div>
    </header>
  );
}

/**
 * §7.4 Mode switch with a caption under it: Plan (violet, "Editing the baseline") changes the baseline; Track (the
 * daily mode, neutral, "Baseline locked") doesn't. Plan from Track still asks first (§6, setMode).
 */
export function ModeSwitch({ mode }: { mode: 'Plan' | 'Track' }) {
  const plan = mode === 'Plan';
  return (
    <div className={`mode-switch mode-switch-${mode.toLowerCase()}`}>
      <Segmented label="Mode" className="segmented segmented-mode" options={MODES} value={mode} onChange={setMode} describedBy="mode-caption" />
      <span id="mode-caption" className={plan ? 'mode-caption mode-caption-plan' : 'mode-caption'}>
        {plan ? <PencilLine size={12} aria-hidden="true" /> : <Lock size={12} aria-hidden="true" />}
        {plan ? 'Editing the baseline' : 'Baseline locked'}
      </span>
    </div>
  );
}

/**
 * Click the name to rename the project; Enter saves, Esc cancels. After these and Ctrl+S, which saves the name too, the
 * name has the keyboard focus again; a click elsewhere takes it there.
 */
function ProjectName({ name }: { name: string }) {
  const [editing, setEditing] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const byKey = useRef(false);
  useEffect(() => {
    if (!editing && byKey.current) button.current?.focus();
    byKey.current = false;
  }, [editing]);
  if (!editing) {
    return (
      <h1>
        <button ref={button} type="button" className="name-button" title="Rename the project" onClick={() => setEditing(true)} onKeyDown={ignoreHeldEnter}>
          {name}
        </button>
      </h1>
    );
  }
  const done = (value: string) => {
    setEditing(false);
    if (value.trim() !== '' && value !== name) updateProject({ name: value });
  };
  return (
    <input
      className="name-input"
      aria-label="Project name"
      defaultValue={name}
      autoFocus
      onFocus={(e) => e.target.select()}
      onBlur={(e) => done(e.target.value)}
      onKeyDown={(e) => {
        byKey.current = e.key === 'Enter' || e.key === 'Escape' || ((e.ctrlKey || e.metaKey) && shortcutKey(e) === 's');
        if (e.key === 'Enter') {
          e.preventDefault(); // or the same press clicks the name, which has the focus by then
          done(e.currentTarget.value);
        }
        if (e.key === 'Escape') setEditing(false);
      }}
    />
  );
}

function FileChip() {
  const fileName = useStore((s) => s.file?.name ?? '');
  const state = useStore(saveState);
  const opening = useStore((s) => s.busy === 'opening');
  const dirty = useStore((s) => s.dirty);
  // Changes the last Save hasn't written yet (load fills, plan recalculations); a saved list is no reason to look.
  const unsaved = useStore(changesUnsaved);
  const downloads = useStore(downloadHint);
  return (
    <p className="file-chip">
      <span className="file-name">{fileName}</span>
      <span aria-hidden="true">·</span>
      {dirty && <span className="dot" aria-hidden="true" />}
      {dirty && unsaved && !opening ? (
        <button type="button" className="file-state-link" onClick={() => openIssues('changes')} title="Show what the app filled or corrected">
          {state}
        </button>
      ) : (
        <span className={opening ? 'file-opening' : undefined}>{state}</span>
      )}
      {downloads && (
        <>
          <span aria-hidden="true">·</span>
          <span className="file-hint" title="Your browser can't save directly to the file. Saving will download a new copy.">
            Save downloads a copy
          </span>
        </>
      )}
    </p>
  );
}
