// Save (SPEC §4.8): a copy of the opened file in which only the plan's own sheets have changed. ExcelJS writes the plan's
// cells into a small workbook; what the app changed goes from there into the copy (rows.ts), what points at the rows
// follows them (follow.ts), and every other part of the file stays as it is, byte for byte.
import type { Workbook, Worksheet } from '../exceljs';
import { columnLetter, listColumns } from '../schema';
import { followFilter, followFormula, followFormulas, followLinks, followRanges, followSource, ownRules, type Moves } from './follow';
import { addBoxes, addNotes, heightsOf, keepHeights, moveBoxes, moveNotes } from './notes';
import { isPlanSheet, mergesOf, othersThan, type OpenedFile, type OpenedSheet } from './open';
import { Package } from './package';
import { isEmpty, keptTexts, newRowsXml, placeRows, rowsXml, rowTo, taskRowsOf, textNumber, type PlacedRow, type Tables, type TaskRows } from './rows';
import { areaOf, areaText, Sheet, type Area } from './sheet';
import { StringTable } from './strings';
import { StyleSheet } from './styles';
import { followPivot, followQuery, followTable, isOverList, overlap, pivotArea, reachOf, tableOf } from './tables';
import { attributes, closed, elements, escapeXml, linkId, plain, withAttributes, wrapped, XmlPart } from './xml';

const SPREADSHEET = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
/** The namespace of a workbook's parts, except in Excel's Strict files. */
const TRANSITIONAL = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';

/** The children of <workbook> in the schema's order. */
const BOOK = [
  ...['fileVersion', 'fileSharing', 'workbookPr', 'workbookProtection', 'bookViews', 'sheets', 'functionGroups', 'externalReferences'],
  ...['definedNames', 'calcPr', 'oleSize', 'customWorkbookViews', 'pivotCaches', 'smartTagPr', 'smartTagTypes', 'webPublishing'],
  ...['fileRecoveryPr', 'webPublishObjects', 'extLst'],
];

/** One of the plan's sheets that the file already had. */
interface PlanSheet {
  ws: Worksheet;
  opened: OpenedSheet & { plan: Sheet };
  made: Sheet;
  rows: PlacedRow[];
  moves: Moves;
  tasks?: TaskRows;
}

interface Job {
  out: Package; // the copy that is saved
  made: Package; // what ExcelJS wrote
  tables: Tables;
  workbook: XmlPart;
  opened: OpenedFile;
  /** Follows the ranges over the plan sheets' rows in a formula, which stands on the sheet `own`. */
  formula: (text: string, own?: PlanSheet) => string;
}

