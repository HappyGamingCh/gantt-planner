// Opening a workbook (SPEC §4.7, §4.8). ExcelJS reads only what the plan needs: the cells, columns and merged ranges of
// the plan's own sheets. Everything else stays in the opened file, and Save writes into a copy of that (save.ts).
import type { Cell, CellValue, Style, Workbook, Worksheet } from '../exceljs';
import { SHEETS } from '../schema';
import { Package } from './package';
import { areaOf, Sheet, type Area, type SheetCell } from './sheet';
import { Formats } from './styles';
import { pivotArea } from './tables';
import { attributes, elements, escapeXml, linkId, plain, startTag, withAttributes, type XmlElement } from './xml';

const PLAN_SHEETS: readonly string[] = [SHEETS.project, SHEETS.tasks, SHEETS.resources, SHEETS.holidays].map((name) => name.toLowerCase());
export const isPlanSheet = (name: string) => PLAN_SHEETS.includes(name.toLowerCase());

export interface SheetTable extends Area {
  name: string;
  totals: boolean;
}

export interface OpenedSheet {
  name: string;
  part: string;
  /** One of the plan's own sheets, read. */
  plan?: Sheet;
  /** Rows of it are hidden by a filter, on the sheet or in a table. */
  filtered: boolean;
  /** Its Excel tables; `totals`: the last row is the table's totals row. */
  tables: SheetTable[];
  pivots: Area[];
  /** Its own filter buttons, not a table's. */
  filter?: Area;
  /** Cells under a merged range that hold something else than it shows (a merged format pasted over cells with text). */
  hidden: string[];
  /** Its column widths (by column number) and merged ranges as ExcelJS read them. */
  widths: (number | undefined)[];
  merges: string[];
}

export interface OpenedFile {
  file: Package;
  workbook: { part: string; xml: string };
  styles: { part: string; xml: string };
  strings: { part: string; xml: string };
  sheets: OpenedSheet[]; // in the workbook's order; ExcelJS knows sheet i as number i + 1
  formats: Formats;
}

/** Takes the file apart. Throws when it isn't a workbook. */
export async function openFile(bytes: Uint8Array): Promise<OpenedFile> {
  const file = Package.read(bytes);
  const part = (await file.relationships('')).find((r) => r.type === 'officeDocument')?.target ?? '';
  const xml = plain(await file.read(part));
  const list = elements(xml, 1).find((e) => e.name === 'sheets');
  if (!list) throw new Error('No workbook in the file');
  const links = await file.relationships(part);
  const single = async (type: string) => {
    const target = links.find((r) => r.type === type)?.target ?? '';
    return { part: target, xml: plain(await file.read(target)) };
  };
  const sheets: OpenedSheet[] = [];
  for (const { tag } of elements(list.inner)) {
    const a = attributes(tag);
    const link = links.find((r) => r.id === linkId(tag));
    const sheet: OpenedSheet = { name: a.name ?? '', part: link?.target ?? '', filtered: false, tables: [], pivots: [], hidden: [], widths: [], merges: [] };
    if (link?.type === 'worksheet' && isPlanSheet(sheet.name)) {
      sheet.plan = new Sheet(plain(await file.read(link.target)));
      const links = await file.relationships(link.target);
      const partsOf = (type: string) => Promise.all(links.filter((r) => r.type === type).map(async (r) => plain(await file.read(r.target))));
      const tables = (await partsOf('table')).flatMap((xml) => elements(xml));
      sheet.tables = tables.flatMap(({ tag }) => {
        const { ref = '', totalsRowCount = '0', displayName = '' } = attributes(tag);
        const area = areaOf(ref);
        return area ? [{ ...area, name: displayName, totals: totalsRowCount !== '0' }] : [];
      });
      sheet.pivots = (await partsOf('pivotTable')).flatMap((xml) => pivotArea(xml) ?? []);
      const filter = sheet.plan.parts.get('autoFilter');
      sheet.filter = areaOf(attributes(filter?.tag ?? '').ref ?? '');
      const filters = [filter, ...tables.map((table) => elements(table.inner).find((e) => e.name === 'autoFilter'))];
      sheet.filtered = filters.some(hasCriteria) || /^(?:1|true)$/.test(attributes(sheet.plan.parts.get('sheetPr')?.tag ?? '').filterMode ?? '');
    }
    sheets.push(sheet);
  }
  return { file, workbook: { part, xml }, styles: await single('styles'), strings: await single('sharedStrings'), sheets, formats: new Formats() };
}

