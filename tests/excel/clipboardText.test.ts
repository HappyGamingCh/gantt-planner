import { describe, expect, it } from 'vitest';
import { hasValue, isBlankCell, isExcelError, parseTable, tableText } from '../../src/excel/clipboardText';

describe('clipboard text (SPEC §7.15)', () => {
  it('writes rows as Excel does: tabs between cells, a line end after each of several rows', () => {
    expect(tableText([['2026-11-02']])).toBe('2026-11-02');
    expect(tableText([['a', 'b']])).toBe('a\tb');
    expect(tableText([['a', 'b'], ['c', '']])).toBe('a\tb\r\nc\t\r\n');
  });

  it('quotes a value with a line break or a quotation mark in front, and only those', () => {
    expect(tableText([['Fit 8" x 6" reducer']])).toBe('Fit 8" x 6" reducer');
    expect(tableText([['Remove 6" valve\nand fit blind']])).toBe('"Remove 6"" valve\nand fit blind"');
    expect(tableText([['"Hot work" permit']])).toBe('"""Hot work"" permit"');
    expect(tableText([['line one\r\nline two']])).toBe('"line one\nline two"');
    expect(tableText([['one\ttwo']])).toBe('one two'); // a tab would start another cell
  });

  it('reads rows and cells back, blank ones included', () => {
    expect(parseTable('a\tb\r\nc\t\r\n')).toEqual([['a', 'b'], ['c', '']]);
    expect(parseTable('\r\n\r\na\r\n\r\n')).toEqual([[''], [''], ['a'], ['']]);
    expect(parseTable('a\nb\n')).toEqual([['a'], ['b']]); // Sheets, LibreOffice
    expect(parseTable('a\rb')).toEqual([['a'], ['b']]);
    expect(parseTable('')).toEqual([['']]);
  });

  it('takes quotation marks off only where Excel put them', () => {
    expect(parseTable('"Remove 6"" valve\nand fit blind"\t1\r\nOpen manway\t2\r\n')).toEqual([['Remove 6" valve\nand fit blind', '1'], ['Open manway', '2']]);
    expect(parseTable('"Hot" tie-in, line 8"\t1\r\n')).toEqual([['"Hot" tie-in, line 8"', '1']]);
    expect(parseTable('"Hot"\t1\r\n')).toEqual([['"Hot"', '1']]); // typed so: no line break inside
    expect(parseTable('Team A\r\n"\r\n"\r\nTeam B\r\n')).toEqual([['Team A'], ['"'], ['"'], ['Team B']]); // ditto marks
    expect(parseTable('"Blind list check\t1\r\nFit gasket 6"\t2\r\n')).toEqual([['"Blind list check', '1'], ['Fit gasket 6"', '2']]);
    expect(parseTable('"never closed\nnext')).toEqual([['"never closed'], ['next']]);
  });

  it('a cell with nothing but a line break doesn’t split its row; two ditto marks with plain line feeds stay two rows', () => {
    expect(parseTable('1\tLeak test\t"\n"\t02-Nov-26\r\n2\tDry out\t\t03-Nov-26\r\n')).toEqual([['1', 'Leak test', '\n', '02-Nov-26'], ['2', 'Dry out', '', '03-Nov-26']]);
    expect(parseTable('Team A\n"\n"\nTeam B\n')).toEqual([['Team A'], ['"'], ['"'], ['Team B']]);
  });

  it('gives back what it wrote', () => {
    const words = ['', 'Leak test', '6" valve', '"Hot work" permit', 'two\nlines', '"two"\nlines"', '2026-11-02', '-', 'ติดตั้งนั่งร้าน', ' spaced '];
    for (let seed = 0; seed < 500; seed++) {
      let n = seed * 7919 + 13;
      const next = () => (n = (n * 48271) % 2147483647);
      const rows = Array.from({ length: 1 + (next() % 4) }, () => Array.from({ length: 1 + (next() % 4) }, () => words[next() % words.length]!));
      expect(parseTable(tableText(rows))).toEqual(rows);
    }
  });

  it('knows a blank cell and an Excel error', () => {
    expect(['', '  ', '-', ' – ', '—'].map(isBlankCell)).toEqual([true, true, true, true, true]);
    expect(['--', '0', '-1'].map(isBlankCell)).toEqual([false, false, false]);
    expect(['#REF!', '#n/a', ' #DIV/0! ', '########', '##'].map(isExcelError)).toEqual([true, true, true, true, true]);
    expect(['#4', '#', '#REF', 'Pump #1'].map(isExcelError)).toEqual([false, false, false, false]);
    expect([hasValue(undefined), hasValue('-'), hasValue('#N/A'), hasValue('0')]).toEqual([false, false, false, true]);
  });
});
