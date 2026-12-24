// Excel tables and pivot tables on the plan's sheets (SPEC §4.8): the table over the list takes in what the app adds, a small one
// beside the tasks goes where its rows go. Excel opens no file with a table that says something else than its cells, or that lies
// over another one.
import { cellText } from '../cells';
import type { Worksheet } from '../exceljs';
import { follow, listXml, unfiltered, type Moves, type RowTo } from './follow';
import { areaOf, areaText, isInWay, type Area } from './sheet';
import { attributes, coded, decoded, elements, startTag, withAttributes, XmlPart } from './xml';

const TABLE = ['autoFilter', 'sortState', 'tableColumns', 'tableStyleInfo', 'extLst'];

/** The numbers from `first` to `last`. */
export const range = (first: number, last: number) => Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);

export const overlap = (a: Area, b: Area) => a.top <= b.bottom && b.top <= a.bottom && a.left <= b.right && b.left <= a.right;

/** Whether a table, or the sheet's own filter buttons, are over its list, which has its names in the column `names`. */
export const isOverList = (area: Area | undefined, names: number): boolean => area !== undefined && area.top <= 2 && area.left <= names && names <= area.right;

/**
 * How far a table or a filter over the list that ends at `right` has to reach, or sorting it in Excel would pull the tasks apart: to
 * the last column the app has added (`added`; 0 = none), else to the last of its `columns` that an earlier Save put behind something
 * else. Columns right beside it the user has left out.
 */
export function reachOf(right: number, columns: readonly number[], added: number): number {
  const outside = columns.filter((column) => column > right);
  return added > 0 ? Math.max(right, added) : Math.min(...outside) > right + 1 ? Math.max(right, ...outside) : right;
}

/**
 * Whether the table over the list can take in the columns right of it, up to `last`. Excel wants a text of its own in each heading
 * and no merged cells there, and none of the `others` (tables, pivot tables) in between. A blank heading can get a text.
 */
export function canWiden(ws: Worksheet, table: Area, last: number, others: readonly Area[]): boolean {
  const heading = (column: number) => ws.findRow(1)?.findCell(column);
  const isText = (column: number) => {
    const { value = null, isMerged = false } = heading(column) ?? {};
    return !isMerged && (value === null || typeof value === 'string' || (typeof value === 'object' && 'richText' in value));
  };
  const names = range(table.left, last).map((column) => cellText(heading(column)?.value ?? null).toLowerCase()).filter(Boolean);
  return range(table.right + 1, last).every(isText) && new Set(names).size === names.length && !isInWay(others, table.right, last);
}

/** An Excel table of the file, by its part; `data`: its cells without the totals row. */
export function tableOf(xml: string): { name: string; area?: Area; data?: Area } {
  const { displayName: name = '', ref = '', totalsRowCount = 0 } = attributes(new XmlPart(xml, TABLE).root);
  const area = areaOf(ref);
  return { name, area, data: area && { ...area, bottom: area.bottom - Number(totalsRowCount) } };
}

/** The rows of the table over the list. */
function listArea(area: Area, totalled: boolean, moves: Moves): Area {
  const { to, was, tasks, totals } = moves;
  if (totals && area.bottom === totals.from) return { ...area, bottom: totals.to };
  // On the other sheets rows stay where they are, so new ones stand below a totals row: taken in, it would add itself up.
  if (totalled) return area;
  if (area.bottom >= was.row) return areaOf(follow(areaText(area), moves))!;
  // Tasks that stood below the table don't become part of it.
  return tasks ? { ...area, bottom: Math.max(2, ...range(area.top + 1, area.bottom).flatMap((row) => to(row) ?? [])) } : area;
}

/**
 * The rows of any other table on Tasks: its cells went with their tasks. Undefined when its headings (and its totals) aren't above
 * (and below) the rest any more, or something else has come between: no table then. A new task may stand there, also a copy.
 */
function sideArea(area: Area, totalled: boolean, ws: Worksheet, { to, isNew }: Moves): Area | undefined {
  const top = to(area.top);
  const rows = new Set(range(area.top + 1, area.bottom).flatMap((row) => to(row) ?? []));
  const bottom = Math.max(...rows);
  if (top === undefined || Math.min(...rows) <= top || bottom - top <= Number(totalled) || (totalled && to(area.bottom) !== bottom)) return undefined;
  const isBlank = (row: number) => range(area.left, area.right).every((column) => cellText(ws.findRow(row)?.findCell(column)?.value ?? null) === '');
  return range(top + 1, bottom).every((row) => rows.has(row) || isNew(row) || isBlank(row)) ? { ...area, top, bottom } : undefined;
}

/**
 * An Excel table on a sheet of the plan. The one over the list takes in the rows and columns the app added, so sorting it in Excel
 * never pulls a task apart. `others`: the other tables and the pivot tables of the sheet. Undefined: no table any more.
 */