/** The opened file with the workbook's changes. `written`: what ExcelJS wrote for `wb`. */
export async function saveInto(opened: OpenedFile, wb: Workbook, written: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const made = Package.read(written);
  const madeSheet = async (ws: Worksheet) => new Sheet(await made.read(`xl/worksheets/sheet${ws.id}.xml`));
  const tables: Tables = {
    formats: opened.formats,
    styles: new StyleSheet(opened.styles.xml),
    strings: new StringTable(opened.strings.xml),
    madeStyles: new StyleSheet(await made.read('xl/styles.xml')),
    madeStrings: new StringTable(await made.read('xl/sharedStrings.xml')),
  };
  const sheets: PlanSheet[] = [];
  const formula: Job['formula'] = (text, own) => sheets.reduce((t, sheet) => followFormula(t, sheet.opened.name, sheet.moves, sheet === own), text);
  const job: Job = { out: opened.file.copy(), made, tables, workbook: new XmlPart(opened.workbook.xml, BOOK), opened, formula };
  const { out, workbook } = job;
  for (const [i, sheet] of opened.sheets.entries()) {
    // A chart sheet has no cells, and Excel allows no second sheet of its name.
    if (!sheet.plan && isPlanSheet(sheet.name)) throw new Error(`The sheet "${sheet.name}" is a chart, so the plan can't be saved in it. Give it another name in Excel, then open the file again.`);
    const ws = wb.getWorksheet(i + 1);
    if (!ws || !sheet.plan) continue;
    const [tasks, own] = [taskRowsOf(ws), await madeSheet(ws)];
    const rows = placeRows(ws, sheet.plan, own, opened.formats, tasks);
    sheets.push({ ws, opened: { ...sheet, plan: sheet.plan }, made: own, rows, moves: movesOf(ws, sheet.plan, rows, tasks), tasks });
  }
  tables.strings.release(await unusedTexts(opened, sheets));
  workbook.set('definedNames', followFormulas(workbook.get('definedNames')?.xml ?? '', formula));
  for (const sheet of sheets) await saveSheet(job, sheet);
  if (sheets.some(({ moves: { was, now } }) => was.row !== now.row)) await followElsewhere(job, sheets);
  for (const ws of wb.worksheets) if (ws.id > opened.sheets.length) await addSheet(job, ws, await madeSheet(ws));

  // Excel works out every formula again when it opens the file: other sheets may read the plan.
  workbook.set('calcPr', withAttributes(closed(workbook.get('calcPr')?.tag ?? '<calcPr/>'), { fullCalcOnLoad: 1 }));
  await out.write(opened.workbook.part, workbook.toString());
  // The order of that calculation names cells that may have no formula now; Excel makes a new one.
  const chain = (await out.relationships(opened.workbook.part)).find((r) => r.type === 'calcChain');
  if (chain) {
    await out.remove(chain.target);
    await out.unrelate(opened.workbook.part, new Set([chain.id]));
  }
  for (const [type, part, xml] of [['styles', opened.styles.part, tables.styles.toXml()], ['sharedStrings', opened.strings.part, tables.strings.toXml()]] as const) {
    if (xml === undefined) continue;
    if (part) await out.write(part, xml);
    else await out.relate(opened.workbook.part, type, await out.add(`xl/${type}.xml`, xml, `${SPREADSHEET}.${type}+xml`));
  }
  const about = (await out.relationships('')).find((r) => r.type === 'core-properties')?.target;
  if (about && wb.modified) await out.write(about, (await out.read(about)).replace(/(<dcterms:modified\b[^>]*>)[^<]*/, `$1${wb.modified.toISOString().slice(0, 19)}Z`));
  return out.bytes();
}

/** Where each row of the opened sheet is now, and how far the sheet's contents reach. */
function movesOf(ws: Worksheet, old: Sheet, rows: readonly PlacedRow[], tasks?: TaskRows): Moves {
  const reach = (list: readonly { n: number; columns: number[] }[], lastTask: number | undefined) => ({
    row: lastTask ?? Math.max(0, ...list.filter((row) => row.columns.length > 0).map((row) => row.n)),
    column: Math.max(0, ...(list.find((row) => row.n === 1)?.columns ?? [])),
    used: list.reduce((last, row) => Math.max(last, ...row.columns), 0),
  });
  const was = reach([...old.rows].map(([n, { cells }]) => ({ n, columns: [...cells].filter(([, cell]) => !isEmpty(cell.value)).map(([c]) => c) })), tasks?.last);
  const now = reach(rows.map(({ n, cells }) => ({ n, columns: cells.filter((cell) => !cell.empty).map((cell) => cell.column) })), tasks && tasks.from.size + 1);
  const { names: own = 1, all } = listColumns(ws);
  const names = own <= was.column ? own : 1; // the app has added the heading: the list starts in the first column
  return {
    to: rowTo(tasks),
    was,
    now,
    tasks: tasks !== undefined,
    totals: tasks?.totals,
    isNew: (row) => tasks !== undefined && tasks.from.has(row) && tasks.from.get(row) === undefined,
    list: { names, reach: (area) => (isOverList(area, names) ? reachOf(area.right, all, now.column > was.column ? now.column : 0) : area.right) },
  };
}

