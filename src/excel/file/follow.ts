// What points at the rows of a plan sheet follows them on Save (SPEC §4.8), as Excel does when rows are inserted, deleted
// or moved: ranges over all the rows, links, tables and names.
import { DURATION_ERRORS } from '../schema';
import { areaOf, areaText, isInWay, type Area } from './sheet';
import { attributes, closed, elements, escapeXml, linkId, startTag, unescapeXml, withAttributes, XmlPart, type XmlElement } from './xml';

/** The row a row of the opened sheet has now; undefined when it is gone. */
export type RowTo = (row: number) => number | undefined;

export interface Moves {
  to: RowTo;
  /** The last row with data, the last column with a heading and the last one with anything (`used`), before and now. */
  was: { row: number; column: number; used: number };
  now: { row: number; column: number; used: number };
  /** The sheet is Tasks, whose rows move and go: a range that ended with the last task still does when there are fewer. */
  tasks: boolean;
  /** The totals row of an Excel table over the tasks, before and now. */
  totals?: { from: number; to: number };
  /** Whether the task in a row is one the file didn't have. */
  isNew: (row: number) => boolean;
  list: PlanList;
}

/** The columns of a sheet's list that the app knows. */
export interface PlanList {
  /** The one with the names: Task, Name, Date, or the fields of Project. */
  names: number;
  /** The last column a table or a filter there has to reach (reachOf, tables.ts); one that isn't over the list stays as wide as it is. */
  reach: (area: Area) => number;
}

/** A range over all rows with data still covers all of them; any other stays as it is. Without data the row ready for it, row 2, counts. */
export function follow(ref: string, { was, now, tasks, totals }: Moves): string {
  const area = areaOf(ref);
  if (!area || !ref.includes(':') || area.top > 2 || area.bottom < Math.max(was.row, 2) || now.row < 2) return ref;
  const bottom = tasks && area.bottom === was.row ? now.row : area.bottom === totals?.from ? totals.to : Math.max(area.bottom, now.row);
  return ref.replace(/\d+$/, String(bottom));
}

const followAll = (refs: string, moves: Moves) => refs.trim().split(/\s+/).map((ref) => follow(ref, moves)).join(' ');

/**
 * The ranges in a formula or a name that belong to `sheet`; `own`: the formula stands on it, so they needn't say so.
 * A range of one row (a sum across it) isn't one over all the rows, also when there is one row only.
 */
export function followFormula(formula: string, sheet: string, moves: Moves, own: boolean): string {
  const refs = new RegExp(`"[^"]*"|(?<![\\p{L}\\p{M}\\p{N}_.\\]'!$:])(('?)${sheet}\\2!)?(\\$?[A-Z]{1,3}\\$?(\\d+):\\$?[A-Z]{1,3}\\$?(\\d+))(?![\\p{L}\\p{N}_(!:])`, 'giu');
  return formula.replace(refs, (all, named: string | undefined, _, ref: string | undefined, top: string, bottom: string) =>
    ref && (named || own) && top !== bottom ? (named ?? '') + follow(ref, moves) : all,
  );
}

/** The elements that hold a formula or a range: in cells, rules, charts (also a series that is switched off), sparklines, tables and controls, and the names of the workbook. */
const FORMULAS = new RegExp(`((?:<c15:formulaRef>\\s*<c15:sqref>|${startTag('f|formula\\d?|definedName|calculatedColumnFormula|totalsRowFormula|Fmla\\w+')}))([^<]+)`, 'g');
/** The ones that have it in an attribute: the limits of data bars, icons and colour scales, the lists of controls, linked pictures. */
const TAGS = new RegExp(startTag('cfvo|formControlPr|cameraTool'), 'g');
const ATTRIBUTES = ['val', 'fmlaRange', 'cellRange'];

/** The ranges in all formulas of a part, or of some of its elements, followed. */
export function followFormulas(xml: string, formula: (text: string) => string): string {
  return xml
    .replace(FORMULAS, (all, open: string, text: string) => {
      const [was, now] = [unescapeXml(text), formula(unescapeXml(text))];
      return was === now ? all : open + escapeXml(now);
    })
    .replace(TAGS, (tag) => {
      const changed = Object.entries(attributes(tag)).filter(([name, text]) => ATTRIBUTES.includes(name) && formula(text) !== text);
      return withAttributes(tag, Object.fromEntries(changed.map(([name, text]) => [name, formula(text)])));
    });
}

/** The range a pivot table takes its rows from. */
export function followSource(xml: string, formula: (text: string) => string): string {
  return xml.replace(/<(?:\w+:)?worksheetSource\b[^>]*>/, (tag) => {
    const { ref, sheet, 'r:id': file } = attributes(tag);
    return ref && sheet && !file ? withAttributes(tag, { ref: formula(`${sheet}!${ref}`).slice(sheet.length + 1) }) : tag;
  });
}

/**
 * Conditional formats, validation and the like. Validation only grows: rules may stand ready below the last row. `formula`
 * follows the ranges in their formulas, which may look at the other plan sheets (a list of names in Resources).
 */
