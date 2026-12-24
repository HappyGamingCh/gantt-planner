// The workbook's table of texts, which cells point into by number (SPEC §4.8).
import { elements, withAttributes } from './xml';

const ROOT = '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">';
const BLANK = '<si><t/></si>';

export class StringTable {
  private readonly items: string[];
  private readonly rest: string;
  private readonly added = new Map<string, number>();
  private free: number[] = [];
  private changed = false;

  constructor(private readonly xml: string) {
    const parts = elements(xml, 1);
    this.items = parts.filter((e) => e.name === 'si').map((e) => e.xml);
    this.rest = parts.filter((e) => e.name !== 'si').map((e) => e.xml).join('');
  }

  item(index: number): string {
    return this.items[index] ?? BLANK;
  }

  /** Texts no cell shows any more are emptied, so a deleted task's name doesn't stay in the file, and their places used again. */
  release(unused: readonly number[]): void {
    this.free = unused.filter((i) => i < this.items.length);
    for (const i of this.free) this.items[i] = BLANK;
    if (this.free.length > 0) this.changed = true;
  }

  /** The number of a new text. */
  add(item: string): number {
    let at = this.added.get(item);
    if (at === undefined) {
      at = this.free.shift() ?? this.items.length;
      this.items[at] = item;
      this.added.set(item, at);
      this.changed = true;
    }
    return at;
  }

  /** The part as it is now; undefined when nothing changed. */
  toXml(): string | undefined {
    if (!this.changed) return undefined;
    const root = withAttributes(/<sst\b[^>]*>/.exec(this.xml)?.[0] ?? ROOT, { count: undefined, uniqueCount: undefined }).replace(/\s*\/>$/, '>');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${root}${this.items.join('')}${this.rest}</sst>`;
  }
}