/** Formulas on the other sheets, in tables and controls, linked pictures, charts and pivot tables that look at all the rows of a plan sheet. */
async function followElsewhere({ out, formula, opened }: Job, sheets: readonly PlanSheet[]): Promise<void> {
  // A range in what stands on a plan sheet (a table, a control) needn't name it.
  const on = new Map<string, PlanSheet>();
  for (const sheet of sheets) for (const { target } of await out.relationships(sheet.opened.part)) on.set(target, sheet);
  const others = opened.sheets.flatMap(({ part }) => (sheets.some((sheet) => sheet.opened.part === part) ? [] : [part]));
  const parts = out.names().filter((name) => /\/(?:table|drawing|vmlDrawing|ctrlProp|chart|pivotCacheDefinition)[^/]*\.(?:xml|vml)$/i.test(name));
  for (const name of [...others, ...parts]) {
    const xml = await out.read(name);
    const next = followSource(followFormulas(xml, (text) => formula(text, on.get(name))), formula);
    if (next !== xml) await out.write(name, next);
  }
}

/** Texts of the plan's sheets that no cell of the file shows any more. */
async function unusedTexts(opened: OpenedFile, sheets: readonly PlanSheet[]): Promise<number[]> {
  const unused = new Set(sheets.flatMap(({ opened: { plan } }) => [...plan.rows.values()].flatMap((row) => [...row.cells.values()].flatMap(textNumber))));
  for (const { rows } of sheets) for (const i of keptTexts(rows)) unused.delete(i);
  if (unused.size === 0) return [];
  // Any whole number in a cell of another sheet may be the number of a text.
  for (const { plan, part } of opened.sheets) {
    if (!plan) for (const m of (await opened.file.read(part)).matchAll(/<(?:\w+:)?v\b[^>]*>\s*(\d+)\s*</g)) unused.delete(Number(m[1]));
  }
  return [...unused];
}

async function saveSheet(job: Job, sheet: PlanSheet): Promise<void> {
  const { ws, opened, rows, moves, tasks } = sheet;
  const parts = opened.plan.parts.copy();
  // A row without cells counts where the file counts it. Excel does (a coloured row); LibreOffice doesn't, and ends each sheet with row 1048576.
  const stated = areaOf(attributes(parts.get('dimension')?.tag ?? '').ref ?? '')?.bottom ?? 0;
  const used = rows.filter((row) => row.cells.length > 0 || row.n <= stated);
  const columns = used.flatMap((row) => row.cells.map((cell) => cell.column));
  if (columns.length > 0) {
    const [left, right] = columns.reduce(([a, b], c) => [Math.min(a, c), Math.max(b, c)], [Infinity, 0]);
    parts.set('dimension', `<dimension ref="${columnLetter(left)}${used[0]!.n}:${columnLetter(right)}${used.at(-1)!.n}"/>`);
  }
  parts.set('cols', columnsXml(sheet, parts.get('cols')?.inner ?? '', job.tables));
  parts.set('sheetData', `<sheetData>${followFormulas(rowsXml(rows, job.tables), (text) => job.formula(text, sheet))}</sheetData>`);
  // Merges over rows of tasks are split (§4.8). The others stay, also one that was split for tasks an Undo took away again.
  const end = Math.max(moves.was.row, moves.now.row, tasks?.totals?.from ?? 0, tasks?.totals?.to ?? 0);
  const overTasks = ({ top, bottom }: Area) => bottom >= 2 && top <= end;
  const merges = tasks ? opened.merges.filter((ref) => !overTasks(areaOf(ref)!)) : mergesOf(ws).map((m) => m.range);
  if (merges.join() !== opened.merges.join()) {
    parts.set('mergeCells', merges.length > 0 ? `<mergeCells count="${merges.length}">${merges.map((ref) => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>` : '');
  }
  followRanges(parts, moves, (text) => job.formula(text, sheet));
  if (tasks) {
    ownRules(parts, sheet.made.parts, tasks.hours);
    followFilter(parts, moves, opened.tables);
    const filter = parts.get('autoFilter')?.tag ?? '';
    nameRanges(job, sheet, (name) => (name === '_xlnm._FilterDatabase' ? attributes(filter).ref : undefined));
    outline(parts, ws, tasks.outline, opened.filtered);
    const emptied = new Set(rows.flatMap((row) => row.cells.filter((cell) => cell.empty && cell.old && !isEmpty(cell.old.value)).map((cell) => `${row.n} ${cell.column}`)));
    await job.out.unrelate(opened.part, followLinks(parts, moves.to, (row, column) => emptied.has(`${row} ${column}`)));
  }
  await saveNotes(job, sheet, parts);
  await saveTables(job, sheet, parts);
  await job.out.write(opened.part, parts.toString());
}