/** What a table of the sheet can't lie over: the other tables, the pivot tables and the sheet's own filter buttons. */
export function othersThan(table: string | undefined, sheet: Pick<OpenedSheet, 'tables' | 'pivots' | 'filter'> | undefined): Area[] {
  const { tables = [], pivots = [], filter } = sheet ?? {};
  return [...tables.filter((other) => other.name !== table), ...pivots, ...(filter ? [filter] : [])];
}

/** A filter that hides rows. A column without criteria only says that its arrow isn't shown (§3.5). */
const hasCriteria = (filter: XmlElement | undefined) => elements(filter?.inner ?? '').some((e) => e.name === 'filterColumn' && elements(e.inner).length > 0);

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const LINKS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** The name ExcelJS gets for a sheet that isn't the plan's: it refuses one that Excel opens (History). */
const nameFor = ({ name }: OpenedSheet, i: number) => (isPlanSheet(name) ? name : `#${i + 1}`);

/** A small workbook for ExcelJS: the plan's sheets with their cells, the others only as sheets. */
export function readable({ workbook, styles, strings, sheets }: OpenedFile): Uint8Array<ArrayBuffer> {
  const date1904 = /^(?:1|true)$/.test(attributes(elements(workbook.xml, 1).find((e) => e.name === 'workbookPr')?.tag ?? '').date1904 ?? '');
  const parts: Record<string, string> = {
    'xl/workbook.xml': `<workbook ${NS} xmlns:r="${LINKS}"><workbookPr${date1904 ? ' date1904="1"' : ''}/><sheets>${sheets
      .map((sheet, i) => `<sheet name="${escapeXml(nameFor(sheet, i))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${[
      ...sheets.map((_, i) => ['worksheet', `worksheets/sheet${i + 1}.xml`]),
      ['styles', 'styles.xml'],
      ['sharedStrings', 'sharedStrings.xml'],
    ]
      .map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="${LINKS}/${type}" Target="${target}"/>`)
      .join('')}</Relationships>`,
  };
  if (styles.xml) parts['xl/styles.xml'] = readableStyles(styles.xml);
  if (strings.xml) parts['xl/sharedStrings.xml'] = strings.xml;
  sheets.forEach(({ plan }, i) => {
    const kept = (name: string) => plan?.parts.get(name)?.xml ?? '';
    const rows = plan ? [...plan.rows.values()].map((row) => `${row.tag}${[...row.cells.values()].map((cell) => readableCell(cell, date1904)).join('')}</row>`) : [];
    parts[`xl/worksheets/sheet${i + 1}.xml`] = `<worksheet ${NS}>${kept('sheetFormatPr')}${kept('cols')}<sheetData>${rows.join('')}</sheetData>${kept('mergeCells')}</worksheet>`;
  });
  return Package.of(parts).bytes();
}

const NUMBER_FORMAT = new RegExp(startTag('numFmt'), 'g');

/**
 * Formats as ExcelJS should see them: without the ones of conditional formats, which it doesn't need, and without letters
 * and percent signs that are only text (0\d, 0\%): ExcelJS takes the backslash away and would read a date or a percentage.
 */
