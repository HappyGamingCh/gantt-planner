// In-cell editors (SPEC §7.7): Enter commits and moves down, Tab commits and moves right, Esc cancels; leaving the
// cell commits. A value that can't be saved says why under the cell and keeps the editor open. Assigned and
// Progress open as popovers next to the cell (CellPopovers.tsx).
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PLAN_DATE_MAX, PLAN_DATE_MIN } from '../../engine/dates';
import { dayEnd, formatTime as clock } from '../../engine/hours';
import type { EditValue } from '../../store/edit';
import { predecessorProblem } from '../../store/predecessors';
import { isMadeUp } from '../../store/rules';
import { showToast, useStore } from '../../store/store';
import { parseDuration } from '../common/numbers';
import { AssignedEditor, ProgressEditor } from './CellPopovers';
import { CANT_BE_BLANK, dateEditProblem, isDigit, opensUp } from './editing';
import { Floating, useFinish, type EditorProps } from './editorKit';

export type { Move } from './editorKit';

export function CellEditor(props: EditorProps) {
  switch (props.column.editor) {
    case 'assigned':
      return <AssignedEditor {...props} />;
    case 'progress':
      return <ProgressEditor {...props} />;
    case 'predecessors':
      return <PredecessorsEditor {...props} />;
    case 'multiline':
      return <TextAreaEditor {...props} />;
    default:
      return <InputEditor {...props} />;
  }
}

/** Text, Duration (number) and date cells. */
function InputEditor({ column, row, seed, anchor, onCommit, onCancel }: EditorProps) {
  const kind = column.editor;
  const initial = column.editValue?.(row) ?? '';
  const [value, setValue] = useState(seed !== undefined && kind !== 'date' ? seed : initial);
  const input = useRef<HTMLInputElement>(null);
  // A date with some parts typed or cleared reads as '' but isn't blank, and while the value stays '' the browser sends
  // no input event: the input itself is asked on every key and click, and again before saving.
  const [badDate, setBadDate] = useState(false);
  const halfTyped = () => kind === 'date' && !!input.current?.validity.badInput;
  const recheck = () => setBadDate(halfTyped());
  const { finish, keys, ended } = useFinish(onCommit, onCancel);
  const hintId = useId();
  const days = kind === 'number' ? parseDuration(value, row.time?.hoursPerDay) : null;
  const problem = (incomplete: boolean) => days?.error ?? (kind === 'date' ? dateEditProblem(value.slice(0, 10), incomplete) : undefined);
  const time = kind === 'date' ? row.time : undefined; // an hours plan's dates carry a time (§7.7)
  const isFinish = column.key === 'finish' || column.key === 'actualFinish';
  const error = problem(badDate);
  const hint = error ?? days?.note;
  // A value the app made up for a cell that is blank or unreadable in the file (§4.8, §5.11) looks the same once it is the
  // user's: typing it makes it so, and Enter takes it as shown. (A date typed over itself sends no input event, and a
  // letter typed on a date cell only opens the box.)
  const typed = useRef(kind === 'date' ? isDigit(seed) : seed !== undefined);
  const mine = (enter: boolean) => (enter || typed.current) && column.field !== undefined && isMadeUp(row.task, column.field);
  // null: can't be saved, the editor stays open (its hint says why); undefined: unchanged, nothing to save.
  const parsed = (enter = false): EditValue | null => {
    const incomplete = halfTyped();
    setBadDate(incomplete);
    if (problem(incomplete)) return null;
    const blank = value !== initial && value.trim() === '' ? CANT_BE_BLANK[column.key] : undefined;
    if (blank) {
      if (!ended()) showToast(blank);
      return undefined;
    }
    const unchanged = (days ? String(days.value) : value) === initial;
    if (unchanged && !mine(enter)) return undefined;
    // As shown: its date alone would be the start of that day, or its end (§8).
    if (unchanged && column.key === 'start' && row.r.plannedStartPM) return { date: value, afternoon: true };
    if (unchanged && column.key === 'finish' && row.r.plannedFinishMidday) return { date: value, afternoon: false };
    return days ? days.value : value;
  };
  return (
    <>
      <input
        ref={input}
        className={`cell-input${kind === 'date' ? ' cell-input-date' : ''}${error ? ' cell-invalid' : ''}`}
        type={time ? 'datetime-local' : kind === 'date' ? 'date' : 'text'}
        min={kind === 'date' ? (time ? `${PLAN_DATE_MIN}T00:00` : PLAN_DATE_MIN) : undefined}
        max={kind === 'date' ? (time ? `${PLAN_DATE_MAX}T23:59` : PLAN_DATE_MAX) : undefined}
        // Ctrl+V (§7.15): the time of a date pasted without one; the task a list or table pasted into its name goes below.
        data-time={time && clock(isFinish ? Math.min(23 * 60 + 59, dayEnd(time)) : time.workStart)}
        data-task-name={column.key === 'task' ? row.task.id : undefined}
        inputMode={kind === 'number' ? 'decimal' : undefined}
        aria-label={column.header('Plan')}
        aria-invalid={!!error}
        aria-describedby={hint ? hintId : undefined}
        autoFocus
        value={value}
        onFocus={(e) => {
          // Enter, F2 or double-click: a number is selected to retype; text gets the caret at its end, as F2 in Excel.
          if (seed !== undefined || kind === 'date') return;
          if (kind === 'number') e.target.select();
          else e.target.setSelectionRange(e.target.value.length, e.target.value.length);
        }}
        onInput={() => {
          typed.current = true;
        }}
        onChange={(e) => {
          setValue(e.target.value);
          if (kind === 'date') recheck();
        }}
        onKeyDown={(e) => {
          if (kind === 'date' && isDigit(e.key)) typed.current = true;
          keys(e, () => parsed(e.key === 'Enter' && !e.repeat)); // held down, Enter goes through the rows and takes nothing
        }}
        onKeyUp={kind === 'date' ? recheck : undefined}
        onClick={kind === 'date' ? recheck : undefined}
        onBlur={() => {
          // Leaving with a value that can't be saved keeps the cell as it was, and says so.
          const why = problem(halfTyped());
          if (why && !ended()) showToast(`${why} — the cell was not changed.`);
          finish(why ? undefined : (parsed() ?? undefined));
        }}
      />
      {hint && (
        <Floating anchor={anchor} id={hintId} className={error ? 'cell-hint' : 'cell-hint cell-hint-note'} role={error ? 'alert' : 'status'}>
          {hint}
        </Floating>
      )}
    </>
  );
}

