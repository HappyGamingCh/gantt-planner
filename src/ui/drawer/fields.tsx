// Drawer fields (SPEC §7.9). Each saves when the user is done with it (Enter or leaving the field), so one change is
// one undo step. Esc puts the value back and leaves the field; a second Esc closes the drawer. After either key the
// drawer has the focus (leaveToSheet). Outside an edit a field shows the plan's value, so an edit the plan refused or
// normalised never stays on screen.
import { Link2 } from 'lucide-react';
import { useId, useRef, useState, type FocusEvent, type FormEvent, type KeyboardEvent } from 'react';
import { PLAN_DATE_MAX, PLAN_DATE_MIN } from '../../engine/dates';
import type { ISODate } from '../../engine/types';
import { showToast } from '../../store/store';
import { leaveToSheet } from '../common/focus';
import { formatDate } from '../common/format';
import { parseDuration } from '../common/numbers';
import { dateProblem, durationProblem, leaveField, settledText } from './logic';

type Field = HTMLInputElement | HTMLTextAreaElement;

interface DraftOptions {
  /** Why the text can't be saved; the message is shown and the field goes back to the plan's value. */
  check?: (text: string, el: Field) => string | null;
  /**
   * The value shown is only the app's own, the file's cell being blank or unreadable (isMadeUp): the same value typed,
   * or confirmed with Enter, is saved as the user's (§4.8, §5.11).
   */
  madeUp?: boolean;
}

/** Draft text of a field while it is being edited: saved through `commit` on Enter or blur, dropped on Esc. */
function useDraft(value: string, commit: (text: string) => void, { check, madeUp = false }: DraftOptions = {}) {
  const [draft, setDraft] = useState<string | null>(null); // null: not editing, show the plan's value
  const cancelled = useRef(false);
  const entered = useRef(false);
  const type = (e: FormEvent<Field>) => setDraft(e.currentTarget.value);
  return {
    value: draft ?? value,
    onChange: type,
    onInput: type, // "1" typed over the "1" shown is no change to React
    onBlur: (e: FocusEvent<Field>) => {
      const el = e.currentTarget;
      const halfTyped = el instanceof HTMLInputElement && (el.type === 'date' || el.type === 'datetime-local') && el.validity.badInput;
      // A date typed again as it was sends no event at all, so Enter takes the value shown.
      const typed = draft ?? (madeUp && entered.current ? el.value : null);
      const text = cancelled.current ? null : settledText(typed, halfTyped);
      const outcome = text === null ? {} : leaveField(text, value, check?.(text, el) ?? null, madeUp);
      cancelled.current = false;
      entered.current = false;
      setDraft(null);
      if (outcome.message) showToast(outcome.message);
      else if (outcome.save !== undefined) commit(outcome.save);
      // A half-typed date reads as '' in the DOM, which React takes for "unchanged": clear its segments by hand.
      if (halfTyped) el.value = value;
    },
    onKeyDown: (e: KeyboardEvent<Field>) => {
      if (e.key === 'Enter' && e.currentTarget.tagName === 'INPUT') {
        entered.current = true;
        leaveToSheet(e.currentTarget);
      }
      if (e.key === 'Escape') {
        cancelled.current = true;
        setDraft(null);
        leaveToSheet(e.currentTarget);
      }
    },
  };
}

/**
 * A text field; `required` is the message shown when it is left blank (the plan keeps its value). `nameOf`: it is this
 * task's name box, so a list or a table pasted into it goes into the plan (§7.15).
 */
export function TextField({ label, value, onSave, multiline, autoFocus, required, nameOf }: { label: string; value: string; onSave: (v: string) => void; multiline?: boolean; autoFocus?: boolean; required?: string; nameOf?: number }) {
  const draft = useDraft(value, onSave, { check: (text) => (required && text.trim() === '' ? required : null) });
  return multiline ? (
    <textarea className="drawer-input" aria-label={label} rows={3} {...draft} />
  ) : (
    <input className="drawer-input drawer-title" aria-label={label} data-task-name={nameOf} autoFocus={autoFocus} onFocus={(e) => autoFocus && e.target.select()} {...draft} />
  );
}

/**
 * A date input (1950–2199; a half-typed date is never saved), or the date in a static box when it can't be changed
 * here — `hint` says why, `linked` adds the link icon of a date set by predecessors (a linked start, the finish of a
 * task with an FF link). `required` is the message shown
 * when the date is cleared, for a date that can't be blank. `half` marks a start in the afternoon or a finish at midday
 * after the label (§7.9); a typed date starts in the morning. `madeUp`: the date shown is the app's own (useDraft).
 */
