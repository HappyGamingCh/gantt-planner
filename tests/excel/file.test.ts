import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { sampleBytes, toArrayBuffer } from '../../scripts/fixtures';
import { loadWorkbook, workbookBytes, type Workbook } from '../../src/excel/exceljs';
import { attributes, XmlPart } from '../../src/excel/file/xml';
import { readZip, unpack, writeZip } from '../../src/excel/file/zip';
import { barePlan, newTask, patched, read, sampleWorkbook, savedBytes, savedParts, taskCell, templateWith } from './helpers';
import { HOLIDAYS, RESOURCES, TASKS, TASKS_RELS, all, before, cell, element, relate } from './parts';
import { unzip, zip } from './zip';

// Workbooks as other programs and other settings of Excel write them (SPEC §4.7, §4.8).

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const LINKS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const BOOK_RELS = 'xl/_rels/workbook.xml.rels';

/** The sample with every part changed. */
async function rewritten(edit: (xml: string, name: string) => string, gone: string[] = []) {
  const files = new Map([...unzip(await sampleBytes())].filter(([name]) => !name.endsWith('/') && !gone.includes(name)).map(([name, xml]) => [name, edit(xml, name)]));
  return loadWorkbook(toArrayBuffer(zip(files)));
}
const samplePlan = async () => barePlan(read(await sampleWorkbook()).plan);
/** Tasks without its column Successors, which Save adds again. */
const withoutSuccessors = (xml: string) => xml.replace(/<c r="M\d+"(?:[^>]*\/>|[\s\S]*?<\/c>)/g, '');

describe('the zip around a workbook', () => {
  const files = new Map([['[Content_Types].xml', '<Types/>'], ['xl/งาน.xml', 'ก'.repeat(500)], ['xl/', '']]);
  const texts = async (bytes: Uint8Array) => Promise.all([...readZip(bytes)].map(async ([name, entry]) => [name, new TextDecoder().decode(await unpack(entry))]));
  const expected = [...files].filter(([name]) => !name.endsWith('/'));

  /** The same in the zip64 form, which some programs use for small files too: the numbers stand in an extra field. */
  function zip64(): Uint8Array {
    const [locals, directory]: [Buffer[], Buffer[]] = [[], []];
    let offset = 0;
    const [u16, u32, u64] = [(v: number) => Buffer.from([v & 255, v >> 8]), (v: number) => (b => (b.writeUInt32LE(v), b))(Buffer.alloc(4)), (v: number) => (b => (b.writeBigUInt64LE(BigInt(v)), b))(Buffer.alloc(8))];
    for (const [name, text] of expected) {
      const [id, content] = [Buffer.from(name), Buffer.from(text)];
      const data = deflateRawSync(content);
      const local = Buffer.concat([u32(0x04034b50), Buffer.alloc(4), u16(8), Buffer.alloc(8), u32(data.length), u32(content.length), u16(id.length), u16(0), id, data]);
      const extra = Buffer.concat([u16(0x5455), u16(1), Buffer.from([0]), u16(1), u16(24), u64(content.length), u64(data.length), u64(offset)]);
      directory.push(Buffer.concat([u32(0x02014b50), Buffer.alloc(6), u16(8), Buffer.alloc(8), u32(0xffffffff), u32(0xffffffff), u16(id.length), u16(extra.length), Buffer.alloc(10), u32(0xffffffff), id, extra]));
      locals.push(local);
      offset += local.length;
    }
    const central = Buffer.concat(directory);
    const end64 = Buffer.concat([u32(0x06064b50), u64(44), Buffer.alloc(12), u64(expected.length), u64(expected.length), u64(central.length), u64(offset)]);
    const locator = Buffer.concat([u32(0x07064b50), u32(0), u64(offset + central.length), u32(1)]);
    const end = Buffer.concat([u32(0x06054b50), Buffer.alloc(4), u16(0xffff), u16(0xffff), u32(0xffffffff), u32(0xffffffff), u16(7), Buffer.from('comment')]);
    return new Uint8Array(Buffer.concat([...locals, central, end64, locator, end]));
  }

  it('is read deflated, stored or in the zip64 form, with a comment behind it; folders are no parts', async () => {
    expect(await texts(zip(files))).toEqual(expected);
    expect(await texts(zip(files, true))).toEqual(expected);
    expect(await texts(zip64())).toEqual(expected);
  });

  it('is written so that others can read it, each entry as it was stored', async () => {
    const written = writeZip(readZip(zip(files)));
    expect([...unzip(written)]).toEqual(expected);
    expect(await texts(written)).toEqual(expected);
  });

  it('names with a backslash, as old .NET programs write them, are the parts Excel takes them for', async () => {
    expect([...readZip(zip(new Map([...files].map(([name, text]) => [name.replaceAll('/', '\\'), text])))).keys()]).toEqual(expected.map(([name]) => name));
  });

  it('anything else is refused: no workbook, a damaged or an encrypted one', async () => {
    const encrypted = zip(files);
    new DataView(encrypted.buffer).setUint16(encrypted.length - 22 - 46 - 4 + 8 - directoryRest(encrypted), 1, true);
    for (const bytes of [new Uint8Array(100), zip(new Map([['a.txt', 'a']])), encrypted, zip(files).subarray(30)]) {
      await expect(loadWorkbook(toArrayBuffer(new Uint8Array(bytes)))).rejects.toThrow();
    }
  });
  /** Bytes of the directory behind its first entry's header. */
  const directoryRest = (bytes: Uint8Array) => new DataView(bytes.buffer).getUint32(bytes.length - 10, true) - 46 - 4;
});

