// Text of the template's "Read Me" sheet (SPEC §4.6).
export const README_TITLE = 'Gantt Planner — read me';

export const README_LINES = [
  '1. This file is the data for Gantt Planner. Open gantt-planner.html and click Open to use it.',
  '2. You may edit dark-header columns in Excel. Grey-header columns are calculated and will be overwritten.',
  '3. Predecessors notation: 3 (finish-to-start), 3SS (start-to-start), 3FF (finish-to-finish), 3+2 or 3FS+2 (2-day lag), 3SS-1 (1-day lead), 3+0.5 (half a day). Separate with a comma and a space (3, 120).',
  '4. Tasks with predecessors get their Planned Start calculated. To delay a task, add lag (e.g. 3+5).',
  '5. Planned Duration wins over Planned Finish when they disagree. Durations and lags may be half days (0.5, 1.5). A start in the afternoon or a finish at midday is stored as the time 12:00 in the date (Excel shows only the date).',
  "6. Charts, pivot tables, pictures, Excel tables and other sheets in this file stay when Gantt Planner saves it. In the Tasks sheet please don't merge cells (saving splits them) or add formulas (they are saved as values), and keep totals and remarks of your own on another sheet.",
  '7. Close this file in Excel before saving from Gantt Planner. Use OneDrive version history to restore older versions.',
  '8. Assigned: separate several names with commas. Working days: the days in Working Days in the Project sheet (e.g. Mon-Sat; blank = every day), except the dates in the Holidays sheet.',
  '9. A formula, chart or drop-down list that reads all the task rows, such as Tasks!$N$2:$N$26, still reads all of them after tasks are added or deleted. A formula about one task should find it by its ID (VLOOKUP or XLOOKUP): a reference to one cell stays on that cell when tasks move.',
  "10. Major tasks: Level sets a row's place in the outline (1 = top). The rows under a row with a deeper Level are its tasks, as indenting in MS Project. A major task's dates, duration and progress are calculated: only its Task, Level and Remarks are yours to edit.",
  "11. Scope: Cancelled = planned work that won't be done (it stays in the plan and the tasks after it still follow it, but it isn't counted in progress); Addition = work added after the plan was agreed. Leave it blank for work in the original plan.",
  '12. Hours plans: when Duration Unit in the Project sheet is Hours, Planned Duration and lags are whole hours and every date carries a time: Hours per Day working hours from Work Starts, skipping the Break.',
];

export const HOLIDAYS_NOTE = 'Add non-working days here (e.g. public holidays). The working days of the week are set in the Project sheet (Working Days).';
