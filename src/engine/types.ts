// Core types (SPEC §11.1). ISO dates only; the engine never sees a Date object.

export type ISODate = string; // 'YYYY-MM-DD'
export type LinkType = 'FS' | 'SS' | 'FF';
export interface Link {
  predId: number;
  type: LinkType;
  /** In the plan's unit (working days, or an hours plan's hours), or in working days when `unit` is 'd'. */
  lag: number;
  /** An hours plan's lag typed in days (`3FS+1d`, §5.14): kept as typed, one day being Hours per Day hours. */
  unit?: 'd';
}

export interface Task {
  id: number;
  name: string;
  assigned: string[];
  predecessorsText: string; // as typed; the single source of truth for links
  plannedStart?: ISODate;
  /** Starts in the afternoon of Planned Start (§5.1): 12:00 in the file, or a bar dragged there. */
  plannedStartPM?: boolean;
  plannedDuration?: number; // working days, in steps of 0.5
  plannedFinish?: ISODate;
  /** The stored Planned Finish is at midday (12:00 in the file); Track mode keeps it (§5.4). */
  plannedFinishMidday?: boolean;
  progress: number; // 0–100
  actualStart?: ISODate;
  actualFinish?: ISODate;
  remarks: string;
  isNewThisSession?: boolean;
  extra: Record<string, unknown>; // unknown Excel columns (opaque to the engine)
  /** Fields whose cell has text that couldn't be read, or a formula without a result (§4.7): Save keeps it until the user sets the field (§4.8). */
  unparsed?: readonly ('plannedStart' | 'plannedDuration' | 'level' | 'scope')[];
  /** The app made up the Planned Duration (the cell was blank or unreadable): W_NO_DURATION stays until the user sets one. */
  durationMadeUp?: boolean;
  /** Outline depth 1–8 (§5.12); undefined = blank (a file without the Level column: every row is Level 1). */
  level?: number;
  /** Against the agreed plan (§5.13): work added later, or planned work that won't be done; undefined = original plan. */
  scope?: Scope;
  /**
   * Hours plan (§5.14): the times of day of Planned Start / Finish and Actual Start / Finish, in minutes after midnight,
   * as the file or the app has them; undefined = the day's first hour (a start) or the end of its last (a finish).
   */
  plannedStartTime?: number;
  plannedFinishTime?: number;
  actualStartTime?: number;
  actualFinishTime?: number;
  /** The Excel row it was read from; opaque outside the Excel layer, whose writer keeps the row's formatting. */
  source?: unknown;
}

export interface Project {
  name: string;
  owner: string;
  projectStart: ISODate;
  statusDate: ISODate;
  mode: 'Plan' | 'Track';
  /** Working weekdays (§4.2), 0 = Sunday … 6 = Saturday, ascending; undefined = every day of the week. */
  workingDays?: number[];
  /** The Working Days cell's text as read: Save writes it back until the user sets the working days in the app (§4.8). */
  workingDaysText?: string;
  /** Duration Unit and working hours (§4.2, §5.14); undefined = a days plan. */
  time?: TimeSettings;
  /** Hours plan: the status date's time, minutes after midnight; undefined = the end of its working day (§5.14). */
  statusTime?: number;
  /** The hours fields' texts as read, written back until set in the app (§4.8); only fields the reader couldn't use. */
  timeText?: Partial<Record<'unit' | 'hoursPerDay' | 'workStart' | 'break', string>>;
}

/** A plan's unit and working hours (§4.2, §5.14). A days plan carries the defaults, unused. */
export interface TimeSettings {
  unit: 'Days' | 'Hours';
  /** Working hours a day (hours plan). */
  hoursPerDay: number;
  /** When the working day starts, in minutes after midnight. */
  workStart: number;
  /** A pause inside the working day, in minutes after midnight; it starts on one of the working hours. */
  breakStart?: number;
  breakEnd?: number;
}

export interface Resource {
  name: string;
  type?: 'Person' | 'Team' | 'Contractor';
  color?: string;
  /** The Resources row it was read from; opaque outside the Excel layer, whose writer keeps the resource in it (§4.8). */
  source?: unknown;
}