export function DateField({
  label,
  value,
  onSave,
  readOnly,
  hint,
  linked,
  required,
  half,
  dateTime,
  madeUp,
}: {
  label: string;
  /** `2026-11-02`, or an hours plan's `2026-11-02T13:00` (with `dateTime`). */
  value?: ISODate;
  onSave: (v: string) => void;
  readOnly?: boolean;
  hint?: string;
  linked?: boolean;
  required?: string;
  half?: 'afternoon' | 'midday';
  /** An hours plan (§7.9): a date and a time; this is the time of a date pasted without one (§7.15), `08:00`. */
  dateTime?: string;
  madeUp?: boolean;
}) {
  const draft = useDraft(value ?? '', onSave, { check: (text, el) => dateProblem(text.slice(0, 10), el instanceof HTMLInputElement && el.validity.badInput, required), madeUp });
  return (
    <label className="drawer-field" title={hint}>
      <span>
        {label}
        {half && <span className="drawer-half"> · {half}</span>}
      </span>
      {readOnly ? (
        <span className="drawer-static">
          {linked && <Link2 size={12} aria-hidden="true" />}
          {value ? (value.length > 10 ? `${formatDate(value.slice(0, 10))} ${value.slice(11)}` : formatDate(value)) : '—'}
        </span>
      ) : dateTime ? (
        <input type="datetime-local" className="drawer-input" data-time={dateTime} min={`${PLAN_DATE_MIN}T00:00`} max={`${PLAN_DATE_MAX}T23:59`} data-empty={draft.value === '' ? '' : undefined} {...draft} />
      ) : (
        <input type="date" className="drawer-input" min={PLAN_DATE_MIN} max={PLAN_DATE_MAX} data-empty={draft.value === '' ? '' : undefined} {...draft} />
      )}
    </label>
  );
}

/**
 * Planned Duration: days in steps of 0.5, 0–MAX_DAYS (0 = milestone); another decimal is rounded and a toast says so; a
 * blank isn't saved. `madeUp`: the duration shown is the app's own (useDraft).
 */
export function DaysField({ label, value, onSave, readOnly, hint, hoursPerDay, madeUp }: { label: string; value: number; onSave: (v: number) => void; readOnly?: boolean; hint?: string; hoursPerDay?: number; madeUp?: boolean }) {
  // An hours plan's durations are whole hours (§5.14).
  const unit = hoursPerDay === undefined ? 'd' : 'h';
  const save = (text: string) => {
    const { value: days, note } = parseDuration(text, hoursPerDay); // the check already refused text, negatives and blanks
    if (days === undefined) return;
    if (note) showToast(note); // first, so a message from the plan replaces it
    if (days !== value || madeUp) onSave(days);
  };
  const draft = useDraft(String(value), save, { check: (text) => durationProblem(text, hoursPerDay), madeUp });
  return (
    <label className="drawer-field" title={hint}>
      <span>{label}</span>
      {readOnly ? (
        <span className="drawer-static">
          {value}
          {unit}
        </span>
      ) : (
        <span className="days-input">
          <input className="drawer-input" inputMode={hoursPerDay === undefined ? 'decimal' : 'numeric'} maxLength={7} {...draft} />
          {unit}
        </span>
      )}
    </label>
  );
}

/**
 * §7.9 Progress: 0 / 25 / 50 / 75 / 100 and a slider. A drag saves on release; keyboard steps (arrows, PageUp/Down,
 * Home/End) only move the slider until Enter or leaving it, so one change is one edit; Esc puts it back. `readOnly`:
 * the value in a static box, `hint` saying why.
 */
export function ProgressField({ value, onSave, readOnly, hint }: { value: number; onSave: (v: number) => void; readOnly?: boolean; hint?: string }) {
  const [draft, setDraft] = useState<number | null>(null); // null: not moved, show the plan's value
  const [dragging, setDragging] = useState(false);
  const cancelled = useRef(false);
  const hintId = useId();
  if (readOnly) {
    return (
      <span className="drawer-static" title={hint}>
        {value}%
      </span>
    );
  }
  const current = draft ?? value;
  const pending = draft !== null && draft !== value && !dragging; // a keyboard change waiting for Enter
  const save = () => {
    if (draft !== null && draft !== value) onSave(draft);
    setDraft(null);
  };
  return (
    <div className="drawer-progress">
      <div className="progress-steps">
        {[0, 25, 50, 75, 100].map((p) => (
          <button key={p} type="button" className={p === value ? 'step step-on' : 'step'} onClick={() => onSave(p)}>
            {p}
          </button>
        ))}
      </div>
      <label className="progress-slider">
        <input
          type="range"
          min={0}
          max={100}
          step={5}
          value={current}
          aria-label="Progress"
          aria-describedby={pending ? hintId : undefined}
          onChange={(e) => setDraft(Number(e.target.value))}
          onPointerDown={() => setDragging(true)}
          onPointerUp={() => {
            setDragging(false);
            save();
          }}
          onPointerCancel={() => {
            // A finger that scrolls the drawer from here moved the slider as it touched it: that was no edit.
            setDragging(false);
            setDraft(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') leaveToSheet(e.currentTarget); // leaving it saves
            if (e.key === 'Escape') {
              cancelled.current = true;
              setDraft(null);
              leaveToSheet(e.currentTarget);
            }
          }}
          onBlur={() => {
            if (cancelled.current) cancelled.current = false;
            else save();
          }}
        />
        <span>{current}%</span>
      </label>
      {pending && (
        <p className="progress-hint" id={hintId}>
          Enter saves · Esc cancels
        </p>
      )}
    </div>
  );
}
