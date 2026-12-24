// The only module that imports ExcelJS (CLAUDE.md). Node (Vitest, scripts) loads the package's Node build;
// the browser build resolves the same import to the prebuilt dist/exceljs.min.js via the package's "browser" field.
import ExcelJS from 'exceljs';
import type { Cell, CellFormulaValue, CellValue, DataValidation, Workbook, Worksheet } from 'exceljs';
import { isFormula } from './cells';
import { mergesOf, openFile, readable, remember, type OpenedFile, type OpenedSheet } from './file/open';
import { Package } from './file/package';
import { saveInto } from './file/save';
import { isOverList } from './file/tables';
import { attributes, coded } from './file/xml';

export type { Cell, CellFormulaValue, CellRichTextValue, CellValue, DataValidation, Row, Style, Workbook, Worksheet } from 'exceljs';
export { mergesOf };

export function newWorkbook(): Workbook {
  return new ExcelJS.Workbook();
}

/** The file each opened workbook came from: Save writes into a copy of it (§4.8). */
const files = new WeakMap<Workbook, OpenedFile>();

/** Opens a workbook; throws when the data isn't one. ExcelJS gets the plan's own sheets only, the rest stays in the file. */
export async function loadWorkbook(data: ArrayBuffer): Promise<Workbook> {
  const opened = await openFile(new Uint8Array(data));
  const wb = newWorkbook();
  await wb.xlsx.load(readable(opened).buffer);
  remember(opened, wb);
  files.set(wb, opened);
  return wb;
}

/** The workbook as a file: the one it was opened from with its changes (§4.8), or a new one (template, new plan). */
export async function workbookBytes(wb: Workbook): Promise<Uint8Array<ArrayBuffer>> {
  const written = await withCodes(new Uint8Array(await wb.xlsx.writeBuffer()));
  const opened = files.get(wb);
  return opened ? saveInto(opened, wb, written) : written;
}

const TEXTS = 'xl/sharedStrings.xml';

/** ExcelJS writes every text as it is. With U+FFFE or U+FFFF in one, neither Excel nor the app could open the file again (§4.8). */
async function withCodes(written: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const made = Package.read(written);
  const texts = await made.read(TEXTS);
  const stored = texts.replace(/(<t\b[^>]*>)([^<]*)/g, (_, tag: string, text: string) => tag + coded(text));
  if (stored === texts) return written;
  await made.write(TEXTS, stored);
  return made.bytes();
}

/** What the reader and the writer ask about a sheet of the opened file. */
export function openedSheet(ws: Worksheet): Pick<OpenedSheet, 'filtered' | 'filter' | 'tables' | 'pivots' | 'hidden'> | undefined {
  return files.get(ws.workbook)?.sheets[ws.id - 1];
}

/**
 * A cell's value, a formula's with the result the file has for it: ExcelJS leaves out 0, FALSE and empty text, which the file
 * has as text (t="str"). One that still has none was never worked out: a program wrote it, and Excel hasn't saved the file.
 */
export function valueWithResult(cell: Cell): CellValue {
  const { value } = cell;
  if (!isFormula(value)) return value;
  const { result, row, col, worksheet } = cell.master; // a merged cell shows its first cell's
  const written = files.get(worksheet.workbook)?.sheets[worksheet.id - 1]?.plan?.rows.get(Number(row))?.cells.get(Number(col));
  const known = result ?? (written && attributes(written.tag).t === 'str' && /<v\b/.test(written.inner) ? '' : undefined);
  return known === undefined ? value : ({ ...(value as CellFormulaValue), result: known } as CellFormulaValue);
}

/** The Excel table over the list of a plan sheet, which has its names in this column (none: the list starts in the first one). */
export const tableOver = (ws: Worksheet, names = 1) => openedSheet(ws)?.tables.find((table) => isOverList(table, names));

/** The totals row of that table (Table Design › Total Row): no entry of the list. */
export function totalsRowOf(ws: Worksheet, names?: number): number | undefined {
  const table = tableOver(ws, names);
  return table?.totals ? table.bottom : undefined;
}

/** Worksheet data validations, keyed by cell address or range (present at runtime, missing from ExcelJS's typings). */
export function validationsOf(ws: Worksheet): {
  model: Record<string, DataValidation | undefined>;
  add(address: string, validation: DataValidation): void;
} {
  return (ws as unknown as { dataValidations: ReturnType<typeof validationsOf> }).dataValidations;
}