export interface Holiday {
  date: ISODate;
  description: string;
}

/** Everything a plan workbook holds (SPEC §4). */
export interface Plan {
  project: Project;
  tasks: Task[];
  resources: Resource[];
  /** The Resources sheet couldn't be read (§4.4): nobody knows whom it lists, `resources` is empty and Save adds no names. */
  resourcesUnread?: boolean;
  holidays: Holiday[];
}

export type Status = 'Not Started' | 'In Progress' | 'Late' | 'Completed' | 'Cancelled';

/** A task's Scope (§5.13). */
export type Scope = 'Cancelled' | 'Addition';

export interface TaskResult {
  id: number;
  plannedStart: ISODate;
  plannedDuration: number;
  plannedFinish: ISODate;
  /** Half days (§5.1): starts in the afternoon / finishes at midday; Save writes such a date with the time 12:00. */
  plannedStartPM?: boolean;
  plannedFinishMidday?: boolean;
  progress: number; // value to write back (rounded, clamped, 100 when Actual Finish is set)
  /** Normalized outline depth (§4.7, §5.12). */
  level: number;
  /** Set on a major task (§5.12): its leaf-task count and rolled-up Actual Finish; its other values are roll-ups too. */
  summary?: { tasks: number; actualFinish?: ISODate };
  actualStart?: ISODate; // value to write back (milestone: filled from Actual Finish); never a "for calculation" substitute
  actualDuration?: number;
  forecastStart: ISODate;
  forecastFinish: ISODate;
  forecastStartPM?: boolean;
  forecastFinishMidday?: boolean;
  /**
   * Hours plan (§5.14): the times of the planned and forecast start (when its first hour begins) and finish (when its
   * last hour ends; a start milestone: when it sits), minutes after midnight. Absent in a days plan.
   */
  plannedStartTime?: number;
  plannedFinishTime?: number;
  forecastStartTime?: number;
  forecastFinishTime?: number;
  /**
   * Hours plan: the times of the written Actual Start and Actual Finish as calculated — the typed time, else the
   * start or the end of the working day; a milestone's both are its moment (a start milestone's, the day's start).
   */
  actualStartTime?: number;
  actualFinishTime?: number;
  variance: number;
  status: Status;
  /** §5.13: the task's own; a major task's when every leaf task has it. */
  scope?: Scope;
  predecessorsText: string; // canonical notation, or the original text if any token has an issue
  links: Link[]; // links used for calculation (valid, not part of a cycle)
  successorsText: string;
  plannedPctAtSD: number;
  totalFloat?: number;
  critical?: boolean;
}

export type QuickFix =
  | { kind: 'setActualStart'; taskId: number; value: ISODate; time?: number }
  | { kind: 'setActualFinish'; taskId: number; value: ISODate; time?: number; actualStart?: ISODate; actualStartTime?: number } // actualStart: also fill a blank Actual Start
  | { kind: 'removeLink'; taskId: number; predId: number };

export type IssueCode =
  | 'E_DUP_ID'
  | 'E_CYCLE'
  | 'E_BAD_LINK'
  | 'E_UNSUPPORTED_LINK'
  | 'E_MISSING_PRED'
  | 'E_SELF_LINK'
  | 'W_DUP_LINK'
  | 'W_START_DRIVEN'
  | 'W_NONWORKDAY'
  | 'W_FINISH_RECALC'
  | 'W_NO_DURATION'
  | 'W_PROGRESS_NO_AS'
  | 'W_100_NO_AF'
  | 'W_MS_NO_AF'
  | 'W_AF_NO_AS'
  | 'W_AF_BEFORE_AS'
  | 'W_FUTURE_ACTUAL'
  | 'W_BAD_DATE'
  | 'W_BAD_NUMBER'
  | 'W_BAD_HOLIDAY'
  | 'W_MERGED_CELLS'
  | 'W_EXCEL_FILTER'
  | 'W_PRED_NOT_TEXT'
  | 'W_PROGRESS_CLAMPED'
  | 'W_FORMULA'
  | 'W_FORMULA_NO_RESULT'
  | 'W_UNTITLED'
  | 'W_NEW_RESOURCE'
  | 'W_NO_TASKS_SHEET'
  | 'E_NO_TASK_HEADER'
  | 'W_COLUMNS_NOT_FOUND'
  | 'W_TABLE_PARTED'
  | 'W_HOLIDAYS_NO_HEADER'
  | 'W_BAD_WORKING_DAYS'
  | 'W_BAD_SCOPE'
  | 'W_BAD_HOURS'
  | 'W_RESOURCES_NO_HEADER'
  | 'E_SUMMARY_LINK'
  | 'W_SUMMARY_PREDS';

