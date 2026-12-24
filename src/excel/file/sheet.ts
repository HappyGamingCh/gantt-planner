// A worksheet part: its elements, and its rows and cells as written (SPEC §4.8).
import type { CellValue } from '../exceljs';
import { columnLetter } from '../schema';
import { attributes, elements, withAttributes, XmlPart } from './xml';

/** The children of <worksheet> in the schema's order. */
const ORDER = [
  ...['sheetPr', 'dimension', 'sheetViews', 'sheetFormatPr', 'cols', 'sheetData', 'sheetCalcPr', 'sheetProtection', 'protectedRanges'],
  ...['scenarios', 'autoFilter', 'sortState', 'dataConsolidate', 'customSheetViews', 'mergeCells', 'phoneticPr', 'conditionalFormatting'],
  ...['dataValidations', 'hyperlinks', 'printOptions', 'pageMargins', 'pageSetup', 'headerFooter', 'rowBreaks', 'colBreaks'],
  ...['customProperties', 'cellWatches', 'ignoredErrors', 'smartTags', 'drawing', 'legacyDrawing', 'legacyDrawingHF', 'picture'],
  ...['oleObjects', 'controls', 'webPublishItems', 'tableParts', 'extLst'],
];

export interface SheetCell {
  tag: string; // start tag, always with an address
  inner: string;
  /** Index of its format in the workbook's list. */
  format: number;
  /** What ExcelJS read here. */
  value: CellValue;
  /** Under a merged range, which shows its first cell only. */
  covered?: boolean;
  /** The cell with the array formula (one that spills, or an old one over a range) whose result this one shows. */
  array?: { row: number; address: string };
}

export interface SheetRow {
  tag: string;
  cells: Map<number, SheetCell>; // by column number
}

export class Sheet {
  readonly parts: XmlPart;
  readonly rows: Map<number, SheetRow>;
  private readonly columns: { min: number; max: number; format: number }[];

  constructor(xml: string) {
    this.parts = new XmlPart(xml, ORDER);
    this.rows = readRows(this.parts.get('sheetData')?.inner ?? '');
    markArrays(this.rows);
    this.columns = elements(this.parts.get('cols')?.inner ?? '').map(({ tag }) => {
      const { min, max, style } = attributes(tag);
      return { min: Number(min), max: Number(max), format: Number(style ?? 0) };
    });
  }

  /** The format Excel shows where a row has no cell: the row's own, else the column's. */
  formatAt(row: SheetRow | undefined, column: number): number {
    const { s, customFormat } = attributes(row?.tag ?? '');
    if (s !== undefined && (customFormat === '1' || customFormat === 'true')) return Number(s);
    return this.columns.find(({ min, max }) => min <= column && column <= max)?.format ?? 0;
  }
}

/** Rows and cells by number. Either may lack its number: it then stands behind the one before it. */
function readRows(sheetData: string): Map<number, SheetRow> {
  const rows = new Map<number, SheetRow>();
  let n = 0;
  for (const [, row, inner] of sheetData.matchAll(/(<row\b[^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const own = attributes(row!).r;
    n = Number(own ?? n + 1);
    const cells = new Map<number, SheetCell>();
    let c = 0;
    for (const [, cell, content] of (inner ?? '').matchAll(/(<c\b[^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const { r, s } = attributes(cell!);
      c = r === undefined ? c + 1 : columnNumber(r);
      cells.set(c, { tag: r === undefined ? withAttributes(`${cell!}>`, { r: `${columnLetter(c)}${n}` }) : `${cell!}>`, inner: content ?? '', format: Number(s ?? 0), value: null });
    }
    rows.set(n, { tag: own === undefined ? withAttributes(`${row!}>`, { r: n }) : `${row!}>`, cells });
  }
  return rows;
}

/** Ties the cells that an array formula fills to the one that holds it: in the file they look like values somebody typed. */
function markArrays(rows: ReadonlyMap<number, SheetRow>): void {
  for (const [n, { cells }] of rows) {
    for (const [c, cell] of cells) {
      const { t, ref = '' } = attributes(/<f\b[^>]*>/.exec(cell.inner)?.[0] ?? '');
      const area = t === 'array' && ref.includes(':') ? areaOf(ref) : undefined;
      if (!area) continue;
      for (const [row, { cells: others }] of rows) {
        if (row < area.top || row > area.bottom) continue;
        for (const [column, other] of others) if (other !== cell && column >= area.left && column <= area.right) other.array = { row: n, address: `${columnLetter(c)}${n}` };
      }
    }
  }
}

/** Column number of the letters in an address such as B12 or $B$12. */
export function columnNumber(ref: string): number {
  return [...ref.replace(/[^A-Za-z]/g, '').toUpperCase()].reduce((c, ch) => c * 26 + ch.charCodeAt(0) - 64, 0);
}

export interface Area {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

/** A1:D9 (with or without $) as numbers; undefined for whole rows or columns and anything else. */
export function areaOf(ref: string): Area | undefined {
  const m = /^\$?([A-Z]{1,3})\$?(\d+)(?::\$?([A-Z]{1,3})\$?(\d+))?$/i.exec(ref);
  return m ? { left: columnNumber(m[1]!), top: Number(m[2]), right: columnNumber(m[3] ?? m[1]!), bottom: Number(m[4] ?? m[2]) } : undefined;
}

export const areaText = (a: Area) => `${columnLetter(a.left)}${a.top}:${columnLetter(a.right)}${a.bottom}`;

/** Whether one of the areas stands in the way of a list that ends at the column `right` and has to reach `last`. */
export const isInWay = (areas: readonly Area[], right: number, last: number): boolean => areas.some((area) => area.left <= last && area.right > right);
