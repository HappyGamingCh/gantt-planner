// Timeline header (SPEC §7.8): months on top; days, ISO weeks or Monday ticks below; holidays. The status date and
// today are chips in the top tier with a short line down through the bottom tier, so no date label is covered.
// `children` sit over its right corner (the main view's Gantt controls); `rightInset` keeps the chips clear of them.
import type { ReactNode } from 'react';
import { TIMELINE_HEIGHT } from '../../config';
import { toDayNumber } from '../../engine/dates';
import type { Holiday, ISODate } from '../../engine/types';
import { dayEnd } from '../../engine/hours';
import { formatDayMonth, withClock } from '../common/format';
import { bottomSegments, daySegments, dayText, gridColumns, hourSegments, layoutChips, monthLabelOffset, monthSegments, monthText, showsHolidays, statusX, weekendDays, weeksApart, type ChipBox, type GanttScale } from './scale';

const TIER = TIMELINE_HEIGHT / 2;
/** Height of a holiday's mark at the foot of the bottom tier when a cell holds a week label, not a day number. */
const HOLIDAY_STRIP = 4;

export function Timeline({
  scale,
  width,
  holidays,
  workingDays,
  statusDate,
  statusTime,
  today,
  rightInset = 0,
  children,
}: {
  scale: GanttScale;
  width: number;
  /** The non-working days drawn (daysOff): holidays and weekdays the project doesn't work. */
  holidays: Holiday[];
  /** The project's working weekdays (§4.2): only a worked Saturday or Sunday gets the weekend mark. */
  workingDays?: readonly number[];
  statusDate?: ISODate;
  /** An hours plan's status time (§5.14); its line is drawn at it. */
  statusTime?: number;
  today?: ISODate;
  /** Px at the right end the chips keep clear of (the Gantt corner over it). */
  rightInset?: number;
  children?: ReactNode;
}) {
  const { px, detail } = scale;
  // The Hour zoom (§7.8): days on top, their working hours below; every other zoom: months, then days, weeks or ticks.
  const byHour = detail === 'hour' && scale.time !== undefined;
  const cells = detail === 'day' || byHour; // the bottom tier's cells are days, or hours inside them
  // Names as long as they fit: "Nov 2026", "Nov" or the year; "Mon 2 Nov 2026" or "2 Nov".
  const months = byHour
    ? daySegments(scale.start, scale.days).map((d) => ({ ...d, label: dayText(d.label, px) }))
    : monthSegments(scale.start, scale.days, px).map((m) => ({ ...m, label: monthText(m.label, px) }));
  const bottom = byHour ? hourSegments(scale.days, scale.time!) : bottomSegments(scale.start, scale.days, detail === 'hour' ? 'day' : detail);
  const mondays = new Set(gridColumns(scale).weeks); // the months' first days where weeks are too close
  const ticks = cells || weeksApart(px) ? bottom.map((b) => b.day) : [...mondays].filter((d) => !months.some((m) => m.day === d));
  const shaded = showsHolidays(scale) ? holidays : [];
  const daysOff = new Set(shaded.map((h) => toDayNumber(h.date) - toDayNumber(scale.start)));
  // §7.8 Weekends: with day numbers or hours, Saturday and Sunday cells are marked (a holiday's grey wins).
  const weekend = new Set(cells ? weekendDays(scale, workingDays) : []);
  // The same x as the chart's lines: the status date at the end of its day (an hours plan: at its time), today in the
  // middle of its day.
  const hours = scale.time;
  const status = statusDate
    ? { x: statusX(scale, statusDate, statusTime), text: `Status · ${hours ? withClock(formatDayMonth(statusDate), statusTime ?? dayEnd(hours)) : formatDayMonth(statusDate)}` }
    : undefined;
  const now = today ? { x: scale.x(today) + px / 2, text: 'Today' } : undefined;
  let chips = layoutChips(width, status, now, rightInset);
  // A Today chip moved off its line (beside the Status chip, or clear of the corner) names its date, so it is never
  // read as the date under it.
  if (today && now && chips.today && Math.abs(chips.today.cx - now.x) > chips.today.w / 2) {
    const dated = layoutChips(width, status, { ...now, text: `Today · ${formatDayMonth(today)}` }, rightInset);
    if (dated.today) chips = dated;
  }
  const placed = [chips.status, chips.today].filter((c): c is ChipBox => c !== undefined);
  return (
    <div className="timeline">
      {/* HTML, so a month's name stays at the left edge while any of the month is in view (sticky). */}
      <div className="tl-months" style={{ width, height: TIER }} aria-hidden="true">
        {months.map((m) => {
          const offset = monthLabelOffset(m, px, placed, width);
          // The last month stops at `width`: the scale it gets can run up to a day past it (fillScale).
          return (
            <div key={m.day} className="tl-month-cell" style={{ width: Math.max(0, Math.min(m.days * px, width - m.day * px)) }}>
              {offset !== null && (
                <span className="tl-month" style={{ marginLeft: offset }}>
                  {m.label}
                </span>
              )}
            </div>
          );
        })}
      </div>
      <svg width={width} height={TIMELINE_HEIGHT} aria-hidden="true">
        {[...weekend].filter((d) => !daysOff.has(d)).map((d) => (
          <rect key={`we-${d}`} className="tl-weekend" x={d * px} y={TIER} width={px} height={TIER} />
        ))}
        {/* Day detail: the whole cell under its day number. Otherwise a strip at the foot of the tier, so no week
            label runs across a grey box; the whole cell still shows the tooltip. */}
        {shaded.map((h) =>
          cells ? (
            <rect key={h.date} className="tl-holiday" x={scale.x(h.date)} y={TIER} width={px} height={TIER}>
              <title>{h.description || 'Holiday'}</title>
            </rect>
          ) : (
            <g key={h.date}>
              <title>{h.description || 'Holiday'}</title>
              <rect className="tl-holiday-hit" x={scale.x(h.date)} y={TIER} width={px} height={TIER} />
              <rect className="tl-holiday" x={scale.x(h.date)} y={TIMELINE_HEIGHT - HOLIDAY_STRIP} width={px} height={HOLIDAY_STRIP} />
            </g>
          ),
        )}
        {months.map((m) => (
          <line key={m.day} className="tl-line" x1={m.day * px + 0.5} x2={m.day * px + 0.5} y1={0} y2={TIMELINE_HEIGHT} />
        ))}
        <line className="tl-line" x1={0} x2={width} y1={TIER + 0.5} y2={TIER + 0.5} />
        {ticks.map((day) => (
          <line
            key={day}
            className={(detail === 'day' && mondays.has(day)) || (byHour && Number.isInteger(day)) ? 'tl-tick tl-week' : 'tl-tick'}
            x1={day * px + 0.5}
            x2={day * px + 0.5}
            y1={TIER}
            y2={TIMELINE_HEIGHT}
          />
        ))}
        {now && <line className="today-line" x1={now.x} x2={now.x} y1={TIER - 3} y2={TIMELINE_HEIGHT} />}
        {status && <line className="sd-line" x1={status.x} x2={status.x} y1={TIER - 3} y2={TIMELINE_HEIGHT} />}
        {bottom.map((b) => {
          const day = Math.floor(b.day); // an hour's day
          return (
            <text
              key={b.day}
              className={cells && daysOff.has(day) ? 'tl-day tl-day-off' : weekend.has(day) ? 'tl-day tl-day-weekend' : 'tl-day'}
              x={cells ? (b.day + b.days / 2) * px : b.day * px + 4}
              y={TIER + TIER / 2}
              textAnchor={cells ? 'middle' : 'start'}
            >
              {cells || (b.days * px >= 18 && b.day * px + 4 + b.label.length * 6.2 <= width) ? b.label : ''}
            </text>
          );
        })}
        {chips.today && <Chip chip={chips.today} className="tl-today" />}
        {chips.status && <Chip chip={chips.status} className="tl-status" />}
      </svg>
      {children}
    </div>
  );
}

/** Label chip in the top tier, over its line (or beside it, when it had to move). */
function Chip({ chip, className }: { chip: ChipBox; className: string }) {
  return (
    <g className={className}>
      <rect x={chip.cx - chip.w / 2} y={3} width={chip.w} height={TIER - 6} rx={(TIER - 6) / 2} />
      <text x={chip.cx} y={TIER / 2} textAnchor="middle">
        {chip.text}
      </text>
    </g>
  );
}