/** Remarks keep their line breaks (§4.8): Alt+Enter or Shift+Enter adds one, as in Excel; Enter saves. */
function TextAreaEditor({ column, row, seed, onCommit, onCancel }: EditorProps) {
  const initial = column.editValue?.(row) ?? '';
  const [value, setValue] = useState(seed ?? initial);
  const { finish, keys } = useFinish(onCommit, onCancel);
  const parsed = () => (value === initial ? undefined : value);
  const box = useRef<HTMLTextAreaElement>(null);
  const lines = Math.min(6, value.split('\n').length);
  // Without room under its cell it opens upwards, as the popovers do (the grid can't scroll further down than the Gantt).
  useLayoutEffect(() => {
    const el = box.current;
    const cell = el?.parentElement?.getBoundingClientRect();
    const pane = el?.closest('.pane-grid');
    if (!el || !cell || !pane) return;
    const { top } = pane.getBoundingClientRect();
    el.classList.toggle('cell-textarea-up', opensUp(cell, el.offsetHeight, { top, bottom: top + pane.clientHeight }));
  }, [lines]);
  // The caret goes to the end, behind a typed character too (a textarea starts at 0), and only then the focus into the
  // box: that is when the browser scrolls the text to the caret.
  useLayoutEffect(() => {
    const el = box.current;
    el?.setSelectionRange(el.value.length, el.value.length);
    el?.focus();
  }, []);
  return (
    <textarea
      ref={box}
      className="cell-input cell-textarea"
      aria-label={column.header('Plan')}
      rows={lines}
      wrap="off"
      value={value}
      onWheel={(e) => {
        const { scrollTop, scrollHeight, clientHeight } = e.currentTarget;
        if (e.deltaY < 0 ? scrollTop > 0 : scrollTop + clientHeight < scrollHeight - 1) e.stopPropagation(); // its text scrolls, not the rows
      }}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || !(e.altKey || e.shiftKey)) return keys(e, parsed);
        e.preventDefault();
        const ta = e.currentTarget;
        ta.setRangeText('\n', ta.selectionStart, ta.selectionEnd, 'end');
        setValue(ta.value);
      }}
      onBlur={() => finish(parsed())}
    />
  );
}

function PredecessorsEditor({ column, row, seed, anchor, tasks, onCommit, onCancel }: EditorProps) {
  const initial = column.editValue?.(row) ?? '';
  const [value, setValue] = useState(seed ?? initial);
  const { finish, keys } = useFinish(onCommit, onCancel);
  const parsed = () => (value === initial ? undefined : value); // left as the cell shows them, the file's own spelling stays (§8)
  const hintId = useId();
  const result = useStore((s) => s.result);
  const summaries = useMemo(() => result?.tasks.filter((r) => r.summary).map((r) => r.id) ?? [], [result]);
  const problem = useMemo(() => predecessorProblem(value, row.task, tasks, summaries, row.time?.hoursPerDay), [value, row.task, tasks, summaries, row.time]);
  return (
    <>
      <input
        className={`cell-input${problem ? ' cell-invalid' : ''}`}
        aria-label="Predecessors"
        aria-invalid={!!problem}
        aria-describedby={problem ? hintId : undefined}
        autoFocus
        value={value}
        onFocus={(e) => (seed === undefined ? e.target.setSelectionRange(e.target.value.length, e.target.value.length) : undefined)}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => keys(e, parsed)}
        onBlur={() => finish(parsed())}
      />
      {problem && (
        <Floating anchor={anchor} id={hintId} className="cell-hint" role="alert">
          {problem}
        </Floating>
      )}
    </>
  );
}
