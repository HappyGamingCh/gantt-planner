// Rules of the Issues panel (SPEC §7.11, §10), kept apart from the components so they can be tested.
import type { KeyboardEvent } from 'react';
import { isISODate } from '../../engine/dates';
import type { Change, Issue, QuickFix } from '../../engine/types';
import { applyFix } from '../../store/edit';
import { setIssuesTab, showToast, useStore, type State } from '../../store/store';
import { undo } from '../../store/undo';
import { formatDateLong, formatDayMonth, withClock } from '../common/format';

/** Quick fix buttons (§5.11). */
export function fixLabel(fix: QuickFix): string {
  if (fix.kind === 'removeLink') return 'Remove link';
  if (fix.kind === 'setActualFinish' && fix.actualStart !== undefined) {
    return `Set Actual Start = ${withClock(formatDayMonth(fix.actualStart), fix.actualStartTime)}, Finish = ${withClock(formatDayMonth(fix.value), fix.time)}`;
  }
  return `Set Actual ${fix.kind === 'setActualStart' ? 'Start' : 'Finish'} = ${withClock(formatDayMonth(fix.value), fix.time)}`;
}

/** What a quick fix did, for its toast (with Undo). */
export function fixDone(fix: QuickFix): string {
  if (fix.kind === 'removeLink') return `Task ${fix.taskId}: predecessor ${fix.predId} removed`;
  return `Task ${fix.taskId}: ${fixLabel(fix).replace(/^Set /, '')}`;
}

/** Applies a quick fix as one undo step and says so in a toast with Undo; false when it changed nothing. */
export function applyQuickFix(fix: QuickFix): boolean {
  const before = useStore.getState().plan;
  applyFix(fix);
  if (useStore.getState().plan === before) return false;
  showToast(fixDone(fix), { label: 'Undo', run: undo });
  return true;
}

/** The date a change's value is, alone or with its half day or time after it: "2026-11-02 afternoon", "2026-11-02 09:00". */
const dateIn = (value: unknown): string | undefined =>
  typeof value === 'string' && /^.{10}( afternoon| midday| \d\d:\d\d)?$/.test(value) && isISODate(value.slice(0, 10)) ? value.slice(0, 10) : undefined;

/**
 * The two values of a change row (§7.11): dates as "3 Nov" ("3 Nov afternoon", an hours plan's "3 Nov 09:00"), with
 * their years when those differ, as after a Buddhist-era year; blanks as "blank".
 */
export function shownChange({ from, to }: Pick<Change, 'from' | 'to'>): [from: string, to: string] {
  const [a, b] = [dateIn(from), dateIn(to)];
  const years = a !== undefined && b !== undefined && a.slice(0, 4) !== b.slice(0, 4);
  const shown = (value: unknown, date: string | undefined) => {
    if (value === undefined || value === null || value === '') return 'blank';
    return date === undefined ? String(value) : (years ? formatDateLong(date) : formatDayMonth(date)) + String(value).slice(10);
  };
  return [shown(from, a), shown(to, b)];
}

/** React keys that stay with their issue when the ones before it go (a quick fix must not hand its focus on). */
export function keysOf(list: readonly Issue[]): string[] {
  const seen = new Map<string, number>();
  return list.map((issue) => {
    const key = `${issue.code}|${issue.taskId ?? ''}|${issue.message}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return n === 1 ? key : `${key}#${n}`;
  });
}

/** Where the focus goes once the problem at index `i` is fixed: the one now in its place, else the last, else the
 * empty message. */
export function afterFixTarget(root: ParentNode, i: number): HTMLElement | null {
  const rows = root.querySelectorAll<HTMLElement>('.problem');
  const row = rows[Math.min(i, rows.length - 1)];
  return row?.querySelector<HTMLElement>('button.problem-text') ?? row ?? root.querySelector<HTMLElement>('.sheet-empty');
}

export const TABS: { tab: State['issuesTab']; label: string }[] = [
  { tab: 'problems', label: 'Problems' },
  { tab: 'changes', label: 'Changes' },
];

export const tabId = (tab: State['issuesTab']) => `issues-tab-${tab}`;

/** Tablist keys: ←/→ move to the other tab (and show it), Home/End to the first/last. With Alt or Ctrl they are shortcuts (§7.12). */
export function onTabKey(e: Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'preventDefault'>, tab: State['issuesTab']): void {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const i = TABS.findIndex((t) => t.tab === tab);
  const moves: Record<string, number> = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: TABS.length - 1 };
  const to = moves[e.key];
  if (to === undefined) return;
  e.preventDefault();
  const next = TABS[(to + TABS.length) % TABS.length]!.tab;
  setIssuesTab(next);
  document.getElementById(tabId(next))?.focus();
}
