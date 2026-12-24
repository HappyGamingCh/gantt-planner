// Outline numbers in a table copied from Excel (SPEC §7.15): the Level each is at, and whether a column holds them. Pure.

/** Outline numbers: 1, 1.1, 1.1.2, 2.0, and one put in later: 1.2a. */
export const OUTLINE = /^\d+(\.\d+)*\.?$|^\d+(\.\d+)+[a-z]$/i;
/** The letter or Roman number of a section over numbered rows: A, B., ก., II. */
export const SECTION = /^([a-z\u0e01-\u0e2e]|[ivx]+)\.?$/i;

/** Its parts without closing zeros: 1.1.2 = 1, 1, 2; 1.0 = 1; 1.2a, put in later, stands between 1.2 and 1.3. */
const parts = (text: string) => text.trim().replace(/\.$/, '').replace(/(\.0+)+$/, '').split('.').map((part) => parseInt(part, 10) + (/[a-z]$/i.test(part) ? 0.5 : 0));
/** The Level an outline number is at: 1.1.2 = 3, 1.0 = 1. */
export const outlineLevel = (text: string) => parts(text).length;

/**
 * Whether numbers run on like an outline's, or are the sizes, weights, man-days or times of the rows (6, 2.5, 0.75; 08.00,
 * 9.30): at least three quarters are higher than the one above, or the first one again, and some number with a point is
 * the very next one (1.1 after 1, 1.2 after 1.1).
 */
function runsOn(numbers: readonly string[]): boolean {
  const all = numbers.map(parts);
  const steps = all.slice(1).map((b, i) => {
    const a = all[i]!;
    const at = b.findIndex((n, k) => n !== a[k]); // the first part that is another one
    const up = at < 0 ? 0 : b[at]! - (a[at] ?? 0);
    return { on: up > 0 || b.join() === all[0]!.join(), next: b.length > 1 && up > 0 && up <= 1 && b.slice(at + 1).every((n) => n <= 1) };
  });
  return steps.filter((s) => s.on).length >= steps.length * 0.75 && steps.some((s) => s.next);
}

/**
 * Whether a column's values are outline numbers, some of them the letters of sections. `named`: its heading says that they
 * number the rows. Such numbers, and those under letters, count with the gaps a filter leaves; any others have to run on.
 */
export function areOutline(values: readonly string[], named: boolean): boolean {
  const numbers = values.map((v) => v.trim()).filter((v) => OUTLINE.test(v));
  const sections = values.filter((v) => SECTION.test(v.trim())).length;
  return numbers.length + sections >= values.length * 0.75 && numbers.some((v) => /^\d+\.\d/.test(v)) && (named || sections > 0 || runsOn(numbers));
}
