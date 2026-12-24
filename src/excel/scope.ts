// The Scope column's words (SPEC §4.7, §5.13): Cancelled and Addition, and the other words read as them.
import type { Scope } from '../engine/types';

const WORDS: Readonly<Record<string, Scope>> = {
  cancelled: 'Cancelled',
  canceled: 'Cancelled',
  cancel: 'Cancelled',
  'ยกเลิก': 'Cancelled',
  addition: 'Addition',
  added: 'Addition',
  add: 'Addition',
  additional: 'Addition',
  'add-on': 'Addition',
  addon: 'Addition',
  'เพิ่ม': 'Addition',
  'งานเพิ่ม': 'Addition',
};

/** The Scope a cell's text means: undefined when blank, 'bad' for text that is neither (kept as typed, §4.8). */
export function parseScope(text: string): Scope | undefined | 'bad' {
  const key = text.trim().replace(/\s+/g, ' ').toLowerCase();
  if (key === '') return undefined;
  return Object.hasOwn(WORDS, key) ? WORDS[key]! : 'bad'; // `constructor` is a word of every object
}
