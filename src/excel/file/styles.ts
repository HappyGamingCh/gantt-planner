// The workbook's list of formats (SPEC §4.8). Save adds the formats it needs and never builds the list again: the user's
// fonts, colours and named styles stay exactly as they are, and a format the app changes keeps every setting it doesn't.
import type { Style } from '../exceljs';
import { attributes, elements, escapeXml, withAttributes, XmlPart, type XmlElement } from './xml';

/** The parts of a format as ExcelJS names them. */
const FACETS = ['numFmt', 'font', 'fill', 'border', 'alignment', 'protection'] as const;
type Facet = (typeof FACETS)[number];

const textOf = (style: Partial<Style>) => FACETS.map((facet) => JSON.stringify(style[facet]));

/** The format each changed copy came from. */
const origins = new WeakMap<object, Partial<Style>>();

/**
 * A copy of a cell's format with some parts changed. ExcelJS shares one style object between all cells of a format, so
 * nothing in it may be set in place; the copy remembers its origin, whose other settings Save keeps.
 */
export function restyle(style: Partial<Style>, change: Partial<Style>): Partial<Style> {
  const copy = { ...style, ...change };
  origins.set(copy, origins.get(style) ?? style);
  return copy;
}

/** The formats ExcelJS read, with their index in the workbook's list. */
export class Formats {
  private readonly byStyle = new Map<object, { index: number; text: (string | undefined)[] }>();
  private readonly byText = new Map<string, { index: number; text: (string | undefined)[] }>();

  constructor() {
    this.add({}, 0);
  }

  add(style: Partial<Style>, index: number): void {
    if (this.byStyle.has(style)) return;
    const known = { index, text: textOf(style) };
    this.byStyle.set(style, known);
    if (!this.byText.has(known.text.join())) this.byText.set(known.text.join(), known);
  }

  /** The format of the file a cell's style comes from (0 = none), and the parts of it that are different now. */
  origin(style: Partial<Style>): { format: number; changed: readonly Facet[] } {
    const from = origins.get(style) ?? style;
    // A cell ExcelJS made itself has a copy of its row's or column's format, known by what is in it.
    const known = this.byStyle.get(from) ?? this.byText.get(textOf(from).join());
    const now = textOf(style);
    return { format: known?.index ?? 0, changed: FACETS.filter((_, i) => known?.text[i] !== now[i]) };
  }
}

/** The children of <styleSheet> in the schema's order. */
const ORDER = ['numFmts', 'fonts', 'fills', 'borders', 'cellStyleXfs', 'cellXfs', 'cellStyles', 'dxfs', 'tableStyles', 'colors', 'extLst'];
const PLAIN = '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>';
/** A list for a file without one. */
const BARE = `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1">${PLAIN}</cellXfs></styleSheet>`;
/** Where a format points into: list, the attribute with the number, the attribute that says it counts. */
const LISTS = { font: ['fonts', 'fontId', 'applyFont'], fill: ['fills', 'fillId', 'applyFill'], border: ['borders', 'borderId', 'applyBorder'] } as const;

export class StyleSheet {
  private readonly part: XmlPart;
  private readonly lists = new Map<string, string[]>();
  private readonly grown = new Set<string>();

  constructor(xml: string) {
    this.part = new XmlPart(xml || BARE, ORDER);
  }

  /** The items of a list as written. */
  private list(name: string): string[] {
    let items = this.lists.get(name);
    if (!items) this.lists.set(name, (items = elements(this.part.get(name)?.inner ?? '').map((e) => e.xml)));
    return items;
  }

  private add(name: string, item: string): number {
    const items = this.list(name);
    const at = items.indexOf(item);
    if (at >= 0) return at;
    this.grown.add(name);
    return items.push(item) - 1;
  }

  /** The number of another list's number format in this one. */
  private numberFormat(id: number, from: StyleSheet): number {
    if (id < 164) return id; // Excel's own formats have the same number in every file
    const read = (item: string | undefined) => attributes(item ?? '');
    const code = read(from.list('numFmts').find((item) => Number(read(item).numFmtId) === id)).formatCode ?? 'General';
    const items = this.list('numFmts');
    const same = items.find((item) => read(item).formatCode === code);
    if (same) return Number(read(same).numFmtId);
    const free = Math.max(163, ...items.map((item) => Number(read(item).numFmtId))) + 1;
    this.add('numFmts', `<numFmt numFmtId="${free}" formatCode="${escapeXml(code)}"/>`);
    return free;
  }

  /** A font without a name (the app's headings have only a colour) takes the rest from the workbook's normal font, except bold, which the app sets. */
  private font(xml: string): string {
    const own = elements(xml, 1);
    if (own.some((e) => e.name === 'name')) return xml;
    const rest = elements(this.list('fonts')[0] ?? '', 1).filter((e) => e.name !== 'b' && !own.some((o) => o.name === e.name));
    return `<font>${[...own, ...rest].map((e) => e.xml).join('')}</font>`;
  }

  /** Format `base` with the given parts as in format `index` of another list; returns its index. */
  format(base: number, facets: readonly Facet[], from: StyleSheet, index: number): number {
    if (facets.length === 0) return base;
    const xf = (list: string[], i: number) => elements(list[i] ?? PLAIN)[0]!;
    const [mine, theirs] = [xf(this.list('cellXfs'), base), xf(from.list('cellXfs'), index)];
    const their = attributes(theirs.tag);
    const changes: Record<string, string | number | undefined> = {};
    const children = new Map(elements(mine.inner).map((e): [string, XmlElement] => [e.name, e]));
    for (const facet of facets) {
      if (facet === 'numFmt') Object.assign(changes, { numFmtId: this.numberFormat(Number(their.numFmtId ?? 0), from), applyNumberFormat: 1 });
      else if (facet === 'alignment' || facet === 'protection') {
        const child = elements(theirs.inner).find((e) => e.name === facet);
        if (child) children.set(facet, child);
        else children.delete(facet);
        changes[facet === 'alignment' ? 'applyAlignment' : 'applyProtection'] = child ? 1 : undefined;
      } else {
        const [list, id, applied] = LISTS[facet];
        const item = from.list(list)[Number(their[id] ?? 0)]!;
        Object.assign(changes, { [id]: this.add(list, facet === 'font' ? this.font(item) : item), [applied]: 1 });
      }
    }
    const tag = withAttributes(mine.tag, changes).replace(/\s*\/?>$/, '');
    const inner = ['alignment', 'protection', 'extLst'].map((name) => children.get(name)?.xml ?? '').join('');
    return this.add('cellXfs', inner ? `${tag}>${inner}</xf>` : `${tag}/>`);
  }

  /** A whole format of another list. */
  take(from: StyleSheet, index: number): number {
    return index === 0 ? 0 : this.format(0, FACETS, from, index);
  }

  /** The part with what was added; undefined when nothing was. */
  toXml(): string | undefined {
    if (this.grown.size === 0) return undefined;
    for (const name of this.grown) {
      const items = this.list(name);
      const tag = withAttributes(this.part.get(name)?.tag ?? `<${name}>`, { count: items.length }).replace(/\s*\/?>$/, '>');
      this.part.set(name, `${tag}${items.join('')}</${name}>`);
    }
    return this.part.toString();
  }
}
