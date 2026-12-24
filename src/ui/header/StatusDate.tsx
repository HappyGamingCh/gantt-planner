// The header's status date (SPEC §7.4), with its time in an hours plan (§5.14), and "Today".
import { useEffect, useRef, useState } from 'react';
import { isPlanDate, PLAN_DATE_MAX, PLAN_DATE_MIN } from '../../engine/dates';
import { dayEnd, formatTime as clock, parseTime } from '../../engine/hours';
import type { TimeSettings } from '../../engine/types';
import { DATE_RANGE_MESSAGE, setStatusDate } from '../../store/edit';
import { showToast, todayISO } from '../../store/store';
import { formatDayMonth } from '../common/format';
import { useToday } from '../common/useToday';
import { finishEdit } from '../common/windowEvents';

/**
 * A status date typed in the header, once the user is done with it: the date to set, or null to go back to the plan's
 * date. `refused` = say why: a whole date outside 1950–2199 (§4.7), such as a year typed only in part (0202).
 */
export function settleStatusDate(text: string, current: string): { value: string | null; refused: boolean } {
  if (text === current || text === '') return { value: null, refused: false };
  return isPlanDate(text) ? { value: text, refused: false } : { value: null, refused: true };
}

/**
 * An hours plan's status time (§7.4, §5.14), set like the date: on Enter or leaving the field, or at once from a
 * picker. Without one, it shows the end of the working day.
 */
function StatusTime({ date, minutes }: { date: string; minutes: number }) {
  const value = clock(Math.min(23 * 60 + 59, minutes));
  const [draft, setDraft] = useState(value);
  const keyAt = useRef(-Infinity);
  useEffect(() => setDraft(value), [value]);
  const done = (text: string) => {
    const t = parseTime(text);
    if (t !== undefined && text !== value) setStatusDate(date, t);
    else setDraft(value);
  };
  return (
    <input
      type="time"
      step={60}
      className="status-date-input"
      aria-label="Status time"
      value={draft}
      onKeyDown={(e) => {
        keyAt.current = e.timeStamp;
        if (e.key === 'Enter') done(e.currentTarget.value);
        if (e.key === 'Escape') setDraft(value);
      }}
      onChange={(e) => {
        setDraft(e.target.value);
        const t = parseTime(e.target.value);
        // No key just pressed: a pick, set at once. Typing waits for Enter or blur.
        if (e.timeStamp - keyAt.current > 100 && t !== undefined) setStatusDate(date, t);
      }}
      onBlur={(e) => done(e.target.value)}
    />
  );
}

/**
 * §7.4 Status date input and "Today"; a hint when it isn't today. Typed text is a draft, set on Enter or on leaving
 * the field (one undo step), so the half-typed years the input reports on each key (0002, 0020, 0202) never reach the
 * plan; a date picked in the calendar is set at once. Esc puts the plan's date back.
 */
export function StatusDate({ date, hours, statusTime }: { date: string; hours?: TimeSettings; statusTime?: number }) {
  const today = useToday();
  const [draft, setDraft] = useState(date);
  const keyAt = useRef(-Infinity); // when a key was last pressed in the field
  useEffect(() => setDraft(date), [date]);
  const done = (text: string) => {
    const { value, refused } = settleStatusDate(text, date);
    if (value) setStatusDate(value);
    else setDraft(date);
    if (refused) showToast(DATE_RANGE_MESSAGE);
  };
  return (
    <div className={hours ? 'status-date status-date-hours' : 'status-date'} title={hours ? 'Progress is reported as of this time' : 'Progress is reported as of the end of this day'}>
      <label className="status-date-label" htmlFor="status-date">
        Status date
      </label>
      <span className="status-date-when">
        <input
          id="status-date"
          type="date"
          className="status-date-input"
          min={PLAN_DATE_MIN}
          max={PLAN_DATE_MAX}
          value={draft}
          onKeyDown={(e) => {
            keyAt.current = e.timeStamp;
            if (e.key === 'Enter') done(e.currentTarget.value);
            if (e.key === 'Escape') setDraft(date);
          }}
          onChange={(e) => {
            setDraft(e.target.value);
            // No key just pressed: a pick in the calendar, set at once. Typing waits for Enter or blur.
            if (e.timeStamp - keyAt.current > 100 && isPlanDate(e.target.value)) setStatusDate(e.target.value);
          }}
          onBlur={(e) => done(e.target.value)}
        />
        {hours && <StatusTime date={date} minutes={statusTime ?? dayEnd(hours)} />}
      </span>
      <button
        type="button"
        className="btn-link"
        // A click leaves focus where it is, so a half-typed date isn't refused (with a toast) on its way to today's.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (document.activeElement?.closest('.cell-editing')) finishEdit(); // but a cell being edited is left first (§7.7): its row may go
          setStatusDate(todayISO()); // does nothing when it is today already
        }}
        aria-disabled={date === today}
      >
        Today
      </button>
      {date !== today && <span className="status-date-hint">Today is {formatDayMonth(today)}</span>}
    </div>
  );
}
