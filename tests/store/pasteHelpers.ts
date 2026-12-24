// Ctrl+C and Ctrl+V without a browser: the clipboard is a variable, and the active cell is given by column and row.
import { OPTIONAL_COLUMNS, type ColumnKey } from '../../src/config';
import { pasteText } from '../../src/store/paste';
import { setCopied, showToast, useStore } from '../../src/store/store';
import { copyOf } from '../../src/ui/grid/copy';
import { visibleColumns } from '../../src/ui/grid/columns';
import { state } from './editHelpers';

export type Col = ColumnKey | 'id' | 'task';
type At = [Col, number] | null;

const labelOf = (col: Col) => visibleColumns(OPTIONAL_COLUMNS).find((c) => c.key === col)!.header(state().plan!.project.mode);

/** Selects rows, the last one having the active cell. */
export const select = (...selection: number[]) => useStore.setState({ selection, anchor: selection.at(-1) ?? null });

/** Ctrl+C with the active cell at `at`: the clipboard's text. The toast says what was copied. */
export function copy(at: At): string {
  const copied = copyOf(state(), at && { col: at[0], id: at[1] }, at ? labelOf(at[0]) : '');
  if (!copied) throw new Error('nothing to copy');
  setCopied(copied.copied);
  showToast(copied.message);
  return copied.text;
}

/** Ctrl+V of `text` with the active cell at `at`: clicked, unless the selection already ends there. */
export function paste(text: string, at: At): void {
  if (at && state().selection.at(-1) !== at[1]) select(at[1]);
  pasteText(text, at && { column: at[0], id: at[1], label: labelOf(at[0]) });
}

/** Rows as Excel copies them, `|` between the cells. */
export const lines = (...rows: string[]) => rows.map((r) => `${r.split('|').map((cell) => cell.trim()).join('\t')}\r\n`).join('');

export const toast = () => state().toast?.message;
