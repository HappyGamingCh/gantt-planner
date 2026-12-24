// A workbook file as its parts: the zip, the relationships that tie the parts together and their content types.
import { attributes, elements, escapeXml, plain } from './xml';
import { pack, readZip, stored, unpack, writeZip, type ZipEntry } from './zip';

export interface Relationship {
  id: string;
  /** Last word of the type: 'worksheet', 'styles', 'comments' … */
  type: string;
  /** Name of the part it leads to; for an external one the address as written. */
  target: string;
}

const CONTENT_TYPES = '[Content_Types].xml';
const relationshipsXml = (lines: readonly string[]) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${lines.join('')}</Relationships>`;

export class Package {
  private constructor(private readonly entries: Map<string, ZipEntry>) {}

  static read(bytes: Uint8Array): Package {
    return new Package(readZip(bytes));
  }

  /** A package that is only handed to a reader, so its parts aren't compressed. */
  static of(parts: Record<string, string>): Package {
    return new Package(new Map(Object.entries(parts).map(([name, xml]) => [name, stored(new TextEncoder().encode(xml))])));
  }

  copy(): Package {
    return new Package(new Map(this.entries));
  }

  bytes(): Uint8Array<ArrayBuffer> {
    return writeZip(this.entries);
  }

  /** A part's name as the zip has it: names are the same in any case, and some programs link to them in another one. */
  private find(name: string): string | undefined {
    if (this.entries.has(name)) return name;
    const key = name.toLowerCase();
    return [...this.entries.keys()].find((n) => n.toLowerCase() === key);
  }

  names(): string[] {
    return [...this.entries.keys()];
  }

  has(name: string): boolean {
    return this.find(name) !== undefined;
  }

  /** A part's text; '' when the file has none of that name. */
  async read(name: string): Promise<string> {
    const found = this.find(name);
    if (found === undefined) return '';
    return new TextDecoder().decode(await unpack(this.entries.get(found)!)); // drops a byte order mark
  }

  async write(name: string, xml: string): Promise<void> {
    this.entries.set(this.find(name) ?? name, await pack(new TextEncoder().encode(xml)));
  }

  /** Adds a part and returns its name: a # in `name` stands for the first number that is free. */
  async add(name: string, xml: string, contentType: string): Promise<string> {
    let n = 1;
    while (this.has(name.replace('#', String(n)))) n++;
    const part = name.replace('#', String(n));
    await this.write(part, xml);
    const types = plain(await this.read(CONTENT_TYPES));
    const extension = part.slice(part.lastIndexOf('.') + 1);
    if (extension === 'xml') {
      await this.write(CONTENT_TYPES, types.replace(/<\/Types>\s*$/, `<Override PartName="/${part}" ContentType="${contentType}"/></Types>`));
    } else if (!elements(types, 1).some((e) => attributes(e.tag).Extension?.toLowerCase() === extension)) {
      // Any other kind of part is known by its extension.
      await this.write(CONTENT_TYPES, types.replace(/<Types\b[^>]*>/, (tag) => `${tag}<Default Extension="${extension}" ContentType="${contentType}"/>`));
    }
    return part;
  }

  async remove(name: string): Promise<void> {
    const found = this.find(name);
    if (found === undefined) return;
    this.entries.delete(found);
    const types = await this.read(CONTENT_TYPES);
    const line = elements(types, 1).find((e) => attributes(e.tag).PartName?.toLowerCase() === `/${found}`.toLowerCase());
    if (line) await this.write(CONTENT_TYPES, types.replace(line.xml, ''));
  }

  /** A part's relationships; '' = the package's own. */
  async relationships(part: string): Promise<Relationship[]> {
    return elements(await this.read(relationshipsOf(part)), 1).map(({ tag }) => {
      const { Id = '', Type = '', Target = '', TargetMode } = attributes(tag);
      return { id: Id, type: Type.slice(Type.lastIndexOf('/') + 1), target: TargetMode === 'External' ? Target : partName(part, Target) };
    });
  }

  /** The address relationship types start with. Excel's Strict files have another one, as their link to the workbook tells. */
  async types(): Promise<string> {
    const own = elements(await this.read('_rels/.rels'), 1).map((e) => attributes(e.tag).Type ?? '');
    return own.find((type) => type.endsWith('/officeDocument'))!.replace(/\/officeDocument$/, '');
  }

  /** Ties a part to another one; returns the relationship's id. */
  async relate(part: string, type: string, target: string): Promise<string> {
    const name = relationshipsOf(part);
    const lines = elements(plain(await this.read(name)), 1).map((e) => e.xml);
    const ids = new Set(lines.map((line) => attributes(line).Id));
    let n = lines.length + 1;
    while (ids.has(`rId${n}`)) n++;
    lines.push(`<Relationship Id="rId${n}" Type="${await this.types()}/${type}" Target="${escapeXml(targetFrom(part, target))}"/>`);
    await this.write(name, relationshipsXml(lines));
    return `rId${n}`;
  }

  /** Cuts the relationships of a part whose ids are given. */
  async unrelate(part: string, ids: ReadonlySet<string>): Promise<void> {
    const name = relationshipsOf(part);
    const lines = elements(plain(await this.read(name)), 1);
    const kept = lines.filter((e) => !ids.has(attributes(e.tag).Id ?? ''));
    if (kept.length < lines.length) await this.write(name, relationshipsXml(kept.map((e) => e.xml)));
  }
}

const relationshipsOf = (part: string) => part.replace(/[^/]*$/, '_rels/$&.rels');

/** A part's name as a target of `part`: relative, as Excel writes it (some readers know no other form). */
function targetFrom(part: string, name: string): string {
  const [from, to] = [part.split('/').slice(0, -1), name.split('/')];
  while (from.length > 0 && to.length > 1 && from[0] === to[0]) [from.shift(), to.shift()];
  return '../'.repeat(from.length) + to.join('/');
}

/** A relationship's target as a part's name: relative to the folder of `part`, or from the root. */
function partName(part: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const path = part.split('/').slice(0, -1);
  for (const step of target.split('/')) {
    if (step === '..') path.pop();
    else if (step !== '.') path.push(step);
  }
  return path.join('/');
}