function readableStyles(xml: string): string {
  const dxfs = elements(xml, 1).find((e) => e.name === 'dxfs');
  return xml
    .replace(dxfs?.xml ?? '', '')
    .replace(NUMBER_FORMAT, (tag) => withAttributes(tag, { formatCode: attributes(tag).formatCode?.replace(/"[^"]*"|\\[a-z%]/gi, (m) => (m.startsWith('"') ? m : '')) }));
}

/**
 * A cell as written, but a date in ISO form (Excel's Strict files) as Excel's day number: ExcelJS reads its year only; and one
 * that an array formula fills with a formula too (V2#, isSpilled), so that nobody takes its value for typed.
 */
function readableCell({ tag, inner, array }: SheetCell, date1904: boolean): string {
  const { t = 'n' } = attributes(tag);
  if (array && /<v\b/.test(inner) && ['n', 'str', 'b', 'e'].includes(t)) return `${tag}<f>${array.address}#</f>${inner}</c>`;
  const m = t === 'd' ? /<v>(\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d)(?::(\d\d))?)?/.exec(inner) : null;
  if (!m) return `${tag}${inner}</c>`;
  const [y, mo, d, h, mi, s] = m.slice(1).map((v) => Number(v ?? 0));
  const day = Date.UTC(y!, mo! - 1, d, h, mi, s) / 86400000 + (date1904 ? 24107 : 25569);
  return `${withAttributes(tag, { t: undefined })}<v>${day}</v></c>`;
}

/** Notes what ExcelJS read, so that Save can tell what the app has changed since. */
export function remember({ sheets, formats }: OpenedFile, wb: Workbook): void {
  sheets.forEach((sheet, i) => {
    const ws = wb.getWorksheet(i + 1)!;
    (ws as unknown as { _name: string })._name = sheet.name; // not by the setter, which would refuse it (nameFor)
    if (!sheet.plan) return;
    ownFormulas(ws);
    for (const [n, row] of sheet.plan.rows) {
      const from = ws.findRow(n);
      if (from) formats.add((from as unknown as { style: Partial<Style> }).style, Number(attributes(row.tag).s ?? 0));
      for (const [c, cell] of row.cells) {
        const read = from?.findCell(c);
        if (!read) continue;
        cell.value = ownValue(read);
        if (read.master !== read) {
          cell.covered = true;
          const shown = sheet.plan.rows.get(Number(read.master.row))?.cells.get(Number(read.master.col));
          if (/<(?:v|t)\b[^>]*>[^<]/.test(cell.inner) && cell.inner !== shown?.inner) sheet.hidden.push(read.address);
        }
        // Under a merge ExcelJS gives a cell without a format its row's or column's: that one has a number of its own.
        if (cell.format > 0 || Object.keys(read.style).length === 0) formats.add(read.style, cell.format);
      }
    }
    for (let c = 1, count = ws.columnCount; c <= count; c++) {
      const { width, style } = ws.getColumn(c);
      formats.add(style, sheet.plan.formatAt(undefined, c));
      sheet.widths[c] = width;
    }
    sheet.merges = mergesOf(ws).map((m) => m.range);
  });
}

/** A cell's own value: a merged range has one, in its first cell. */
export const ownValue = (cell: Cell): CellValue => (cell.isMerged && cell.master !== cell ? null : cell.value);

/** Merged ranges of a sheet, from the private index ExcelJS keeps by master cell. */
export function mergesOf(ws: Worksheet): (Area & { range: string })[] {
  return Object.values((ws as unknown as { _merges?: Record<string, Area & { range: string }> })._merges ?? {});
}

/** Gives each cell of a formula that was filled down its own: ExcelJS can't write one of them once the first is gone. */
function ownFormulas(ws: Worksheet): void {
  const own: [Cell, CellValue][] = [];
  ws.eachRow((row) =>
    row.eachCell((cell) => {
      const { shareType, sharedFormula } = (ownValue(cell) ?? {}) as { shareType?: string; sharedFormula?: string };
      if (shareType !== 'shared' && sharedFormula === undefined) return;
      const result = cell.result as CellValue | undefined;
      own.push([cell, cell.formula ? ({ formula: cell.formula, result } as CellValue) : (result ?? null)]);
    }),
  );
  for (const [cell, value] of own) cell.value = value;
}