export function followRanges(parts: XmlPart, moves: Moves, formula: (text: string) => string): void {
  const grows = { ...moves, tasks: false };
  const sqref = (tag: string, by: Moves) => withAttributes(tag, { sqref: followAll(attributes(tag).sqref ?? '', by) });
  parts.children = parts.children.map((child) => {
    const { name, tag, inner, xml } = child;
    let out = xml;
    if (name === 'conditionalFormatting') out = sqref(tag, moves) + xml.slice(tag.length);
    else if (name === 'dataValidations' || name === 'ignoredErrors' || name === 'protectedRanges') {
      out = tag + inner.replace(new RegExp(startTag('dataValidation|ignoredError|protectedRange'), 'g'), (item) => sqref(item, name === 'dataValidations' ? grows : moves)) + `</${name}>`;
    } else if (name === 'extLst') {
      // The same two kinds, in the form Excel writes when they look at another sheet.
      out = xml.replace(/<x14:(dataValidation|conditionalFormatting)\b[\s\S]*?<\/x14:\1>/g, (rule, kind: string) =>
        rule.replace(/(<xm:sqref>)([^<]*)/g, (_, open: string, refs: string) => open + followAll(refs, kind === 'dataValidation' ? grows : moves)),
      );
    }
    if (/^(?:conditionalFormatting|dataValidations|extLst)$/.test(name)) out = followFormulas(out, formula);
    return out === xml ? child : elements(out)[0]!;
  });
}

export const listXml = (list: XmlElement | undefined, name: string, items: readonly string[]) =>
  items.length === 0 ? '' : `${withAttributes(list?.tag ?? `<${name}>`, { count: items.length }).replace(/\s*\/?>$/, '>')}${items.join('')}</${name}>`;

/**
 * Validation of the columns the app added, and the app's own rule on Planned Duration: its message names the plan's unit,
 * and older templates made it a rule for whole numbers, so that Excel refused 0.5 (§4.8). The user's rules stay.
 */
export function ownRules(parts: XmlPart, made: XmlPart, hours: boolean): void {
  const list = parts.get('dataValidations');
  const rules = [list, made.get('dataValidations')].flatMap((l) => elements(l?.inner ?? ''));
  const own: readonly string[] = Object.values(DURATION_ERRORS);
  const items = rules.map(({ tag, xml }) =>
    own.includes(attributes(tag).error ?? '') ? withAttributes(tag, { type: 'decimal', error: hours ? DURATION_ERRORS.hours : DURATION_ERRORS.days }) + xml.slice(tag.length) : xml,
  );
  if (items.join('') !== list?.inner) parts.set('dataValidations', listXml(list, 'dataValidations', items));
}

/**
 * Links on the cells of Tasks travel with their row. `emptied`: a cell that has no value any more, so its link goes too.
 * Returns the relationships no link uses any more.
 */
export function followLinks(parts: XmlPart, to: RowTo, emptied: (row: number, column: number) => boolean): Set<string> {
  const list = parts.get('hyperlinks');
  if (!list) return new Set();
  const links = elements(list.inner).map((e) => closed(e.tag));
  const kept = links.flatMap((tag) => {
    const { ref = '' } = attributes(tag);
    const area = areaOf(ref);
    if (!area) return [tag];
    // A link filled down is one link over several rows, which may part now. Rows that stay together stay one link.
    const runs: { top: number; bottom: number }[] = [];
    for (let n = area.top; n <= area.bottom; n++) {
      const row = to(n);
      if (row === undefined || emptied(row, area.left)) continue;
      const last = runs.at(-1);
      if (last?.bottom === row - 1) last.bottom = row;
      else runs.push({ top: row, bottom: row });
    }
    return runs.map((run) => withAttributes(tag, { ref: refText({ ...area, ...run }) }));
  });
  parts.set('hyperlinks', kept.length > 0 ? `${list.tag}${kept.join('')}</hyperlinks>` : '');
  const used = new Set(kept.map(linkId));
  return new Set(links.map(linkId).filter((id): id is string => id !== undefined && !used.has(id)));
}

const refText = (area: Area) => (area.left === area.right && area.top === area.bottom ? areaText(area).split(':')[0]! : areaText(area));

/** A filter over `ref` without its criteria: the app shows every task (§4.8). An arrow the user has hidden stays hidden. */
export function unfiltered(filter: XmlElement, ref: string): string {
  const arrows = elements(filter.inner).filter((e) => e.name === 'filterColumn' && /\s(?:hidden|show)Button\s*=/.test(e.tag));
  const tag = withAttributes(filter.tag, { ref });
  return arrows.length === 0 ? closed(tag) : `${tag.replace(/\s*\/?>$/, '>')}${arrows.map((e) => closed(e.tag)).join('')}</autoFilter>`;
}

/** The filter of Tasks: over all rows and columns again, and without criteria. `tables`: the Excel tables there. */
export function followFilter(parts: XmlPart, moves: Moves, tables: readonly Area[]): void {
  const filter = parts.get('autoFilter');
  if (!filter) return;
  const { ref = '' } = attributes(filter.tag);
  const area = areaOf(follow(ref, moves));
  // It takes in the columns the app has added, with all that stands before them, but Excel opens no file with a filter over a table.
  const right = area?.top === 1 ? moves.list.reach(area) : 0;
  const wider = area && right > area.right && !isInWay(tables, area.right, right);
  parts.set('autoFilter', unfiltered(filter, wider ? areaText({ ...area, right }) : follow(ref, moves)));
}