export function followTable(xml: string, ws: Worksheet, moves: Moves, others: readonly Area[]): string | undefined {
  const table = new XmlPart(xml, TABLE);
  const { ref = '', headerRowCount, totalsRowCount = 0, tableType = 'worksheet' } = attributes(table.root);
  const { tasks, list } = moves;
  const area = areaOf(ref);
  const own = isOverList(area, list.names);
  const totalled = Number(totalsRowCount) > 0;
  const next = area && (own ? listArea(area, totalled, moves) : tasks ? sideArea(area, totalled, ws, moves) : area);
  if (!next) return undefined;

  const columns = elements(table.get('tableColumns')?.inner ?? '');
  const names = columns.map((c) => attributes(c.tag).name ?? '');
  const heading = (row: number, column: number) => cellText(ws.findRow(row)?.findCell(column)?.value ?? null);
  // Its headings may stand in a task's row, where the app has written its own values.
  if (next.top > 1 && headerRowCount !== '0' && tasks && names.some((name, i) => decoded(name) !== heading(next.top, next.left + i))) return undefined;

  const last = list.reach(next);
  const added = range(next.right + 1, last).map((column) => heading(1, column));
  if (added.length > 0 && added.every(Boolean) && canWiden(ws, next, last, others)) {
    next.right = last;
    const free = (attribute: string) => Math.max(0, ...columns.map((c) => Number(attributes(c.tag)[attribute] ?? 0))) + 1;
    const [id, field] = [free('id'), free('queryTableFieldId')];
    // What fills a table from outside (a query, XML data) knows its columns by a second name, a query also by a number of its own.
    const more = added.map((name, i) =>
      withAttributes('<tableColumn/>', { id: id + i, name: coded(name), uniqueName: tableType === 'worksheet' ? undefined : id + i, queryTableFieldId: tableType === 'queryTable' ? field + i : undefined }),
    );
    table.set('tableColumns', listXml(table.get('tableColumns'), 'tableColumns', [...columns.map((c) => c.xml), ...more]));
  }
  const filter = table.get('autoFilter');
  const filtered = areaText({ ...next, bottom: next.bottom - Number(totalsRowCount) });
  if (filter) table.set('autoFilter', tasks ? unfiltered(filter, filtered) : withAttributes(filter.tag, { ref: filtered }) + filter.xml.slice(filter.tag.length));
  if (tasks) table.set('sortState', '');
  table.root = withAttributes(table.root, { ref: areaText(next) });
  return table.toString();
}

/** The query that fills a table lists all its columns, also those it doesn't fill: Excel refuses a file in which one is missing. */
export function followQuery(xml: string, table: string): string {
  const query = new XmlPart(xml, []);
  const refresh = query.get('queryTableRefresh');
  const list = elements(refresh?.inner ?? '').find((e) => e.name === 'queryTableFields');
  if (!refresh || !list) return xml;
  const fields = elements(list.inner);
  const listed = new Set(fields.map((e) => attributes(e.tag).tableColumnId));
  const added = elements(new XmlPart(table, TABLE).get('tableColumns')?.inner ?? '').map((e) => attributes(e.tag)).filter((column) => !listed.has(column.id));
  if (added.length === 0) return xml;
  const more = added.map(({ id, queryTableFieldId }) => `<queryTableField id="${queryTableFieldId}" dataBound="0" tableColumnId="${id}"/>`);
  const { nextId = 1, unboundColumnsRight = 0 } = attributes(refresh.tag);
  const tag = withAttributes(refresh.tag, { nextId: Math.max(Number(nextId), Number(added.at(-1)!.queryTableFieldId) + 1), unboundColumnsRight: Number(unboundColumnsRight) + added.length });
  query.set('queryTableRefresh', `${tag}${refresh.inner.replace(list.xml, () => listXml(list, list.name, [...fields.map((e) => e.xml), ...more]))}</queryTableRefresh>`);
  return query.toString();
}

const LOCATION = new RegExp(startTag('location'));

/** The cells of a pivot table, without the filters above it. */
export const pivotArea = (xml: string): Area | undefined => areaOf(attributes(LOCATION.exec(xml)?.[0] ?? '').ref ?? '');

/** A pivot table beside the tasks goes along when all its rows went the same way. Else it stays, and Excel fills its place again at the next refresh. */
export function followPivot(xml: string, to: RowTo): string {
  return xml.replace(LOCATION, (tag) => {
    const area = pivotArea(tag);
    if (!area) return tag;
    const { rowPageCount = 0 } = attributes(tag);
    const filters = Number(rowPageCount) > 0 ? Number(rowPageCount) + 1 : 0; // with a blank row below them
    const ways = new Set(range(area.top - filters, area.bottom).map((row) => (to(row) ?? NaN) - row)); // NaN: its task is gone
    const [down] = ways;
    return down && ways.size === 1 ? withAttributes(tag, { ref: areaText({ ...area, top: area.top + down, bottom: area.bottom + down }) }) : tag;
  });
}
