// The zip container of a workbook (SPEC §4.8). Save copies each part it doesn't change as it is stored, still compressed,
// so charts, pictures or settings the app doesn't know never pass through a writer that might lose them.

export interface ZipEntry {
  method: number; // 0 stored, 8 deflated
  crc: number;
  size: number; // of the content, uncompressed
  data: Uint8Array; // as stored
}

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const UNKNOWN = 0xffffffff; // the real number is in the zip64 field

/** Entries by name, in the order of the zip's directory. Throws when the bytes aren't a zip that can be read. */
export function readZip(bytes: Uint8Array): Map<string, ZipEntry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (p: number) => view.getUint16(p, true);
  const u32 = (p: number) => view.getUint32(p, true);
  const u64 = (p: number) => Number(view.getBigUint64(p, true));

  let end = bytes.length - 22;
  while (end >= 0 && u32(end) !== END) end--; // a comment may follow the end record
  if (end < 0) throw new Error('Not a zip file');
  let count = u16(end + 10);
  let p = u32(end + 16);
  // zip64: some programs write it for small files too. Its locator stands right before the end record.
  if ((count === 0xffff || p === UNKNOWN) && end >= 20 && u32(end - 20) === 0x07064b50) {
    const end64 = u64(end - 12);
    count = u64(end64 + 32);
    p = u64(end64 + 48);
  }

  const entries = new Map<string, ZipEntry>();
  for (; count > 0; count--) {
    if (u32(p) !== CENTRAL) throw new Error('Damaged zip file');
    if (u16(p + 8) & 1) throw new Error('Encrypted zip file');
    const [nameLength, extraLength, commentLength] = [u16(p + 28), u16(p + 30), u16(p + 32)];
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLength)).replaceAll('\\', '/'); // old .NET programs write xl\workbook.xml
    let [packed, size, local] = [u32(p + 20), u32(p + 24), u32(p + 42)];
    if (packed === UNKNOWN || size === UNKNOWN || local === UNKNOWN) {
      let q = p + 46 + nameLength;
      while (u16(q) !== 1) q += 4 + u16(q + 2);
      q += 4;
      if (size === UNKNOWN) [size, q] = [u64(q), q + 8];
      if (packed === UNKNOWN) [packed, q] = [u64(q), q + 8];
      if (local === UNKNOWN) local = u64(q);
    }
    if (u32(local) !== LOCAL) throw new Error('Damaged zip file');
    const start = local + 30 + u16(local + 26) + u16(local + 28);
    if (!name.endsWith('/')) entries.set(name, { method: u16(p + 10), crc: u32(p + 16), size, data: bytes.subarray(start, start + packed) });
    p += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** A zip of the entries, in their order. */
export function writeZip(entries: ReadonlyMap<string, ZipEntry>): Uint8Array<ArrayBuffer> {
  const files = [...entries].map(([name, entry]) => ({ name: new TextEncoder().encode(name), entry }));
  const total = files.reduce((sum, { name, entry }) => sum + 30 + 46 + 2 * name.length + entry.data.length, 22);
  const bytes = new Uint8Array(total);
  const view = new DataView(bytes.buffer);
  /** The fields a local header and a directory entry share, from the version needed on. */
  const header = (p: number, name: Uint8Array, entry: ZipEntry) => {
    view.setUint16(p, 20, true); // version needed to read it
    view.setUint16(p + 2, 0x0800, true); // names are UTF-8
    view.setUint16(p + 4, entry.method, true);
    view.setUint16(p + 8, 0x21, true); // 1 January 1980, as Excel writes
    view.setUint32(p + 10, entry.crc, true);
    view.setUint32(p + 14, entry.data.length, true);
    view.setUint32(p + 18, entry.size, true);
    view.setUint16(p + 22, name.length, true);
  };
  let p = 0;
  const locals: number[] = [];
  for (const { name, entry } of files) {
    locals.push(p);
    view.setUint32(p, LOCAL, true);
    header(p + 4, name, entry);
    bytes.set(name, p + 30);
    bytes.set(entry.data, p + 30 + name.length);
    p += 30 + name.length + entry.data.length;
  }
  const directory = p;
  files.forEach(({ name, entry }, i) => {
    view.setUint32(p, CENTRAL, true);
    view.setUint16(p + 4, 20, true); // version made by
    header(p + 6, name, entry);
    view.setUint32(p + 42, locals[i]!, true);
    bytes.set(name, p + 46);
    p += 46 + name.length;
  });
  view.setUint32(p, END, true);
  view.setUint16(p + 8, files.length, true);
  view.setUint16(p + 10, files.length, true);
  view.setUint32(p + 12, p - directory, true);
  view.setUint32(p + 16, directory, true);
  return bytes;
}

/** An entry's content. */
export async function unpack(entry: ZipEntry): Promise<Uint8Array> {
  if (entry.method === 0) return entry.data;
  if (entry.method !== 8) throw new Error(`Unknown zip method ${entry.method}`);
  return through(entry.data, new DecompressionStream('deflate-raw'));
}

/** An entry holding `content`. */
export async function pack(content: Uint8Array): Promise<ZipEntry> {
  return { method: 8, crc: crc32(content), size: content.length, data: await through(content, new CompressionStream('deflate-raw')) };
}

/** An entry that isn't compressed: for a zip that is only handed to a reader. */
export const stored = (content: Uint8Array): ZipEntry => ({ method: 0, crc: crc32(content), size: content.length, data: content });

async function through(data: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const source = new Blob([data as Uint8Array<ArrayBuffer>]).stream();
  return new Uint8Array(await new Response(source.pipeThrough(stream)).arrayBuffer());
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
