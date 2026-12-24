// Plan ↔ Track (SPEC §6): one undo step, saved to Project › Mode. Track freezes the baseline; dates that move when
// the plan is recalculated are listed in Changes (§7.11).
import { plannedText } from './places';
import type { Change, Project, TaskResult } from '../engine/types';
import { openIssues, showToast, useStore } from './store';
import { commit } from './undo';

const { getState: get, setState: set } = useStore;

/** Plan ↔ Track (§6). Track → Plan asks once per opened plan when tasks have actuals. Saved to Project › Mode. */
export function setMode(mode: Project['mode']): void {
  const { plan, planModeConfirmed } = get();
  if (!plan || plan.project.mode === mode) return;
  if (mode === 'Plan' && !planModeConfirmed && plan.tasks.some((t) => t.actualStart || t.actualFinish)) {
    set({ dialog: { kind: 'planMode' } });
    return;
  }
  applyMode(mode);
}

export function confirmPlanMode(): void {
  set({ dialog: null, planModeConfirmed: true });
  applyMode('Plan');
}

function applyMode(mode: Project['mode']) {
  const { plan, result } = get();
  if (!plan || !result) return;
  const before = new Map(result.tasks.map((r) => [r.id, r]));
  // Track freezes the baseline: every edit starts from the planned values shown, which are what Save writes (§5.4).
  commit((p) => ({ ...p, project: { ...p.project, mode } }));
  reportMoved(before);
}

/**
 * After a recalculation (a switch to Plan mode, a calendar change): planned dates that moved from `before` go to the
 * Changes list, and a toast says how many tasks moved, with Review (§6, §7.11, §7.14). `converted`: to another unit,
 * which has its own Changes, so a date on the same day hasn't moved. Major tasks move with their tasks.
 */
export function reportMoved(before: ReadonlyMap<number, TaskResult>, converted = false): void {
  const moved: Change[] = [];
  for (const r of get().result?.tasks ?? []) {
    const b = before.get(r.id);
    if (!b || r.summary) continue;
    const change = (field: string, from: string, to: string, sameDay: boolean) =>
      from !== to && !(converted && sameDay) && moved.push({ taskId: r.id, field, from, to, kind: 'corrected', reason: 'Plan recalculated' });
    // A move by half a day or an hour counts too (§5.1, §5.14): "3 Nov → 3 Nov afternoon".
    change('Planned Start', plannedText(b, 'start'), plannedText(r, 'start'), b.plannedStart === r.plannedStart);
    change('Planned Finish', plannedText(b, 'finish'), plannedText(r, 'finish'), b.plannedFinish === r.plannedFinish);
  }
  if (moved.length === 0) return;
  // A date recalculated again keeps one entry, from its value before the first recalculation (§7.11).
  const key = (c: Change) => `${c.taskId}|${c.field}`;
  const earlier = new Map(get().changes.filter((c) => c.reason === 'Plan recalculated').map((c) => [key(c), c.from]));
  const latest = moved.map((c) => ({ ...c, from: earlier.has(key(c)) ? earlier.get(key(c)) : c.from })).filter((c) => c.from !== c.to);
  const replaced = new Set(moved.map(key));
  set({ changes: [...get().changes.filter((c) => c.reason !== 'Plan recalculated' || !replaced.has(key(c))), ...latest] });
  const count = new Set(moved.map((c) => c.taskId)).size;
  showToast(`Plan recalculated — ${count} task${count === 1 ? '' : 's'} moved`, { label: 'Review', run: () => openIssues('changes') });
}