export interface Issue {
  code: IssueCode;
  severity: 'error' | 'warning' | 'info';
  taskId?: number;
  message: string;
  fix?: QuickFix;
  /** The field the reader couldn't parse: of Tasks as the Excel layer names it, of the hours as `Project.timeText` does. */
  field?: string;
}

export interface Change {
  taskId?: number;
  field: string;
  from: unknown;
  to: unknown;
  kind: 'filled' | 'corrected';
  reason: string;
}

export type ScheduleState = 'Ahead' | 'On track' | 'Slightly behind' | 'Behind';

export interface ProjectSummary {
  // §5.8
  plannedStart: ISODate;
  plannedFinish: ISODate;
  forecastFinish: ISODate;
  /** An hours plan's times of the three dates above (§5.14). */
  plannedStartTime?: number;
  plannedFinishTime?: number;
  forecastFinishTime?: number;
  finishVariance: number; // working days (an hours plan: hours), + = late
  durationDays: number; // working days (an hours plan: hours), as elapsedDays
  elapsedDays: number; // working days
  actualPct: number;
  plannedPct: number;
  variancePts: number;
  spi: number | null;
  state: ScheduleState;
  weekActualDelta: number;
  weekPlannedDelta: number;
  counts: { completed: number; inProgress: number; notStarted: number; late: number; total: number }; // milestones excluded
  milestones: { done: number; total: number };
  /** §5.13: non-milestone tasks that are cancelled (left out of everything above) and that are additions. */
  scope: { cancelled: number; added: number };
}

export interface AssigneeSummary {
  name: string;
  type?: Resource['type'];
  tasks: number;
  completed: number;
  inProgress: number;
  late: number;
  plannedPct: number;
  actualPct: number;
  variancePts: number;
}

export interface SCurvePoint {
  date: ISODate;
  planned: number;
  actual: number | null;
  forecast: number | null;
}

export interface ComputeResult {
  tasks: TaskResult[];
  summary: ProjectSummary;
  byAssignee: AssigneeSummary[];
  sCurve: SCurvePoint[];
  issues: Issue[];
  changes: Change[];
}

/** Per-task values shared by the metric modules (internal to the engine). */
export interface TaskCalc {
  id: number;
  assigned: string[];
  isMilestone: boolean;
  plannedStart: ISODate;
  plannedDuration: number;
  plannedFinish: ISODate;
  progress: number;
  calcStart?: ISODate; // actual start used for calculation
  calcFinish?: ISODate; // actual finish used for calculation (set ⇔ completed)
  forecastStart: ISODate;
  forecastFinish: ISODate;
  status: Status;
  /** Hours plan (§5.14): the times shown with the four dates above, for the first start and the last finish of several rows. */
  plannedStartTime?: number;
  plannedFinishTime?: number;
  forecastStartTime?: number;
  forecastFinishTime?: number;
  /**
   * Slots (§5.1, §5.14): planned and forecast start, and finish as the slot it ends in (a start milestone: its day's end).
   * An hours plan's milestone is a moment: it ends with the hour before it and starts with the hour after it.
   */
  ps: number;
  pf: number;
  fs: number;
  ff: number;
  /** The actual start and finish used for calculation, as slots (§5.5): set with calcStart / calcFinish. */
  as?: number;
  af?: number;
}
