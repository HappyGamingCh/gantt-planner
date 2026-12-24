// Engine entry point: full recompute from inputs (SPEC §3.3, §5.3).
import { actualTimes, applyActualRules, statusSlotOf } from './actuals';
import { createCalendar, DAYS_PLAN, type Calendar } from './calendar';
import { computeTotalFloat } from './critical';
import { computeForecast } from './forecast';
import { statusMoment } from './hours';
import { makeIssue } from './issues';
import { buildGraph } from './links';
import { normalizeLevels, outlineOf, rollUp } from './outline';
import { isAssignee, summarizeByAssignee, summarizeProject } from './progress';
import { placeFields, schedulePlanned } from './schedule';
import { buildSCurve, plannedPct } from './scurve';
import { taskStatus, taskVariance } from './status';
import type { Change, ComputeResult, Issue, Plan, Project, Resource, Task, TaskCalc, TaskResult } from './types';

/** The plan's calendar (§5.1, §5.14): its working days of the week, less its holidays, and its unit and working hours. */
export function planCalendar(plan: Pick<Plan, 'project' | 'holidays'>): Calendar {
  return createCalendar(plan.holidays.map((h) => h.date), plan.project.workingDays, plan.project.time ?? DAYS_PLAN);
}

/** compute() for a whole plan, with its calendar (planCalendar). */
export function computePlan(plan: Plan): ComputeResult {
  return compute(plan.project, plan.tasks, planCalendar(plan), plan.resourcesUnread ? undefined : plan.resources);
}