/** Hidden names that Excel keeps for a filter or a query of the sheet say the same as it. `range`: the one a name has now, undefined = as it is. */
function nameRanges({ workbook, opened }: Job, { opened: { name, part } }: PlanSheet, range: (name: string, ref: string) => string | undefined): void {
  const names = workbook.get('definedNames');
  if (!names) return;
  const index = String(opened.sheets.findIndex((sheet) => sheet.part === part));
  const lines = elements(names.inner).map(({ tag, inner, xml }) => {
    const a = attributes(tag);
    const ref = a.localSheetId === index ? range(a.name ?? '', inner.slice(inner.lastIndexOf('!') + 1)) : undefined;
    return ref === undefined ? xml : `${tag}${name}!${ref.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2')}</definedName>`;
  });
  workbook.set('definedNames', `<definedNames>${lines.join('')}</definedNames>`);
}

/** Major tasks as an outline in Excel (§4.8), and the rows a filter hid shown again. */
function outline(parts: XmlPart, ws: Worksheet, shown: TaskRows['outline'], filtered: boolean): void {
  const { tag = '<sheetPr>', inner = '' } = parts.get('sheetPr') ?? {};
  const was = elements(inner).find((e) => e.name === 'outlinePr')?.tag ?? '<outlinePr/>';
  // Only the side of the rows is the app's: the user may have groups of columns, whose +/− stay where they are.
  const own = shown === undefined ? was : withAttributes(was, { summaryBelow: shown ? 0 : undefined });
  if (own !== was || filtered) {
    const sheetPr = new XmlPart(`${withAttributes(tag, { filterMode: undefined })}${inner}</sheetPr>`, ['tabColor', 'outlinePr', 'pageSetUpPr']);
    sheetPr.set('outlinePr', own.includes('=') ? closed(own) : '');
    parts.set('sheetPr', sheetPr.toString());
  }
  let levels = 0;
  ws.eachRow((row) => {
    levels = Math.max(levels, row.outlineLevel ?? 0);
  });
  const format = parts.get('sheetFormatPr')?.tag ?? (levels > 0 ? '<sheetFormatPr defaultRowHeight="15"/>' : undefined);
  if (format) parts.set('sheetFormatPr', withAttributes(closed(format), { outlineLevelRow: levels || undefined }));
}

/** Widths and formats of the columns. A range of columns is cut where one of them is different now. */
function columnsXml({ ws, opened, made, rows, moves }: PlanSheet, cols: string, tables: Tables): string {
  const covering = (tags: readonly string[], c: number) => tags.findIndex((tag) => Number(attributes(tag).min) <= c && Number(attributes(tag).max) >= c);
  const tags = elements(cols).map((e) => closed(e.tag));
  const madeTags = elements(made.parts.get('cols')?.inner ?? '').map((e) => e.tag);
  const headed = new Set(rows.find((row) => row.n === 1)?.cells.flatMap((cell) => (cell.empty ? [] : [cell.column])));
  // A cell with only a colour in the last column makes 16,384 of them, nearly all as they were.
  for (let c = 1, count = ws.columnCount; c <= count; c++) {
    const { width, style } = ws.getColumn(c);
    const { format, changed } = tables.formats.origin(style);
    const isSame = width === opened.widths[c] && changed.length === 0;
    const isAdded = c > moves.was.used && headed.has(c);
    if (isSame && !isAdded) continue;
    const at = covering(tags, c);
    const old = tags[at] ?? '<col/>';
    // The user may have hidden the unused columns right of the list. Those that the app has added there are no more among them.
    const shown = isAdded ? withAttributes(old, { hidden: undefined, outlineLevel: undefined }) : old;
    if (isSame && shown === old) continue;
    const { min, max } = attributes(old);
    const index = tables.styles.format(format, changed, tables.madeStyles, Number(attributes(madeTags[covering(madeTags, c)] ?? '').style ?? 0));
    const own = withAttributes(shown, { min: c, max: c, width: width || ws.properties.defaultColWidth || 9.140625, customWidth: 1, style: index || undefined });
    const left = at >= 0 && Number(min) < c ? [withAttributes(old, { max: c - 1 })] : [];
    const right = at >= 0 && Number(max) > c ? [withAttributes(old, { min: c + 1 })] : [];
    tags.splice(at < 0 ? tags.length : at, at < 0 ? 0 : 1, ...left, own, ...right);
  }
  tags.sort((a, b) => Number(attributes(a).min) - Number(attributes(b).min));
  return tags.length > 0 ? `<cols>${tags.join('')}</cols>` : '';
}

