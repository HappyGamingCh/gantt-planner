// Cell notes: a part with their texts and a drawing with their boxes (SPEC §4.8). They travel with their row.
import type { RowTo } from './follow';
import type { Sheet } from './sheet';
import { attributes, elements, isOn, withAttributes } from './xml';

const rowOf = (ref: string) => Number(/\d+$/.exec(ref)?.[0]);

/** Notes and threaded comments: each names its cell in `ref`. */
export function moveNotes(xml: string, to: RowTo, name: 'comment' | 'threadedComment'): string {
  return xml.replace(new RegExp(`<${name}\\b[^>]*?(?:/>|>[\\s\\S]*?</${name}>)`, 'g'), (note) => {
    const tag = elements(note)[0]!.tag;
    const { ref = '' } = attributes(tag);
    const row = to(rowOf(ref));
    return row === undefined ? '' : withAttributes(tag, { ref: ref.replace(/\d+$/, String(row)) }) + note.slice(tag.length);
  });
}

/** How high each row was and is, in points (a hidden one: 0). Rows count from 0, as in drawings. */
interface Heights {
  was: (row: number) => number;
  now: (row: number) => number;
}

/** The heights in the opened sheet, and in the rows it has now. */
export function heightsOf(old: Sheet, rows: readonly { n: number; tag: string }[]): Heights {
  const standard = Number(attributes(old.parts.get('sheetFormatPr')?.tag ?? '').defaultRowHeight) || 15;
  const height = (tag = '') => {
    const { hidden, ht } = attributes(tag);
    return isOn(hidden) ? 0 : Number(ht ?? standard);
  };
  const tags = new Map(rows.map((row) => [row.n, row.tag]));
  return { was: (row) => height(old.rows.get(row + 1)?.tag), now: (row) => height(tags.get(row + 1)) };
}

/**
 * Where a box ends that doesn't size with its cells, [row, offset]: it keeps its height. In the file a box is the rows it covers,
 * hidden ones too, so once they show again it would be longer. `top`: its first row before, `start`: now; `unit`: of the offset, per point.
 */
function endOf(top: number, last: number, offset: number, start: number, { was, now }: Heights, unit: number): [row: number, offset: number] {
  const rows = Array.from({ length: Math.max(0, last - top) }, (_, i) => i);
  if (rows.every((i) => was(top + i) === now(start + i))) return [start + last - top, offset];
  let left = rows.reduce((sum, i) => sum + was(top + i) * unit, offset);
  let row = start;
  while (left >= now(row) * unit) left -= now(row++) * unit;
  return [row, Math.round(left)];
}

/** Pictures and shapes stay where they are; those that don't size with the cells keep their height. */
export function keepHeights(drawing: string, heights: Heights): string {
  return drawing.replace(/<((?:\w+:)?)twoCellAnchor\b[\s\S]*?<\/\1twoCellAnchor>/g, (box) => {
    const [from, to] = [...box.matchAll(/(row>)(\d+)(?:(<\/(?:\w+:)?row>\s*<(?:\w+:)?rowOff>)(-?\d+))?/g)];
    if (!from || !to || !['oneCell', 'absolute'].includes(attributes(elements(box)[0]!.tag).editAs ?? '')) return box;
    const [, before, last, between, offset = 0] = to;
    const [row, rest] = endOf(Number(from[2]), Number(last), Number(offset), Number(from[2]), heights, 12700);
    return `${box.slice(0, to.index)}${before}${row}${between ? `${between}${rest}` : ''}${box.slice(to.index + to[0].length)}`;
  });
}

/** The boxes, whatever prefixes their program gives them: v: and x: in Excel, ns0: and so on in openpyxl. */
const BOXES = /<((?:\w+:)?)shape\b[\s\S]*?<\/\1shape>/g;

/** The boxes, whose rows count from 0. Buttons and other controls in the same drawing stay where they are. */
export function moveBoxes(vml: string, to: RowTo, heights: Heights): string {
  return vml.replace(BOXES, (box) => {
    if (!/ObjectType="Note"/.test(box)) return box;
    const from = Number(/<(?:\w+:)?Row>\s*(\d+)/.exec(box)?.[1]);
    const row = to(from + 1);
    if (row === undefined) return '';
    const down = row - 1 - from;
    return box
      .replace(/(<(?:\w+:)?Row>\s*)\d+/, `$1${from + down}`)
      .replace(/(<(?:\w+:)?Anchor>)([^<]*)/, (_, tag: string, anchor: string) => {
        const at = anchor.split(',').map(Number); // column, offset, row, offset of two corners
        const [top, last, offset] = [at[2]!, at[6]!, at[7]!];
        const start = Math.max(0, top + down); // a box that stands above its row can't leave the sheet
        const [end, rest] = /<(?:\w+:)?SizeWithCells\b/.test(box) ? endOf(top, last, offset, start, heights, 4 / 3) : [last + start - top, offset]; // there, it doesn't size with them
        return tag + at.map((v, i) => ({ 2: start, 6: end, 7: rest })[i] ?? v).join(', ');
      });
  });
}

/** Adds the notes of another part: the app's own, on the headings of columns it added. */
export function addNotes(xml: string, added: string): string {
  const author = (xml.match(/<author\b/g) ?? []).length;
  const notes = elements(added, 2)
    .filter((e) => e.name === 'comment')
    .map((e) => withAttributes(e.tag, { authorId: author }) + e.xml.slice(e.tag.length));
  return xml
    .replace(/<\/authors>|<authors\s*\/>/, (end) => `${end === '</authors>' ? '' : '<authors>'}<author>Gantt Planner</author></authors>`)
    .replace(/<\/commentList>|<commentList\s*\/>/, (end) => `${end === '</commentList>' ? '' : '<commentList>'}${notes.join('')}</commentList>`);
}

/** Adds the boxes of another drawing, numbered on from the ones there. */
export function addBoxes(vml: string, added: string): string {
  let id = Math.max(1024, ...[...vml.matchAll(/_s(\d+)"/g)].map((m) => Number(m[1])));
  const boxes = (added.match(BOXES) ?? []).map((box) => box.replace(/_s\d+"/, () => `_s${++id}"`));
  const type = /<(?:\w+:)?shapetype\b[^>]*_x0000_t202[\s\S]*?<\/(?:\w+:)?shapetype>/;
  const kind = type.test(vml) ? '' : (type.exec(added)?.[0] ?? '');
  const names = /<xml\b([^>]*)>/.exec(added)?.[1] ?? ''; // of its prefixes, which this drawing may not have
  const own = `${kind}${boxes.join('')}`.replace(/<v:shape(?:type)?\b/g, (start) => start + names);
  return vml.replace(/<\/xml>\s*$/, () => `${own}</xml>`);
}