/** `resources`: undefined when the list isn't known; then no name is reported as new. */
export function compute(
  project: Project,
  tasks: readonly Task[],
  calendar: Calendar,
  resources?: readonly Resource[],
): ComputeResult {
  const issues: Issue[] = [];
  const changes: Change[] = [];
  const { date: sd, time: statusTime } = statusMoment(project);
  // The last slot done as of the status date: its end of day, or an hours plan's status time (§5.14).
  const statusSlot = statusSlotOf(sd, statusTime, calendar);
  const hours = calendar.time.unit === 'Hours';

  // §5.12: major tasks have no links or values of their own; the schedule is the leaf tasks', then rolled up.
  const levels = normalizeLevels(tasks, changes);
  const outline = outlineOf(tasks, levels);
  const leaves = outline.summaries.size === 0 ? tasks : tasks.filter((t) => !outline.summaries.has(t.id));
  for (const task of tasks) {
    if (outline.summaries.has(task.id) && task.predecessorsText.trim() !== '') issues.push(makeIssue('W_SUMMARY_PREDS', { id: task.id }));
  }

  const graph = buildGraph(leaves, issues, changes, outline.summaries, hours ? calendar.perDay : undefined);
  // §5.13: a cancelled task keeps its place among the links but counts nowhere.
  const cancelled = new Set(leaves.filter((t) => t.scope === 'Cancelled').map((t) => t.id));
  const planned = schedulePlanned(graph.order, graph.calcLinks, project, calendar, issues, changes);
  const actualIssues: Issue[] = []; // no warnings about a cancelled task's progress or actual dates
  const actuals = applyActualRules(leaves, planned, sd, calendar, actualIssues, changes, statusTime, cancelled);
  issues.push(...actualIssues.filter((i) => i.taskId === undefined || !cancelled.has(i.taskId)));
  const forecast = computeForecast(graph.order, graph.calcLinks, planned, actuals, sd, calendar, cancelled, statusSlot);
  const floats = computeTotalFloat(graph.order, graph.calcLinks, planned, actuals, forecast, calendar, cancelled);

  const calcs: TaskCalc[] = [];
  const levelOf = new Map(tasks.map((t, i) => [t.id, levels[i]!]));
  const leafResults = leaves.map((task): TaskResult => {
    const plan = planned.get(task.id)!;
    const act = actuals.get(task.id)!;
    const fc = forecast.get(task.id)!;
    const totalFloat = floats.get(task.id);
    const cancel = cancelled.has(task.id);
    // A start milestone's finish is the start of its slot: as an end, its day's (§5.4), or an hours plan's hour before it,
    // since it is a moment there (§5.14).
    const endAt = (f: number) => (hours ? calendar.backSlot(plan.startMs ? f - 1 : f) : plan.startMs ? calendar.endOfDay(f) : f);
    const [pf, ff] = [endAt(plan.f), endAt(fc.f)];
    const variance = cancel ? 0 : taskVariance(hours ? pf : plan.f, hours ? ff : fc.f, act.calcFinish !== undefined, calendar);
    const status = cancel ? 'Cancelled' : taskStatus(act.calcFinish !== undefined, variance, act.calcStart !== undefined || act.progress > 0);
    const milestone = plan.duration === 0;
    const plannedPlace = placeFields(calendar, plan.s, plan.f, plan.startMs, 'planned', milestone);
    const forecastPlace = placeFields(calendar, fc.s, fc.f, plan.startMs, 'forecast', milestone);
    // An hours plan's milestone, and work outside its working hours, is shown when it was (§5.14); the slots are for its
    // variance and its links.
    if (act.shownStart && !cancel) {
      fc.start = act.shownStart.date;
      forecastPlace.forecastStartTime = act.shownStart.time;
    }
    if (act.shownFinish && !cancel) {
      fc.finish = act.shownFinish.date;
      forecastPlace.forecastFinishTime = act.shownFinish.time;
    }
    const row: TaskCalc = {
      id: task.id,
      assigned: task.assigned,
      isMilestone: plan.duration === 0,
      plannedStart: plan.start,
      plannedDuration: plan.duration,
      plannedFinish: plan.finish,
      progress: act.progress,
      calcStart: act.calcStart,
      calcFinish: act.calcFinish,
      forecastStart: fc.start,
      forecastFinish: fc.finish,
      status,
      ...(hours ? { ...plannedPlace, ...forecastPlace } : {}),
      ps: plan.s,
      pf,
      fs: fc.s,
      ff,
      as: hours && milestone && act.finishSlot !== undefined ? act.finishSlot + 1 : act.startSlot,
      af: act.finishSlot,
    };
    calcs.push(row);
    return {
      id: task.id,
      level: levelOf.get(task.id)!,
      plannedStart: plan.start,
      plannedDuration: plan.duration,
      plannedFinish: plan.finish,
      ...plannedPlace,
      progress: act.progress,
      actualStart: act.actualStart,
      ...(hours ? actualTimes(task, act.actualStart, plan.duration === 0, plan.startMs, calendar.time) : {}),
      actualDuration: act.actualDuration,
      forecastStart: fc.start,
      forecastFinish: fc.finish,
      ...forecastPlace,
      variance,
      status,
      ...(task.scope ? { scope: task.scope } : {}),
      predecessorsText: graph.predecessorsText.get(task.id)!,
      links: graph.calcLinks.get(task.id)!,
      successorsText: graph.successorsText.get(task.id)!,
      plannedPctAtSD: plannedPct(row, sd, calendar, hours ? statusSlot : undefined),
      totalFloat,
      critical: totalFloat !== undefined && totalFloat <= 0,
    };
  });

  const resultOf = new Map(leafResults.map((r) => [r.id, r]));
  const calcOf = new Map(calcs.map((row) => [row.id, row]));
  const rows = calcs.filter((row) => !cancelled.has(row.id)); // the metrics leave cancelled tasks out (§5.8)
  const work = calcs.filter((row) => !row.isMilestone);
  const scope = { cancelled: work.filter((row) => cancelled.has(row.id)).length, added: work.filter((row) => resultOf.get(row.id)!.scope === 'Addition').length };
  const results = tasks.map((task) => {
    const leafIds = outline.leavesOf.get(task.id);
    if (!leafIds) return resultOf.get(task.id)!;
    const leafRows = leafIds.map((id) => ({ r: resultOf.get(id)!, calc: calcOf.get(id)! }));
    return rollUp(task, levelOf.get(task.id)!, leafRows, sd, calendar, statusSlot);
  });

  if (resources) reportNewResources(leaves, resources, issues, changes);

  return {
    tasks: results,
    summary: summarizeProject(rows, { ...project, statusDate: sd, statusTime }, calendar, scope, statusSlot),
    byAssignee: summarizeByAssignee(rows, resources ?? [], sd, calendar, statusSlot),
    sCurve: buildSCurve(rows, sd, calendar, statusSlot),
    issues,
    changes,
  };
}

/** §5.3 step 9: the tasks' assignees missing from Resources are reported, as Save appends them (§4.4). */
function reportNewResources(tasks: readonly Task[], resources: readonly Resource[], issues: Issue[], changes: Change[]) {
  const known = new Set(resources.map((r) => r.name.trim().toLowerCase()));
  for (const task of tasks) {
    for (const raw of task.assigned) {
      const name = raw.trim();
      const key = name.toLowerCase();
      if (!isAssignee(key) || known.has(key)) continue;
      known.add(key);
      issues.push(makeIssue('W_NEW_RESOURCE', { name }));
      changes.push({ taskId: task.id, field: 'Resources', from: undefined, to: name, kind: 'filled', reason: 'New assignee' });
    }
  }
}
