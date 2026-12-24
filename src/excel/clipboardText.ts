// Clipboard text as Excel writes and reads it (SPEC §7.15): a tab between cells, a line end after each row. Pure.

/**
 * Rows of cells as Excel puts them on the clipboard. A value with a line break, or one that starts with a quotation
 * mark, goes in quotation marks with the marks inside doubled; a tab inside a value would split it, so it is a space.
 */
export function tableText(rows: readonly (readonly string[])[]): string {
  const cell = (value: string) => {
    const text = value.replace(/\t/g, ' ').replace(/\r\n?/g, '\n');
    return text.startsWith('"') || text.includes('\n') ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = rows.map((row) => row.map(cell).join('\t'));
  return lines.length === 1 ? lines[0]! : lines.map((line) => `${line}\r\n`).join('');
}

/**
 * The cell in quotation marks that starts at `i`, if the marks are Excel's: it quotes a cell with a line break (a line
 * feed; rows end in CR LF) or one that starts with a mark, and doubles the marks inside. Any other mark is part of the
 * text ("Hot work" permit, a ditto mark), or everything up to the next mark would be swallowed.
 */
function quotedCell(text: string, i: number): { value: string; end: number } | undefined {
  if (text[i] !== '"') return undefined;
  let close = text.indexOf('"', i + 1);
  while (close >= 0 && text[close + 1] === '"') close = text.indexOf('"', close + 2);
  if (close < 0 || !/^[\t\r\n]?$/.test(text.slice(close + 1, close + 2))) return undefined;
  const inside = text.slice(i + 1, close);
  if (!/\n|""/.test(inside) || /\t|\r\n/.test(inside)) return undefined;
  if (inside.trim() === '' && !text.includes('\r\n')) return undefined; // two ditto marks, one below the other
  return { value: inside.replace(/""/g, '"'), end: close + 1 };
}

/** The rows and cells of clipboard text. The last line end closes the last row; blank rows and cells are kept. */
export function parseTable(text: string): string[][] {
  const rows: string[][] = [];
  const breaks = /[\t\r\n]/g;
  let row: string[] = [];
  for (let i = 0; ; ) {
    const quoted = quotedCell(text, i);
    breaks.lastIndex = i;
    const end = quoted ? quoted.end : (breaks.exec(text)?.index ?? text.length);
    row.push(quoted ? quoted.value : text.slice(i, end));
    if (text[end] === '\t') {
      i = end + 1;
      continue;
    }
    rows.push(row);
    row = [];
    i = end + (text.startsWith('\r\n', end) ? 2 : 1);
    if (i >= text.length) return rows;
  }
}

/** An Excel error, or the #### of a cell too narrow for its number or date (a negative date at any width). */
const EXCEL_ERROR = /^#(REF!|N\/A|VALUE!|DIV\/0!|NAME\?|NUM!|NULL!|SPILL!|CALC!|FIELD!|BLOCKED!|GETTING_DATA|#+)$/i;

/** A cell with nothing in it: blank, or a lone dash. */
export const isBlankCell = (text: string | undefined): boolean => /^[-\u2013\u2014]?$/.test((text ?? '').trim());

export const isExcelError = (text: string): boolean => EXCEL_ERROR.test(text.trim());

/** A cell with a value someone typed: not blank, no Excel error. */
export const hasValue = (text: string | undefined): text is string => !isBlankCell(text) && !isExcelError(text!);