/** Notes travel with their task. */
async function saveNotes(job: Job, { ws, moves, tasks, rows, opened: { part, plan } }: PlanSheet, parts: XmlPart): Promise<void> {
  const { out } = job;
  const links = await out.relationships(part);
  const target = (type: string) => links.find((r) => r.type === type)?.target;
  const [notes, threads] = [target('comments'), target('threadedComment')];
  // Pictures in the page's header and footer have a drawing of the same kind.
  const drawing = /<legacyDrawing\b[^>]*>/.exec(parts.children.find((c) => wrapped(c) === 'legacyDrawing')?.xml ?? '')?.[0] ?? '';
  const boxes = links.find((r) => r.id === linkId(drawing))?.target;
  if (tasks) {
    if (notes) await out.write(notes, moveNotes(plain(await out.read(notes)), moves.to, 'comment'));
    if (threads) await out.write(threads, moveNotes(await out.read(threads), moves.to, 'threadedComment'));
    const heights = heightsOf(plan, rows);
    if (boxes) await out.write(boxes, moveBoxes(await out.read(boxes), moves.to, heights));
    const pictures = target('drawing') ?? '';
    const drawn = await out.read(pictures);
    const kept = keepHeights(drawn, heights);
    if (kept !== drawn) await out.write(pictures, kept);
  }
  await addOwnNotes(job, ws, part, parts, notes, boxes);
}

/**
 * The notes on headings the app added, into the parts the sheet has for notes or into new ones. None in Excel's Strict
 * files, which want a third part for each note's box and can't be opened without it.
 */
async function addOwnNotes({ out, made, workbook }: Job, ws: Worksheet, sheet: string, parts: XmlPart, notes?: string, boxes?: string): Promise<void> {
  const added = await made.read(`xl/comments${ws.id}.xml`);
  if (!added || attributes(workbook.root).xmlns !== TRANSITIONAL) return;
  if (notes) await out.write(notes, addNotes(await out.read(notes), added));
  else await out.relate(sheet, 'comments', await out.add('xl/comments#.xml', added, `${SPREADSHEET}.comments+xml`));
  const drawing = await made.read(`xl/drawings/vmlDrawing${ws.id}.vml`);
  if (boxes) return out.write(boxes, addBoxes(await out.read(boxes), drawing));
  const id = await out.relate(sheet, 'vmlDrawing', await out.add('xl/drawings/vmlDrawing#.vml', drawing, 'application/vnd.openxmlformats-officedocument.vmlDrawing'));
  parts.set('legacyDrawing', `<legacyDrawing xmlns:r="${await out.types()}" r:id="${id}"/>`);
}

/**
 * Excel opens no file in which a table lies over another one, over a pivot table or over the sheet's own filter buttons. So the table
 * over the list takes its place first, then the filter buttons and the pivot tables (which may stand under them, and stay where they
 * were if they can't go along), and then the other tables. What finds its place taken is a normal range from then on.
 */