describe('a workbook written by another program', () => {
  /** Every element of the workbook's own kind with a prefix, as Microsoft's own library for programs writes them. */
  const prefixed = (own: string) => (xml: string, name: string) =>
    /^xl\/(?:workbook|styles|sharedStrings|comments\d|worksheets\/sheet\d)\.xml$/.test(name) ? xml.replace(/<(\/?)([A-Za-z]\w*)(?=[\s/>])/g, '<$1x:$2').replace(`xmlns="${MAIN}"`, `xmlns:x="${MAIN}"${own}`) : xml;

  it.each([['with a prefix', ''], ['with a prefix and the plain name too', ` xmlns="${MAIN}"`]])('elements %s: read, and saved as Excel writes them', async (_, own) => {
    const wb = await rewritten(prefixed(own));
    expect(barePlan(read(wb).plan)).toEqual(await samplePlan());
    const bytes = await savedBytes(wb);
    expect(barePlan(read(await loadWorkbook(toArrayBuffer(bytes))).plan)).toEqual(await samplePlan());
    expect([/<worksheet xmlns="/, /<comments xmlns="/].map((root, i) => root.test(unzip(bytes).get([TASKS, 'xl/comments2.xml'][i]!)!))).toEqual([true, true]);
  });

  it('relationships with an address from the root: read; the ones Save adds are relative, as Excel writes them', async () => {
    const wb = await rewritten(
      (xml, name) =>
        name === BOOK_RELS
          ? xml.replace(/Target="(?!\/)/g, 'Target="/xl/').replace(/<Relationship [^>]*sheet4\.xml"\/>/, '')
          : name === 'xl/workbook.xml'
            ? xml.replace(/<sheet [^>]*name="Holidays"[^>]*>/, '')
            : name === TASKS
              ? withoutSuccessors(xml).replace(/<legacyDrawing[^>]*>/, '')
              : xml,
      [HOLIDAYS, TASKS_RELS, 'xl/comments2.xml', 'xl/drawings/vmlDrawing2.vml'],
    );
    const { holidays, ...rest } = await samplePlan();
    expect(barePlan(read(wb).plan)).toEqual({ ...rest, holidays: [] });
    const saved = await savedParts(wb);
    expect(all(saved.get(BOOK_RELS), /Target="([^/][^"]*)"/g)).toEqual(['worksheets/sheet4.xml']);
    expect(all(saved.get(TASKS_RELS), /Target="([^"]*)"/g)).toEqual(['../comments1.xml', '../drawings/vmlDrawing1.vml']);
    expect(all(saved.get('xl/workbook.xml'), /<sheet [^>]*name="([^"]*)"/g)).toEqual(['Project', 'Tasks', 'Resources', 'Read Me', 'Holidays']);
  });

  it('elements with an end tag (<col …></col>): widths, links and the list of sheets are kept, also when Save adds sheets', async () => {
    const long = (xml: string) => xml.replace(/<([\w:]+)((?:[^"'>]|"[^"]*")*?)\s*\/>/g, '<$1$2></$1>');
    const wb = await rewritten((xml, name) => {
      if (name === 'xl/workbook.xml') return long(xml.replace(/<sheet [^>]*name="Holidays"[^>]*>/, ''));
      if (name === BOOK_RELS) return long(xml.replace(/<Relationship [^>]*sheet4\.xml"\/>/, ''));
      return long(name === TASKS ? before('<pageMargins', '<hyperlinks><hyperlink ref="C3" location="Resources!A1"/></hyperlinks>')(xml) : xml);
    }, [HOLIDAYS]);
    const saved = await savedParts(wb, (tasks) => [...tasks.slice(1), newTask(26)]);
    const book = saved.get('xl/workbook.xml');
    expect([all(element(saved.get(TASKS), 'cols'), /width="([\d.]+)"/g).slice(0, 4), element(saved.get(TASKS), 'hyperlinks'), all(saved.get(TASKS), /<sheetFormatPr (defaultRowHeight="\d+")/g), element(book, 'calcPr'), all(book, /<sheet [^>]*name="([^"]*)"/g)]).toEqual([
      ['6', '7', '40', '22'],
      '<hyperlinks><hyperlink ref="C2" location="Resources!A1"/></hyperlinks>',
      ['defaultRowHeight="15"'],
      '<calcPr calcId="171027" fullCalcOnLoad="1"/>',
      ['Project', 'Tasks', 'Resources', 'Read Me', 'Holidays'],
    ]);
  });

  it('an element that isn’t whole stops the save, rather than taking the file’s own away', () => {
    expect(() => new XmlPart('<worksheet><cols><col min="1"/></cols></worksheet>', []).set('cols', '<cols><col min="1"></cols>')).toThrow('Not an element: <cols>');
  });

  it('relationships and content types with a prefix (Python’s ElementTree): the lines Save adds or cuts leave them whole', async () => {
    const prefixed = (xml: string) => xml.replace(/<(\/?)(?=[A-Z])/g, '<$1ns0:').replace('xmlns=', 'xmlns:ns0=');
    const wb = await rewritten((xml, name) => {
      if (/\.rels$|^\[/.test(name)) return prefixed((name === TASKS_RELS ? relate({ rId9: ['hyperlink', 'https://example.com/permit'] })(xml) : xml).replace(/<(?:Relationship|Override) [^>]*sheet4\.xml"[^>]*>/, ''));
      if (name === TASKS) return before('<pageMargins', '<hyperlinks><hyperlink ref="C3" r:id="rId9"/></hyperlinks>')(xml);
      return name === 'xl/workbook.xml' ? xml.replace(/<sheet [^>]*name="Holidays"[^>]*>/, '') : xml;
    }, [HOLIDAYS]);
    const saved = await savedParts(wb, (tasks) => tasks.filter((t) => t.id !== 2)); // the task with the link
    const parts = [BOOK_RELS, TASKS_RELS, '[Content_Types].xml'].map((name) => saved.get(name)!);
    expect(parts.map((xml) => [xml.includes('<ns0:'), xml.includes('xmlns:ns0=')])).toEqual(Array(3).fill([false, false]));
    expect([all(parts[0], /Target="([^"]*sheet4[^"]*)"/g), all(parts[1], /Target="([^"]*)"/g), all(parts[2], /PartName="([^"]*sheet4[^"]*)"/g)]).toEqual([['worksheets/sheet4.xml'], ['../comments2.xml', '../drawings/vmlDrawing2.vml'], ['/xl/worksheets/sheet4.xml']]);
  });

  it('prefixes declared where they are used, and other ones for the boxes of notes (openpyxl, pandas): boxes travel, and what Save adds declares its own', async () => {
    const [r, vml] = [`xmlns:r="${LINKS}"`, 'urn:schemas-microsoft-com:vml'];
    const boxes =
      `<xml><ns2:shapetype xmlns:ns2="${vml}" id="_x0000_t202"><ns2:stroke joinstyle="miter"/></ns2:shapetype><ns0:shape xmlns:ns0="${vml}" id="_x0000_s1026" type="#_x0000_t202">` +
      '<ns2:ClientData xmlns:ns2="urn:schemas-microsoft-com:office:excel" ObjectType="Note"><ns2:Row>5</ns2:Row><ns2:Column>2</ns2:Column></ns2:ClientData></ns0:shape></xml>';
    const wb = await rewritten((xml, name) => {
      if (name === 'xl/workbook.xml') return xml.replace(` ${r}`, '').replace(/<sheet [^>]*name="Holidays"[^>]*>/, '').replace(/<sheet /g, `<sheet ${r} `);
      if (name === BOOK_RELS) return xml.replace(/<Relationship [^>]*sheet4\.xml"\/>/, '');
      if (name === 'xl/comments2.xml') return before('</commentList>', '<comment ref="C6" authorId="0"><text><t>Booked?</t></text></comment>')(xml);
      return name === TASKS ? withoutSuccessors(xml) : name.endsWith('.vml') ? boxes : xml;
    }, [HOLIDAYS]);
    const saved = await savedParts(wb, (tasks) => tasks.slice(1));
    expect(saved.get('xl/workbook.xml')!.match(/<sheet [^>]*>/g)!.map((tag) => [attributes(tag).name, tag.includes(r)])).toEqual(['Project', 'Tasks', 'Resources', 'Read Me', 'Holidays'].map((name) => [name, true]));
    const drawing = saved.get('xl/drawings/vmlDrawing2.vml')!;
    expect([all(drawing, /<(\w+:shape(?:type)?) /g), all(drawing, /Row>(\d+)</g)]).toEqual([['ns2:shapetype', 'ns0:shape', 'v:shape'], ['4', '0']]); // the note on Successors, which Save adds again
    expect(/<v:shape [^>]*>/.exec(drawing)![0]).toContain(`xmlns:v="${vml}"`);
  });

  it('a > as it is in the text of a rule or in the comment of a name, as Apache POI writes it', async () => {
    const { wb } = await patched({
      [TASKS]: before('</dataValidations>', '<dataValidation type="decimal" error="Enter a cost > 0" sqref="U2:U26"><formula1>0</formula1></dataValidation>'),
      'xl/workbook.xml': before('<calcPr', '<definedNames><definedName name="Costs" comment="cost > 0 only">Tasks!$U$2:$U$26</definedName></definedNames>'),
    });
    const saved = await savedParts(wb, (tasks) => [...tasks, newTask(26)]);
    expect([/<dataValidation type="decimal" error="Enter.*?<\/dataValidation>/.exec(saved.get(TASKS)!)?.[0], element(saved.get('xl/workbook.xml'), 'definedNames')]).toEqual([
      '<dataValidation type="decimal" error="Enter a cost > 0" sqref="U2:U27"><formula1>0</formula1></dataValidation>',
      '<definedNames><definedName name="Costs" comment="cost > 0 only">Tasks!$U$2:$U$27</definedName></definedNames>',
    ]);
  });

  it.each([
    ['texts in CDATA', (xml: string) => xml.replace(/(<[tv]\b[^>]*>)([^<]+)(?=<)/g, (_, tag: string, text: string) => `${tag}<![CDATA[${text.replaceAll('&amp;', '&')}]]>`)],
    ['comments between the rows', before('</sheetData>', '<!-- old: <row r="3"><c r="C3"><v>1</v></c></row> -->')],
    ['a space in the end tags', (xml: string) => xml.replace(/<\/(row|c|si|t)>/g, '</$1 >')],
  ])('%s: read, and saved', async (_, form) => {
    const wb = await rewritten((xml, name) => (name === TASKS || name === 'xl/sharedStrings.xml' ? form(xml) : xml));
    expect(barePlan(read(wb).plan)).toEqual(await samplePlan());
    const saved = await loadWorkbook(toArrayBuffer(await savedBytes(wb)));
    expect(barePlan(read(saved).plan)).toEqual(await samplePlan());
  });

  it.each([
    ['single quotes', (tag: string) => tag.replace(/="([^"']*)"/g, "='$1'")],
    ['spaces around the =', (tag: string) => tag.replace(/="/g, ' = "')],
  ])('attributes with %s: the texts are counted anew, those of a deleted task go, and notes travel, as in any other file', async (_, form) => {
    const note = '<v:shape id="_x0000_s2001" type="#_x0000_t202"><x:ClientData ObjectType="Note"><x:Anchor>3, 15, 4, 2, 5, 31, 8, 9</x:Anchor><x:Row>5</x:Row><x:Column>2</x:Column></x:ClientData></v:shape>';
    const facts = async (as: (tag: string) => string) => {
      const wb = await rewritten((xml, name) => (name.endsWith('.vml') ? before('</xml>', note)(xml) : xml.replace(/<\w[^>]*>/g, as)));
      const saved = await savedParts(wb, (tasks) => [...tasks.slice(1), { ...newTask(26), name: 'Paint' }]);
      const texts = saved.get('xl/sharedStrings.xml')!;
      return [/<sst[^>]*count/i.test(texts), all(texts, /<t[^>]*>([^<]*)/g), all(saved.get('xl/drawings/vmlDrawing2.vml'), /_s2001"[\s\S]*?<x:Row>(\d+)/g)];
    };
    const usual = await facts((tag) => tag);
    expect([usual[0], usual[2]]).toEqual([false, ['4']]);
    expect(await facts(form)).toEqual(usual);
  });

  describe('characters as Excel stores them', () => {
    const words = ['Isolate and mainte\ufffenance', 'last \uffff', 'Planned_x0020_Start', '_x000d_', 'one\r\ntwo'];

    it('ones that XML doesn’t allow, and texts that look like Excel’s codes, come back as they were, in an opened file and in a new one', async () => {
      const wb = await sampleWorkbook();
      const saved = await savedParts(wb, (tasks) => tasks.map((t, i) => ({ ...t, remarks: words[i] ?? '' })));
      expect(all(saved.get('xl/sharedStrings.xml'), /<t[^>]*>([^<]*_x[^<]*)/g)).toEqual(['Isolate and mainte_xFFFE_nance', 'last _xFFFF_', 'Planned_x005F_x0020_Start', '_x005F_x000d_', 'one_x000D_\ntwo']);
      const remarks = async (made: Workbook) => read(await loadWorkbook(toArrayBuffer(await workbookBytes(made)))).plan.tasks.slice(0, 5).map((t) => t.remarks);
      expect(read(await loadWorkbook(toArrayBuffer(zip(saved)))).plan.tasks.slice(0, 5).map((t) => t.remarks)).toEqual(words);
      expect(await remarks(templateWith(words.map((w, i) => ({ ID: i + 1, Task: 'Leak test', Remarks: w, 'Planned Duration': 1 }))))).toEqual(words);
    });

    it('the text of a formula’s result shows no code', async () => {
      const { wb } = await patched({ [TASKS]: (xml) => xml.replace(cell(xml, 'U3')!, '<c r="U3" t="str"><f>Scope!A2</f><v>Isolate Pump P-1_x000D_&#10;Drain</v></c>') });
      expect(read(wb).plan.tasks[1]!.extra.Area).toBe('Isolate Pump P-1\r\nDrain');
    });
  });

  it('a sheet named History, which Excel opens and ExcelJS refuses', async () => {
    const wb = await rewritten((xml, name) => (name === 'xl/workbook.xml' ? xml.replace('name="Read Me"', 'name="History"') : xml));
    const names = ['Project', 'Tasks', 'Resources', 'Holidays', 'History'];
    expect(barePlan(read(wb).plan)).toEqual(await samplePlan());
    expect(wb.worksheets.map((ws) => ws.name)).toEqual(names);
    expect(all((await savedParts(wb)).get('xl/workbook.xml'), /<sheet [^>]*name="([^"]*)"/g)).toEqual(names);
  });
});

describe('Excel’s own other forms', () => {
  const strict = (xml: string, name: string) => {
    let out = xml.replaceAll(MAIN, 'http://purl.oclc.org/ooxml/spreadsheetml/main').replaceAll(LINKS, 'http://purl.oclc.org/ooxml/officeDocument/relationships');
    if (name === 'xl/workbook.xml') out = out.replace('<workbook ', '<workbook conformance="strict" ');
    // Dates as text, a time of day behind them where there is one.
    if (name === TASKS || name === HOLIDAYS) {
      out = out.replace(/ s="([27])"><v>([\d.]+)<\/v>/g, (_, s: string, serial: string) => ` s="${s}" t="d"><v>${new Date((Number(serial) - 25569) * 86400000).toISOString().slice(0, serial.includes('.') ? 19 : 10)}</v>`);
    }
    return out;
  };

  it('Strict Open XML: dates are read, and what is written keeps its form; the app adds no notes, which Excel couldn’t open', async () => {
    const wb = await rewritten((xml, name) => strict(name === TASKS ? withoutSuccessors(xml) : xml, name));
    expect(barePlan(read(wb).plan)).toEqual(await samplePlan());
    const saved = await savedParts(wb, (tasks) => tasks.map((t) => (t.id === 1 ? { ...t, plannedStart: '2026-09-29' } : t)));
    for (const [name, xml] of saved) expect([name, xml.includes(MAIN) || xml.includes(LINKS)]).toEqual([name, false]);
    expect(['F2', 'J2'].map((address) => cell(saved.get(TASKS), address)?.replace(/ s="\d+"/, ''))).toEqual(['<c r="F2"><v>46294</v></c>', '<c r="J2" t="d"><v>2026-09-28</v></c>']);
    expect(cell(saved.get(TASKS), 'V1')).toBeDefined(); // Successors, added without its note
    expect(all(saved.get('xl/comments2.xml'), /<comment ref="(\w+)"/g)).toEqual(['H1', 'L1', 'M1', 'N1', 'O1', 'P1', 'Q1', 'R1']);
    const plan = await samplePlan();
    const again = read(await loadWorkbook(toArrayBuffer(zip(saved))));
    expect(barePlan(again.plan).tasks.slice(1)).toEqual(plan.tasks.slice(1));
    expect(again.plan.holidays).toEqual(plan.holidays);
  });

  it('days counted from 1904 (old Mac files), whichever way the file says it', async () => {
    for (const yes of ['1', 'true']) {
      const wb = await rewritten((xml, name) =>
        name === 'xl/workbook.xml'
          ? xml.replace(/<workbookPr[^>]*>/, `<workbookPr date1904="${yes}"/>`)
          : name === TASKS || name === HOLIDAYS || name === 'xl/worksheets/sheet1.xml'
            ? xml.replace(/( s="[237]"><v>)(\d+)/g, (_, tag: string, serial: string) => tag + (Number(serial) - 1462))
            : xml,
      );
      expect(barePlan(read(wb).plan)).toEqual(await samplePlan());
      const was = cell((await savedParts(wb)).get(TASKS), 'O2');
      expect(was).toBe(cell((await savedParts(await sampleWorkbook())).get(TASKS), 'O2')!.replace(/<v>(\d+)/, (_, v: string) => `<v>${Number(v) - 1462}`));
    }
  });

  it('a chart sheet called Resources: the plan can’t be saved in it, and the message says what to do', async () => {
    const wb = await rewritten((xml, name) => (name === BOOK_RELS ? xml.replace(/(relationships\/)worksheet(" Target="worksheets\/sheet3\.xml")/, '$1chartsheet$2') : name === RESOURCES ? '<chartsheet/>' : xml));
    expect(read(wb).plan.resources).toEqual([]);
    await expect(savedBytes(wb)).rejects.toThrow('The sheet "Resources" is a chart, so the plan can\'t be saved in it. Give it another name in Excel, then open the file again.');
  });

  it('a file without a table of texts, formats or properties gets the ones it needs', async () => {
    const texts = all(unzip(await sampleBytes()).get('xl/sharedStrings.xml'), /<si>([\s\S]*?)<\/si>/g);
    const wb = await rewritten(
      (xml, name) =>
        name.startsWith('xl/worksheets/sheet')
          ? xml.replace(/<c (r="\w+")(?: s="\d+")? t="s"><v>(\d+)<\/v>/g, (_, r: string, i: string) => `<c ${r} t="inlineStr"><is>${texts[Number(i)]}</is>`).replace(/ s(?:tyle)?="\d+"/g, '')
          : name === BOOK_RELS || name === '_rels/.rels'
            ? xml.replace(/<Relationship [^>]*(?:styles|sharedStrings|theme|core|app)\d?\.xml"\/>/g, '')
            : xml,
      ['xl/styles.xml', 'xl/sharedStrings.xml', 'xl/theme/theme1.xml', 'docProps/core.xml', 'docProps/app.xml'],
    );
    const r = read(wb);
    expect(r.plan.tasks).toHaveLength(25);
    r.plan.tasks[1] = { ...r.plan.tasks[1]!, name: 'Renamed in the app' };
    const saved = await loadWorkbook(toArrayBuffer(await savedBytes(wb, r)));
    expect([taskCell(saved, 3, 'name').value, taskCell(saved, 3, 'status').fill]).toMatchObject(['Renamed in the app', { pattern: 'solid' }]);
    expect(taskCell(saved, 3, 'forecastStart').numFmt).toBe('dd-mmm-yy');
    expect(element(unzip(await savedBytes(saved)).get('xl/styles.xml'), 'fonts')).toContain('Calibri');
  });
});
