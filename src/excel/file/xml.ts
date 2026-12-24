// Small tools for the XML parts of a workbook. Save changes a few elements of a part and puts the others back as they
// were written, so parts are cut into the root's children rather than read into objects and written again (SPEC §4.8).

export interface XmlElement {
  name: string;
  tag: string; // the start tag as written
  inner: string; // what stands between the tags
  xml: string; // the whole element
}

/** Tags with their quoted attributes; comments, CDATA and instructions are matched too, so nothing in them counts. */
const TAGS = /<(?:!--[\s\S]*?--|!\[CDATA\[[\s\S]*?\]\]|[?!][^>]*|(\/?)([^\s/>!?]+)(?:[^"'>]|"[^"]*"|'[^']*')*)>/g;

/** Pattern of the start tags of some elements, with or without a prefix. In an attribute's text a > may stand as it is. */
export const startTag = (names: string) => `<(?:\\w+:)?(?:${names})\\b(?:[^"'>]|"[^"]*"|'[^']*')*>`;

/** The elements that stand `level` deep in the text, in order: 0 = the outermost ones. */
export function elements(xml: string, level = 0): XmlElement[] {
  const found: XmlElement[] = [];
  let depth = 0;
  let start = 0;
  let open: RegExpExecArray | undefined;
  for (const m of xml.matchAll(TAGS)) {
    const name = m[2];
    if (name === undefined) continue;
    const end = m.index + m[0].length;
    if (m[1] === '/') {
      if (--depth === level && open) found.push({ name, tag: open[0], inner: xml.slice(start, m.index), xml: xml.slice(open.index, end) });
    } else if (m[0].endsWith('/>')) {
      if (depth === level) found.push({ name, tag: m[0], inner: '', xml: m[0] });
    } else if (depth++ === level) {
      open = m;
      start = end;
    }
  }
  return found;
}

/** The start tag of a part's root, with its place in the text. */
function rootOf(xml: string): RegExpExecArray | undefined {
  for (const m of xml.matchAll(TAGS)) if (m[2] !== undefined) return m;
  return undefined;
}

/** A part as its root's children. `order`: the children the schema allows, in its order. */
export class XmlPart {
  /** The root's start tag. */
  root: string;
  children: XmlElement[];
  private readonly before: string; // the declaration

  constructor(
    xml: string,
    private readonly order: readonly string[],
  ) {
    const root = rootOf(xml);
    if (!root) throw new Error('A part of the file is empty');
    this.before = xml.slice(0, root.index);
    this.root = root[0].replace(/\s*\/>$/, '>');
    this.children = elements(xml.slice(root.index), 1);
  }

  copy(): XmlPart {
    return Object.assign(Object.create(XmlPart.prototype) as XmlPart, this, { children: [...this.children] });
  }

  get(name: string): XmlElement | undefined {
    return this.children.find((c) => c.name === name);
  }

  /** Puts an element in the place of the one of its name, or where the schema wants it; '' takes it away. */
  set(name: string, xml: string): void {
    const at = this.children.findIndex((c) => c.name === name);
    const added = elements(xml);
    if (xml && added.length === 0) throw new Error(`Not an element: ${xml.slice(0, 60)}`); // it would only take the old one away
    if (at >= 0) this.children.splice(at, 1, ...added);
    else {
      const rank = this.order.indexOf(name);
      const next = this.children.findIndex((c) => this.order.indexOf(wrapped(c)) > rank);
      this.children.splice(next < 0 ? this.children.length : next, 0, ...added);
    }
  }

  toString(): string {
    return `${this.before}${this.root}${this.children.map((c) => c.xml).join('')}</${/^<([^\s/>]+)/.exec(this.root)![1]}>`;
  }
}

/** The name of an element, or of the one that stands in an mc:AlternateContent (controls, the notes' drawing in a Strict file). */
export const wrapped = ({ name, inner }: XmlElement) => (name === 'mc:AlternateContent' ? (/<(?!\/?mc:)([\w:]+)/.exec(inner)?.[1] ?? name) : name);

/** A start tag as an element of its own: some programs write <col …></col>. */
export const closed = (tag: string) => tag.replace(/\s*\/?>$/, '/>');

/** The relationship an element names: its r:id, whose prefix may be another one. */
export const linkId = (tag: string): string | undefined => Object.entries(attributes(tag)).find(([name]) => name.endsWith(':id'))?.[1];

/** An attribute that says yes. */
export const isOn = (value: string | undefined): boolean => value === '1' || value === 'true';

/** Attributes of a start tag by name. */
export function attributes(tag: string): Record<string, string> {
  return Object.fromEntries([...tag.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((m) => [m[1], unescapeXml(m[2] ?? m[3] ?? '')]));
}

/** A start tag with some attributes changed, added or (undefined) taken away; the others stay as they are. */
export function withAttributes(tag: string, changes: Record<string, string | number | undefined>): string {
  let out = tag;
  for (const [name, value] of Object.entries(changes)) {
    const at = new RegExp(`\\s+${name}\\s*=\\s*(?:"[^"]*"|'[^']*')`);
    const text = value === undefined ? '' : ` ${name}="${escapeXml(String(value))}"`;
    out = at.test(out) ? out.replace(at, () => text) : out.replace(/\s*\/?>$/, (end) => text + end);
  }
  return out;
}

const NAMED: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
const ESCAPED: Record<string, string> = { '<': '&lt;', '>': '&gt;', '"': '&quot;', '&': '&amp;', '\n': '&#10;', '\r': '&#13;', '\t': '&#9;' };

export function unescapeXml(text: string): string {
  return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex: string | undefined, dec: string | undefined, name: string | undefined) =>
    name !== undefined ? (NAMED[name] ?? all) : String.fromCodePoint(hex !== undefined ? parseInt(hex, 16) : Number(dec)),
  );
}

export function escapeXml(text: string): string {
  return text.replace(/[<>"&\n\r\t]/g, (ch) => ESCAPED[ch]!);
}

/**
 * A text as Excel stores it: a character that XML doesn't allow, or a CR, which XML reads as a line feed, as a code (_xFFFE_),
 * and the _ in front of what only looks like such a code as _x005F_.
 */
export const coded = (text: string): string =>
  text.replace(/_(?=x[0-9A-Fa-f]{4}_)/g, '_x005F_').replace(/[\0-\x08\x0B-\x1F\uFFFE\uFFFF]/g, (ch) => `_x${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`);

/** The text such codes stand for. */
export const decoded = (text: string): string => text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, code: string) => String.fromCharCode(parseInt(code, 16)));

/**
 * A part in the form ExcelJS and the patterns here can read. Some programs write every element with a prefix (x:worksheet),
 * texts in CDATA, comments between the rows or a space in an end tag.
 */
export function plain(xml: string): string {
  const text = xml
    .replace(/<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, cdata: string | undefined) => (cdata ?? '').replace(/[<>&]/g, (ch) => ESCAPED[ch]!))
    .replace(/(<\/[^\s>]+)\s+>/g, '$1>');
  const root = rootOf(text)?.[0] ?? '';
  const prefix = /^<([\w.-]+):/.exec(root)?.[1];
  if (prefix === undefined) return text;
  const own = withAttributes(root, { xmlns: undefined }).replace(`xmlns:${prefix}=`, 'xmlns=');
  return text.replace(root, () => own).replace(new RegExp(`(</?)${prefix}:`, 'g'), '$1');
}