async function saveTables(job: Job, sheet: PlanSheet, parts: XmlPart): Promise<void> {
  const [{ out }, { ws, moves, opened }] = [job, sheet];
  const links = await out.relationships(opened.part);
  const taken: (Area | undefined)[] = [];
  const isFree = (area: Area | undefined) => !area || !taken.some((other) => other && overlap(other, area));
  const gone = new Set<string>();
  const drop = async ({ id, target }: { id: string; target: string }) => {
    gone.add(id);
    await out.remove(target);
  };
  const tables = await Promise.all(links.filter((r) => r.type === 'table').map(async ({ id, target }) => ({ id, target, xml: plain(await out.read(target)) })));
  const save = async (table: (typeof tables)[number]) => {
    const next = followTable(table.xml, ws, moves, othersThan(tableOf(table.xml).name, opened));
    if (!next || !isFree(tableOf(next).area)) return drop(table);
    taken.push(tableOf(next).area);
    await out.write(table.target, next);
    const query = (await out.relationships(table.target)).find((r) => r.type === 'queryTable')?.target;
    if (query) await saveQuery(job, sheet, query, next);
  };
  const isList = ({ xml }: { xml: string }) => isOverList(tableOf(xml).area, moves.list.names);
  for (const table of tables.filter(isList)) await save(table);
  const filter = areaOf(attributes(parts.get('autoFilter')?.tag ?? '').ref ?? '');
  const stays = isFree(filter);
  if (!stays) parts.set('autoFilter', '');
  for (const link of links.filter((r) => r.type === 'pivotTable')) {
    const xml = await out.read(link.target);
    const next = [followPivot(xml, moves.to), xml].find((x) => isFree(pivotArea(x)));
    if (!next) await drop(link);
    else if (next !== xml) await out.write(link.target, next);
    if (next) taken.push(pivotArea(next));
  }
  if (stays) taken.push(filter);
  for (const table of tables.filter((table) => !isList(table))) await save(table);
  if (gone.size === 0) return;
  await out.unrelate(opened.part, gone);
  const kept = elements(parts.get('tableParts')?.inner ?? '').filter((e) => !Object.values(attributes(e.tag)).some((id) => gone.has(id)));
  parts.set('tableParts', kept.length > 0 ? `<tableParts count="${kept.length}">${kept.map((e) => e.xml).join('')}</tableParts>` : '');
}

/**
 * The query that fills a table (Power Query, a database) lists the table's columns, and a hidden name has its own ones with
 * the table's rows. Excel refuses a file in which they say something else than the table.
 */
async function saveQuery(job: Job, sheet: PlanSheet, part: string, table: string): Promise<void> {
  const xml = await job.out.read(part);
  await job.out.write(part, followQuery(xml, table));
  const { top, bottom } = tableOf(table).data!;
  const own = attributes(new XmlPart(xml, []).root).name; // in the language of the Excel that made it: ExternalData_1, ExterneDaten_1
  nameRanges(job, sheet, (name, ref) => {
    const area = name === own ? areaOf(ref) : undefined;
    return area && areaText({ ...area, top, bottom });
  });
}

/** A sheet the file didn't have, as ExcelJS wrote it. */
async function addSheet(job: Job, ws: Worksheet, { parts, rows }: Sheet): Promise<void> {
  const { out, tables, workbook, opened } = job;
  parts.set('sheetData', `<sheetData>${newRowsXml(rows, tables)}</sheetData>`);
  parts.set('cols', (parts.get('cols')?.xml ?? '').replace(/<col\b[^>]*>/g, (tag) => withAttributes(tag, { style: tables.styles.take(tables.madeStyles, Number(attributes(tag).style ?? 0)) || undefined })));
  parts.set('legacyDrawing', '');
  const part = await out.add('xl/worksheets/sheet#.xml', '', `${SPREADSHEET}.worksheet+xml`);
  await addOwnNotes(job, ws, part, parts);
  // In the workbook's own namespaces: Excel's Strict files have others.
  parts.root = parts.root.replace(`"${TRANSITIONAL}"`, `"${attributes(workbook.root).xmlns}"`).replace(/(\sxmlns:r=")[^"]*"/, `$1${await out.types()}"`);
  await out.write(part, parts.toString());
  const lines = elements(workbook.get('sheets')!.inner).map((e) => closed(e.tag));
  const number = Math.max(0, ...lines.map((tag) => Number(attributes(tag).sheetId))) + 1;
  const id = await out.relate(opened.workbook.part, 'worksheet', part);
  // With its prefix: Excel declares r: on the workbook, openpyxl on each of its own sheets.
  workbook.set('sheets', `<sheets>${lines.join('')}<sheet xmlns:r="${await out.types()}" name="${escapeXml(ws.name)}" sheetId="${number}" r:id="${id}"/></sheets>`);
}
