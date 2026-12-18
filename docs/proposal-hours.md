# Proposal: durations in hours

Status: **draft for the owner to read — nothing here is built yet.** Once agreed, it moves into SPEC.md (§2, §4, §5, §7, §8, §9) and §17.

## What was asked (2026-12-18)
In Settings, choose whether durations are in days or in hours, because some projects need planning down to the hour; with hours, say how many hours a working day has.

## In short
- A plan is a **days plan** (as today, half days included) or an **hours plan**. Settings › General gets *Duration unit: Days / Hours*; with Hours also *Hours per day*, *Work starts at* and an optional *Break*.
- In an hours plan Planned Duration and lags are whole hours, and every task starts and finishes at a clock time.
- The engine already counts a day in two halves; an hours plan counts it in N hours instead, with the same rules (FS goes on in the next hour, SS, FF, milestones, forecast, critical path, S-curve).
- A days plan, and every file there is today, calculates and saves exactly as now. As for half days, a differential test against today's engine proves it before anything ships.

## Settings and the Project sheet
New optional fields in the `Project` sheet, set in Settings › General:

| Field | Values | If blank |
|---|---|---|
| Duration Unit | `Days` / `Hours` | Days (every existing file opens unchanged) |
| Hours per Day | 1–24 (24 = round the clock) | 8 |
| Work Starts | a time, e.g. `08:00` | 08:00 (00:00 with 24 hours) |
| Break | e.g. `12:00-13:00` | no break |

Example: 8 hours from 08:00 with a 12:00–13:00 break gives the working hours 08, 09, 10, 11, 13, 14, 15, 16. A 3-hour task that starts at 11:00 runs 11:00–12:00 and 13:00–15:00.

- Working days of the week and holidays stay whole days, as today.
- Every working day has the same hours. A working day lies inside one calendar day: work round the clock is 24 hours from 00:00; a night shift alone (20:00–08:00) can't be one working day.

## Durations, lags and dates in an hours plan
- **Planned Duration**: whole hours; 0 = milestone. The grid shows `4h`, `16h`; the Duration KPI `32h · 4 days`.
- **Lags**: in hours: `3FS+2` = 2 hours; a `d` after the number means days (`3FS+1d` = Hours per Day hours) and is written back in hours.
- **Dates carry a time.** Planned, Forecast and Actual Start = when the first hour begins; Finish = when the last hour ends (`02-Nov-26 15:00`). In Excel the cell holds the date and the time; Save shows the time by giving cells that have the template's date format `dd-mmm-yy hh:mm`. A format the user chose is kept.
- **Reading times**: a time inside an hour counts as that hour (10:30 → the 10:00 hour); a time outside the working hours moves to the next working hour (listed in Changes). A date typed without a time is the day's first hour for a start and its last hour for a finish, so plain dates still work.
- **Actual Start / Actual Finish** take a time too; Actual Duration counts hours.
- **Status date** gets a time ("as of 14:00", e.g. at a shift change); the default is the end of the working day. Remaining work starts in the first working hour after it.
- **Variance** in hours (`+3h`); the Variance column holds hours.
- Every task still counts equally in the percentages (by number of tasks, not by hours).

## Gantt
- A new zoom, **Hour**: one column per working hour (about 24 px), a line between days, the date above the hours (`08 09 10 11 13 …`). Hours outside the working time aren't drawn, so an 8-hour day takes 8 columns, not 24.
- Day, Week, Month and Fit work as now; a bar starts and ends at its hour's place inside the day column.
- Dragging snaps to hours at the Hour zoom, to whole days at the others (as half days snap only at Day zoom today).

## Switching an existing plan
- **Days → Hours** (Plan mode only, after a confirmation that says what changes): every duration and lag × Hours per Day. Half a day is half the hours, rounded up to a whole hour when Hours per Day is odd (listed in Changes). An afternoon start becomes the first hour after the middle of the day.
- **Hours → Days**: ÷ Hours per Day, rounded up to half days (listed in Changes).
- In Track mode the unit can't be changed: the baseline would move.

## Size of the work
About the size of the half-day change: the engine in hours instead of halves (with the differential test again), reading and writing times, the Hour zoom and dragging by the hour, date-and-time fields in the grid and the drawer, the status time, and hours in the KPIs, the report and Print Gantt.

## For the owner to decide
1. Settings: Duration unit, Hours per day, Work starts at, and one optional break — OK? (The smaller choice: Hours per day only, every day counted from 08:00 with no break.)
2. Whole hours only (no 0.5 h) — OK?
3. In an hours plan, Actual Start/Finish and the status date take a time too — OK?
4. Save shows the time in an hours plan's date columns (`dd-mmm-yy hh:mm`) where they have the template's date format — OK?
5. The unit is changed only in Plan mode, converting durations and lags — OK?
