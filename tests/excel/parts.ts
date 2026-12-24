// The sample's parts, for tests that look at the XML of a file or put Excel's own into it.
export const TASKS = 'xl/worksheets/sheet2.xml'; // the sheets in order: Project, Tasks, Resources, Holidays, Read Me
export const RESOURCES = 'xl/worksheets/sheet3.xml';
export const HOLIDAYS = 'xl/worksheets/sheet4.xml';
export const README = 'xl/worksheets/sheet5.xml';
export const TASKS_RELS = 'xl/worksheets/_rels/sheet2.xml.rels';

const TYPES = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** Puts `added` in front of a tag. */
export const before = (tag: string, added: string) => (xml: string) => xml.replace(tag, () => `${added}${tag}`);

/** Ties parts (or addresses) to a sheet: id → [type, target]. */
export const relate = (links: Record<string, [string, string]>) =>
  before(
    '</Relationships>',
    Object.entries(links)
      .map(([id, [type, target]]) => `<Relationship Id="${id}" Type="${TYPES}/${type}" Target="${target}"${/^https?:/.test(target) ? ' TargetMode="External"' : ''}/>`)
      .join(''),
  );

/** An element of a part as written, from its start tag to its end tag. */
export const element = (xml: string | undefined, name: string) => new RegExp(`<${name}\\b(?:[^>]*/>|[\\s\\S]*?</${name}>)`).exec(xml ?? '')?.[0];

/** A cell of a sheet's XML. */
export const cell = (xml: string | undefined, address: string) => new RegExp(`<c r="${address}"(?:[^>]*/>|[\\s\\S]*?</c>)`).exec(xml ?? '')?.[0];

/** All matches of a pattern's first group. */
export const all = (xml: string | undefined, pattern: RegExp) => [...(xml ?? '').matchAll(pattern)].map((m) => m[1]);
