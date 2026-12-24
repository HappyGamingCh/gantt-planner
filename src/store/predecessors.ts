// Edits of predecessor text (SPEC §5.2, §8). The text stays the single source of links: valid links are
// rewritten in canonical form, tokens the app can't read are kept as typed. `hoursPerDay`: an hours plan's (§5.14),
// whose lags are hours or days with a `d`; read as a days plan, `+2d` would be written back as 2 hours.
import { formatLink, parsePredecessors, type ParsedToken } from '../engine/links';
import type { Link, Task, TaskResult } from '../engine/types';
import { isSummaryAt, levelsOf } from './outlineOps';

/** Predecessor text from tokens: valid links in canonical form, the rest as typed. */
export const textOf = (tokens: readonly ParsedToken[]) => tokens.map((t) => (t.link ? formatLink(t.link) : t.raw)).join(', ');

/** Adds `link`, replacing a link to the same predecessor. */
export function withLink(text: string, link: Link, hoursPerDay?: number): string {
  return textOf([...parsePredecessors(text, hoursPerDay).filter((t) => t.link?.predId !== link.predId), { raw: '', link }]);
}

/** Drops every link to the given predecessors; returns `text` unchanged when it has none. */
export function withoutLinks(text: string, predIds: ReadonlySet<number>, hoursPerDay?: number): string {
  const tokens = parsePredecessors(text, hoursPerDay);
  const kept = tokens.filter((t) => !(t.link && predIds.has(t.link.predId)));
  return kept.length === tokens.length ? text : textOf(kept);
}

/** The ID a token starts with (`20SF` → 20), if it starts with digits. */
function leadingId(raw: string): number | undefined {
  const digits = /^\d+/.exec(raw)?.[0];
  return digits === undefined ? undefined : Number(digits);
}

/**
 * Rewrites predecessor IDs (Renumber); returns `text` unchanged when nothing maps. SF links can't be read but
 * name a task: their ID is rewritten too, the rest stays as typed.
 */
export function renumberLinks(text: string, ids: ReadonlyMap<number, number>, hoursPerDay?: number): string {
  const tokens = parsePredecessors(text, hoursPerDay);
  const mapped = tokens.map((t) => {
    if (t.link) return ids.has(t.link.predId) ? { ...t, link: { ...t.link, predId: ids.get(t.link.predId)! } } : t;
    const id = t.error === 'unsupported' ? leadingId(t.raw) : undefined;
    return id !== undefined && ids.has(id) ? { ...t, raw: t.raw.replace(/^\d+/, String(ids.get(id))) } : t;
  });
  return mapped.some((t, i) => t !== tokens[i]) ? textOf(mapped) : text;
}

/**
 * Tasks whose predecessors Renumber would give another meaning: a reference to an ID no task has (it could become
 * another task's number), or unreadable text with a number in it.
 */
export function renumberBlockers(tasks: readonly Task[], hoursPerDay?: number): number[] {
  const known = new Set(tasks.map((t) => t.id));
  const blocks = (t: ParsedToken) => {
    if (t.error === 'bad') return /\d/.test(t.raw);
    const id = t.link?.predId ?? leadingId(t.raw);
    return id !== undefined && !known.has(id);
  };
  return tasks.filter((task) => parsePredecessors(task.predecessorsText, hoursPerDay).some(blocks)).map((task) => task.id);
}

/** Valid links of a task, in the user's order. */
export function linksOf(task: Task, hoursPerDay?: number): Link[] {
  return parsePredecessors(task.predecessorsText, hoursPerDay).flatMap((t) => (t.link ? [t.link] : []));
}

/**
 * The tasks that depend on this one, as its Successors cell lists them: each with its link, `predId` being the
 * successor's ID. Links the plan doesn't use (of a major task, a second one to the same task) aren't among them.
 */
export function successorsOf(r: Pick<TaskResult, 'successorsText'>, hoursPerDay?: number): Link[] {
  return parsePredecessors(r.successorsText, hoursPerDay).flatMap((t) => (t.link ? [t.link] : []));
}

/**
 * Tasks that depend on `id`, directly or through others. Linking `id` after one of them would close a cycle. Links of
 * and to major tasks aren't used (§5.12), so they close none.
 */
export function dependents(tasks: readonly Task[], id: number, hoursPerDay?: number): Set<number> {
  const levels = levelsOf(tasks);
  const majors = new Set(tasks.flatMap((t, i) => (isSummaryAt(levels, i) ? [t.id] : [])));
  const successors = new Map<number, number[]>();
  for (const task of tasks) {
    if (majors.has(task.id)) continue;
    for (const link of linksOf(task, hoursPerDay)) if (!majors.has(link.predId)) successors.set(link.predId, [...(successors.get(link.predId) ?? []), task.id]);
  }
  const found = new Set<number>();
  const stack = [id];
  while (stack.length > 0) {
    for (const s of successors.get(stack.pop()!) ?? []) {
      if (!found.has(s)) {
        found.add(s);
        stack.push(s);
      }
    }
  }
  return found;
}

/** Would "`succ` depends on `pred`" create a circular dependency? */
export function wouldCycle(tasks: readonly Task[], pred: number, succ: number, hoursPerDay?: number): boolean {
  return pred === succ || dependents(tasks, succ, hoursPerDay).has(pred);
}

/** The first problem in predecessor text for a task, or null: shown while typing (§7.7); a paste skips such a value (§7.15). */
export function predecessorProblem(text: string, task: Task, tasks: readonly Task[], summaries: readonly number[], hoursPerDay?: number): string | null {
  const ids = new Set(tasks.map((t) => t.id));
  for (const token of parsePredecessors(text, hoursPerDay)) {
    if (token.error === 'unsupported') return `“${token.raw}”: SF links are not supported yet`;
    if (!token.link) return `“${token.raw}” is not valid notation — e.g. 3, 3SS, 3FF, 3+2`;
    if (token.link.predId === task.id) return 'A task cannot depend on itself';
    if (!ids.has(token.link.predId)) return `Task ${token.link.predId} does not exist`;
    if (summaries.includes(token.link.predId)) return `${token.link.predId} is a major task — link a task inside it`;
    if (wouldCycle(tasks, token.link.predId, task.id, hoursPerDay)) return `Task ${token.link.predId} already depends on this task`;
  }
  return null;
}
