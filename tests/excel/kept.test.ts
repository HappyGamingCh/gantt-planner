import { describe, expect, it } from 'vitest';
import { sampleBytes, toArrayBuffer } from '../../scripts/fixtures';
import { RESOURCE_PALETTE } from '../../src/config';
import type { Plan, Project, Task } from '../../src/engine/types';
import { loadWorkbook, type Workbook } from '../../src/excel/exceljs';
import { newTask, patched, read, savedBytes, savedParts } from './helpers';
import { HOLIDAYS, README, RESOURCES, TASKS, TASKS_RELS, all, before, cell, element, relate } from './parts';
import { packed, patchZip, unzip, zip } from './zip';

/** The number of a cell format that a test adds to the sample's list. */
const OWN = Number(/<cellXfs count="(\d+)"/.exec(unzip(await sampleBytes()).get('xl/styles.xml')!)![1]);
const withFormat = (xf: string) => (xml: string) => xml.replace('</cellXfs>', `${xf}</cellXfs>`);

describe('Save changes the plan’s own sheets only — SPEC §4.8', () => {
  it('every other part of the file is byte for byte what it was, still compressed as it was', async () => {
    const added = ['xl/charts/chart1.xml', 'xl/drawings/drawing1.xml', 'xl/media/image1.svg', 'xl/pivotTables/pivotTable1.xml', 'xl/printerSettings/printerSettings1.bin', 'customXml/item1.xml', 'docProps/custom.xml', 'xl/persons/person.xml'];
    const bytes = patchZip(await sampleBytes(), {
      ...Object.fromEntries(added.map((name) => [name, () => `<any part="${name}"/>`])),
      // Everything ExcelJS loses or damages on a sheet it writes again: a link on a number and on part of a document, a
      // note's drawing, a rule that looks at its own row, rules with limits in cells, a blank coloured row, a hidden one.
      [README]: (xml) =>
        xml
          .replace('</sheetData>', '<row r="40" spans="1:1" s="1" customFormat="1" hidden="1"/></sheetData>')
          .replace(
            '<pageMargins',
            '<conditionalFormatting sqref="B2:B40"><cfRule type="dataBar" priority="1"><dataBar><cfvo type="formula" val="$C$1"/><cfvo type="max"/><color rgb="FF638EC6"/></dataBar></cfRule></conditionalFormatting>' +
              '<dataValidations count="1"><dataValidation type="list" sqref="B2:B30"><formula1>INDIRECT($A2)</formula1></dataValidation></dataValidations>' +
              '<hyperlinks><hyperlink ref="A2" location="\'Tasks\'!A1" tooltip="Go"/></hyperlinks><pageMargins',
          ),
    });
    const wb = await loadWorkbook(toArrayBuffer(bytes));
    const r = read(wb);
    r.plan.tasks = [newTask(26), ...r.plan.tasks.slice(1).reverse()];
    const [was, now] = [packed(bytes), packed(await savedBytes(wb, r))];
    const parts = [...was.keys()].filter((name) => !name.endsWith('/')); // a zip may list its folders too
    expect([...now.keys()]).toEqual(parts);
    const changed = parts.filter((name) => !was.get(name)!.data.equals(now.get(name)!.data));
    expect(changed.sort()).toEqual(['xl/sharedStrings.xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml', TASKS, RESOURCES, HOLIDAYS]);
  });

  it('on Tasks everything but the rows and what follows them: protection, rules, page, drawings, sparklines', async () => {
    const parts = {
      sheetPr: '<sheetPr codeName="Plan"><tabColor rgb="FF2563EB"/><pageSetUpPr fitToPage="1"/></sheetPr>',
      sheetProtection: '<sheetProtection sheet="1" objects="1" formatCells="0"/>',
      conditionalFormatting:
        '<conditionalFormatting sqref="I2:I26"><cfRule type="dataBar" priority="2"><dataBar><cfvo type="num" val="$W$1"/><cfvo type="formula" val="MAX($I$2,100)"/><color rgb="FF63C384"/></dataBar>' +
        '<extLst><ext uri="{B025F937-C7B1-47D3-B67F-A62EFF666E3E}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:id>{0E1B}</x14:id></ext></extLst></cfRule></conditionalFormatting>',
      printOptions: '<printOptions horizontalCentered="1" gridLines="1"/>',
      headerFooter: '<headerFooter differentFirst="1"><oddHeader>&amp;L&amp;"Calibri,Bold"Plan&amp;R&amp;D</oddHeader></headerFooter>',
      rowBreaks: '<rowBreaks count="1" manualBreakCount="1"><brk id="13" max="16383" man="1"/></rowBreaks>',
      ignoredErrors: '<ignoredErrors><ignoredError sqref="E5" numberStoredAsText="1"/></ignoredErrors>',
      drawing: '<drawing r:id="rId7"/>',
      extLst:
        '<extLst><ext uri="{05C60535-1F16-4fd2-B633-F4F36F0B64E0}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:sparklineGroups xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main">' +
        '<x14:sparklineGroup><x14:sparklines><x14:sparkline><xm:f>Tasks!G2:I2</xm:f><xm:sqref>W2</xm:sqref></x14:sparkline></x14:sparklines></x14:sparklineGroup></x14:sparklineGroups></ext></extLst>',
    };
    const { file, wb } = await patched({
      [TASKS]: (xml) =>
        xml
          .replace('<dimension', `${parts.sheetPr}<dimension`)
          .replace('<autoFilter', `${parts.sheetProtection}<autoFilter`)
          .replace('<dataValidations', `${parts.conditionalFormatting}<dataValidations`)
          .replace('<pageMargins', `${parts.printOptions}<pageMargins`)
          .replace('<legacyDrawing', `${parts.headerFooter}${parts.rowBreaks}${parts.ignoredErrors}${parts.drawing}<legacyDrawing`)
          .replace('</worksheet>', `${parts.extLst}</worksheet>`),
    });
    const now = (await savedParts(wb)).get(TASKS);
    for (const xml of Object.values(parts)) expect(now).toContain(xml);
    for (const name of ['sheetViews', 'sheetFormatPr', 'cols', 'dataValidations', 'autoFilter', 'pageMargins', 'pageSetup', 'legacyDrawing']) {
      expect(element(now, name)?.replace(/ outlineLevelRow="0"/, '')).toBe(element(file.get(TASKS), name)?.replace(/ outlineLevelRow="0"/, ''));
    }
  });

  it('the workbook: names of any kind, protection, links to other files, views, calculation settings', async () => {
    const kept = {
      workbookProtection: '<workbookProtection lockStructure="1"/>',
      externalReferences: '<externalReferences><externalReference r:id="rId20"/></externalReferences>',
      definedNames:
        '<definedNames><definedName name="Crew">OFFSET(Resources!$A$2,0,0,COUNTA(Resources!$A:$A)-1,1)</definedName><definedName name="Rate">[1]Rates!$A$1:$A$9</definedName><definedName name="Vat">0.07</definedName></definedNames>',
      customWorkbookViews: '<customWorkbookViews><customWorkbookView name="Mine" guid="{0A}" windowWidth="1" windowHeight="1" activeSheetId="2"/></customWorkbookViews>',
    };
    const { wb } = await patched({
      'xl/workbook.xml': (xml) =>
        xml
          .replace('<bookViews', `${kept.workbookProtection}<bookViews`)
          .replace('<calcPr calcId="171027"/>', `${kept.externalReferences}${kept.definedNames}<calcPr calcId="171027" calcMode="manual" iterate="1"/>${kept.customWorkbookViews}`),
    });
    const now = (await savedParts(wb)).get('xl/workbook.xml');
    for (const [name, xml] of Object.entries(kept)) expect(element(now, name)).toBe(xml);
    expect(element(now, 'calcPr')).toBe('<calcPr calcId="171027" calcMode="manual" iterate="1" fullCalcOnLoad="1"/>');
  });

  it('the list of formats: those of the file stay as they are, the app’s new ones come after them', async () => {
    const list = (xml: string | undefined, name: string) => element(xml, name)?.replace(/^<[^>]*>|<\/\w+>$/g, '') ?? '';
    const { file, wb } = await patched({
      'xl/styles.xml': (xml) =>
        xml
          .replace(/<numFmts count="\d+">/, '$&<numFmt numFmtId="170" formatCode="dd\\/mm\\/yyyy"/><numFmt numFmtId="171" formatCode="0\\d"/><numFmt numFmtId="172" formatCode="0\\%"/>')
          .replace('</cellXfs>', '<xf numFmtId="171" fontId="0" fillId="0" borderId="0" xfId="0" quotePrefix="1" applyNumberFormat="1"/></cellXfs>'),
      [TASKS]: (xml) => xml.replace('<c r="G4"', `<c r="G4" s="${OWN}"`), // a Planned Duration shown as "3d"
    });
    const saved = await savedParts(wb, (tasks) => [...tasks, newTask(26)]);
    for (const name of ['numFmts', 'fonts', 'fills', 'borders', 'cellStyleXfs', 'cellXfs', 'cellStyles', 'dxfs']) {
      expect(list(saved.get('xl/styles.xml'), name).startsWith(list(file.get('xl/styles.xml'), name))).toBe(true);
    }
    expect(cell(saved.get(TASKS), 'G4')).toBe(cell(file.get(TASKS), 'G4'));
  });
});

describe('the rows of the plan’s sheets — SPEC §4.8', () => {
  it('a cell the app didn’t change is written as it was, whatever it holds: links, text runs, numbers under a link', async () => {
    const { file, wb } = await patched({
      [TASKS]: (xml) =>
        xml
          .replace(cell(xml, 'S3') ?? /$^/, '')
          .replace(/(<c r="R3"[\s\S]*?<\/c>)/, '$1<c r="S3" t="inlineStr"><is><r><rPr><b/><color rgb="FFFF0000"/></rPr><t>Night</t></r><r><t xml:space="preserve"> shift</t></r></is></c>')
          .replace(/<c r="U3"[\s\S]*?<\/c>/, '<c r="U3"><v>4500012345</v></c>')
          .replace(/<c r="U4"[\s\S]*?<\/c>/, '<c r="U4" t="b"><v>1</v></c>')
          .replace(/<c r="U5"[\s\S]*?<\/c>/, '<c r="U5" s="2"><v>46300</v></c>')
          .replace('<pageMargins', '<hyperlinks><hyperlink ref="U3" r:id="rId8" display="4500012345" tooltip="Open the order"/><hyperlink ref="F3" location="Resources!A1"/><hyperlink ref="S3" r:id="rId9"/></hyperlinks><pageMargins'),
      [TASKS_RELS]: relate({ rId8: ['hyperlink', 'https://example.com/order#item-2'], rId9: ['hyperlink', 'https://example.com/night'] }),
    });
    const saved = await savedParts(wb);
    for (const address of ['S3', 'U3', 'U4', 'U5', 'F3']) expect(cell(saved.get(TASKS), address)).toBe(cell(file.get(TASKS), address));
    expect(element(saved.get(TASKS), 'hyperlinks')).toBe(element(file.get(TASKS), 'hyperlinks'));
    expect(saved.get(TASKS_RELS)).toBe(file.get(TASKS_RELS));
  });

  it('heights stay as Excel chose them, so rows still grow with their text; a cell without a format gets none', async () => {
    const { wb } = await patched({
      [TASKS]: (xml) => xml.replace(/<sheetFormatPr[^>]*>/, '<sheetFormatPr defaultRowHeight="14.4"/>').replace('<row r="3" ', '<row r="3" ht="28.8" ').replace('<row r="4" ', '<row r="4" ht="40" customHeight="1" '),
      [RESOURCES]: (xml) => xml.replace(/<sheetFormatPr[^>]*>/, '<sheetFormatPr defaultRowHeight="14.4"/>'),
    });
    const saved = await savedParts(wb, (tasks) => tasks.slice(1)); // row 2 goes, the others move up
    const heights = [...saved.get(TASKS)!.matchAll(/<row [^>]*>/g)].map(([row]) => ['r', 'ht', 'customHeight'].map((name) => new RegExp(` ${name}="([\\d.]+)"`).exec(row)?.[1]));
    expect(heights.filter(([, ht]) => ht)).toEqual([['1', '30', '1'], ['2', '28.8', undefined], ['3', '40', '1']]);
    for (const sheet of [TASKS, RESOURCES]) expect(element(saved.get(sheet), 'sheetFormatPr')).toBe('<sheetFormatPr defaultRowHeight="14.4"/>');
    expect(saved.get(RESOURCES)).not.toMatch(/<row [^>]*\bht=/);
    expect(cell(saved.get(RESOURCES), 'A2')).toMatch(/^<c r="A2" t="s">/); // the workbook's normal font, not one of the app's
  });

  it('a coloured row travels with its task as a whole, and a blank row of another sheet keeps its colour', async () => {
    const { wb } = await patched({
      'xl/styles.xml': withFormat('<xf numFmtId="0" fontId="0" fillId="2" borderId="0" xfId="0" applyFill="1"/>'),
      // Row 5 coloured by its number: cells Excel didn't need have no element of their own.
      [TASKS]: (xml) =>
        xml.replace(/<row r="5" [\s\S]*?<\/row>/, (row) =>
          row
            .replace('<row r="5"', `<row r="5" s="${OWN}" customFormat="1"`)
            .replace(/<c r="[A-Z]+5"(?: s="\d+")?\/>/g, '')
            .replace(/(<c r="[A-Z]+5")(?: s="\d+")?/g, `$1 s="${OWN}"`),
        ),
      [RESOURCES]: (xml) => xml.replace('</sheetData>', `<row r="14" s="${OWN}" customFormat="1"/></sheetData>`),
    });
    const saved = await savedParts(wb, (tasks) => [tasks[3]!, ...tasks.filter((_, i) => i !== 3)]);
    const row = /<row r="2" [\s\S]*?<\/row>/.exec(saved.get(TASKS)!)![0];
    expect(row).toContain(`<row r="2" s="${OWN}" customFormat="1"`);
    const styles = [...row.matchAll(/<c r="([A-Z]+)2"(?: s="(\d+)")?/g)].map((m) => [m[1], m[2]]);
    const xfs = [...element(saved.get('xl/styles.xml'), 'cellXfs')!.matchAll(/<xf [^>]*>/g)].map((m) => m[0]);
    expect(styles.filter(([c, s]) => c !== 'N' && !/fillId="2"/.test(xfs[Number(s)]!))).toEqual([]); // the Status cell is the app's
    expect(saved.get(RESOURCES)).toContain(`<row r="14" s="${OWN}" customFormat="1"></row>`);
  });

  it('a blank cell without a format keeps none in a coloured row (No Fill in Excel); one the app fills takes the row’s', async () => {
    const { wb } = await patched({
      'xl/styles.xml': withFormat('<xf numFmtId="0" fontId="0" fillId="2" borderId="0" xfId="0" applyFill="1"/>'),
      [TASKS]: (xml) =>
        xml
          .replace(/<row r="5" [\s\S]*?<\/row>/, (row) => row.replace('<row r="5"', `<row r="5" s="${OWN}" customFormat="1"`).replace(/<c r="[SU]5"(?:[^>]*\/>|[\s\S]*?<\/c>)/g, '').replace('</row>', '<c r="S5"/><c r="U5"/></row>'))
          .replace('<autoFilter', '<mergeCells count="1"><mergeCell ref="U4:U5"/></mergeCells><autoFilter'), // Area, for two tasks
    });
    const tag = (parts: Map<string, string>, address: string) => /^<c [^>]*>/.exec(cell(parts.get(TASKS), address)!)![0];
    const saved = await savedParts(wb);
    const filled = await savedParts(wb, (tasks) => tasks.map((t) => (t.id === 4 ? { ...t, remarks: 'Checked' } : t)));
    // Remarks left blank, Area (each row of a merge has its value), Remarks typed in the app.
    expect([tag(saved, 'S5'), tag(saved, 'U5'), tag(filled, 'S5')]).toEqual(['<c r="S5">', `<c r="U5" s="${OWN}" t="s">`, `<c r="S5" s="${OWN}" t="s">`]);
  });

  it('a major task in a workbook whose normal font has a colour and italics: bold is added, nothing goes', async () => {
    const { wb } = await patched({ 'xl/styles.xml': (xml) => xml.replace(/<font>[\s\S]*?<\/font>/, '<font><i/><sz val="11"/><color rgb="FF1F4E79"/><name val="Calibri"/><family val="2"/></font>') });
    const saved = await savedParts(wb, (tasks) => tasks.map((t) => (t.id === 3 ? { ...t, level: 2 } : t))); // task 2 is one now
    const xf = element(saved.get('xl/styles.xml'), 'cellXfs')!.match(/<xf\b[^>]*>/g)![Number(/ s="(\d+)"/.exec(cell(saved.get(TASKS), 'C3')!)![1])]!;
    const font = element(saved.get('xl/styles.xml'), 'fonts')!.match(/<font>[\s\S]*?<\/font>/g)![Number(/fontId="(\d+)"/.exec(xf)![1])];
    expect(font).toBe('<font><b/><i/><sz val="11"/><color rgb="FF1F4E79"/><name val="Calibri"/><family val="2"/></font>');
  });

  it('a column the app adds shows where the unused columns right of the list are hidden, by hand or in a closed group', async () => {
    for (const hidden of ['width="0" hidden="1" customWidth="1"', 'width="16" hidden="1" outlineLevel="1"']) {
      const { wb } = await patched({ [TASKS]: (xml) => xml.replace('</cols>', `<col min="22" max="16384" ${hidden}/></cols>`) });
      const saved = await savedParts(wb, (tasks) => tasks.map((t) => (t.id === 3 ? { ...t, extra: { ...t.extra, Crane: 'C-1' } } : t)));
      expect(element(saved.get(TASKS), 'cols')).toMatch(new RegExp(`<col min="22" max="22" width="16"(?: customWidth="1")?/><col min="23" max="16384" ${hidden}/></cols>$`));
    }
  });

  it('text beside the list is there once after its task was deleted, saved and brought back by Undo', async () => {
    const { file, wb } = await patched({ [TASKS]: (xml) => xml.replace(/(<row r="6"[\s\S]*?)<\/row>/, '$1<c r="W6" t="inlineStr"><is><t>ask the stores</t></is></c></row>') });
    await savedParts(wb, (tasks) => tasks.filter((t) => t.id !== 5));
    const saved = await savedParts(wb);
    expect(['V1', 'V6', 'W1', 'W6'].map((address) => cell(saved.get(TASKS), address))).toEqual([undefined, undefined, undefined, cell(file.get(TASKS), 'W6')]);
  });

  it('an array formula that reaches below the tasks makes none there: Save, which writes its values, empties the rest', async () => {
    const cells = (column: string, first: string, value: (n: number) => string, last = 40) =>
      (xml: string) =>
        Array.from({ length: last - 1 }, (_, i) => i + 2).reduce((x, n) => {
          const added = `<c r="${column}${n}">${n === 2 ? `<f t="array" ref="${column}2:${column}${last}">${first}</f>` : ''}<v>${value(n)}</v></c>`;
          return x.includes(`<row r="${n}"`) ? x.replace(new RegExp(`(<row r="${n}"[\\s\\S]*?)</row>`), (_, row: string) => `${row}${added}</row>`) : x.replace('</sheetData>', `<row r="${n}">${added}</row></sheetData>`);
        }, xml);
    // Manhours: 0 where there is no task. Rank: a number in every row.
    const { wb } = await patched({ [TASKS]: (xml) => cells('W', 'SEQUENCE(39)', (n) => String(n - 1))(cells('V', 'G2:G40*8', (n) => (n < 27 ? String((n % 3) * 8) : '0'))(xml)) });
    const values = (tasks: Task[]) => tasks.map((t) => [t.extra['Column V'], t.extra['Column W']]);
    const first = read(wb).plan.tasks;
    const saved = await savedParts(wb, (tasks) => [...tasks, newTask(26)]);
    const again = read((await patched({}, zip(saved))).wb).plan.tasks;
    expect([first.length, again.length, values(first)[1], values(again.slice(0, 25))]).toEqual([25, 26, [0, 2], values(first)]);
    expect(['V26', 'W26', 'V28', 'W28', 'W40'].map((address) => cell(saved.get(TASKS), address))).toEqual(['<c r="V26"><v>16</v></c>', '<c r="W26"><v>25</v></c>', '<c r="V28"></c>', '<c r="W28"></c>', '<c r="W40"></c>']);
    expect(saved.get(TASKS)).not.toMatch(/<f[ >]/);
  });

  it('a total in merged cells below the tasks: tasks that take its rows split the merge, and it is back with it after an Undo', async () => {
    const merges = '<mergeCells count="1"><mergeCell ref="P30:R31"/></mergeCells>';
    const { file, wb } = await patched({
      [TASKS]: (xml) => before('</sheetData>', '<row r="30"><c r="P30"><f>SUM(P2:P26)</f><v>0</v></c><c r="Q30"><v>7</v></c></row>')(xml).replace('<autoFilter', `${merges}<autoFilter`),
    });
    const more = await savedParts(wb, (tasks) => [...tasks, ...Array.from({ length: 10 }, (_, i) => newTask(60 + i))]);
    expect(element(more.get(TASKS), 'mergeCells')).toBeUndefined();
    const back = (await savedParts(wb)).get(TASKS)!;
    expect(element(back, 'mergeCells')).toBe(merges);
    expect(['P30', 'Q30'].map((address) => cell(back, address))).toEqual(['P30', 'Q30'].map((address) => cell(file.get(TASKS), address))); // what the merge hides, too
  });

  it('the stated size of a sheet stays: LibreOffice ends each one with its last row, which it doesn’t count; Excel counts a coloured one', async () => {
    const size = async (row: string, stated: string) => {
      const { wb } = await patched({ [TASKS]: (xml) => before('</sheetData>', row)(xml).replace(/<dimension[^>]*>/, `<dimension ref="${stated}"/>`) });
      return element((await savedParts(wb)).get(TASKS), 'dimension');
    };
    expect(await size('<row r="1048576" customFormat="false" ht="12.8" hidden="false"/>', 'A1:U26')).toBe('<dimension ref="A1:U26"/>');
    expect(await size('<row r="30" s="1" customFormat="1"/>', 'A1:U30')).toBe('<dimension ref="A1:U30"/>');
  });
});

describe('Project, Resources and Holidays — SPEC §4.8', () => {
  /** The sample with these rows below the headings of a sheet; `s="2"` is its date format. */
  const withRows = (sheet: string, ...rows: string[]) =>
    patched({ [sheet]: (xml) => xml.replace(/<row r="2"[\s\S]*<\/sheetData>/, `${rows.map((cells, i) => `<row r="${i + 2}">${cells}</row>`).join('')}</sheetData>`) });
  const text = (address: string, value: string) => `<c r="${address}" t="inlineStr"><is><t>${value}</t></is></c>`;
  const savedWith = async (wb: Workbook, change: (plan: Plan) => Partial<Plan>) => {
    const r = read(wb);
    return unzip(await savedBytes(wb, { ...r, plan: { ...r.plan, ...change(r.plan) } }));
  };

  it('a merge over two values of Project is parted once they differ, each keeping what it showed; one that shows the value, or is only wide, stays', async () => {
    const PROJECT = 'xl/worksheets/sheet1.xml';
    const merged = async (ranges: string[], change: Partial<Project> = {}) => {
      const { wb } = await patched({ [PROJECT]: (xml) => xml.replace('</sheetData>', `</sheetData><mergeCells>${ranges.map((ref) => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>`) });
      const saved = await savedWith(wb, (plan) => ({ project: { ...plan.project, ...change } }));
      const { owner, projectStart, statusDate, mode } = read((await patched({}, zip(saved))).wb).plan.project;
      return [all(element(saved.get(PROJECT), 'mergeCells'), /ref="([^"]*)"/g).join(' '), owner, projectStart, statusDate, mode];
    };
    // Rows 2–6 of the sample: Project Name, Owner, Project Start, Status Date, Mode.
    expect(await merged(['B4:B5'])).toEqual(['B4:B5', 'Sunisa R.', '2026-09-28', '2026-09-28', 'Track']);
    expect(await merged(['B4:B5'], { statusDate: '2026-10-09' })).toEqual(['', 'Sunisa R.', '2026-09-28', '2026-10-09', 'Track']);
    expect(await merged(['B2:B3', 'B8:D8'], { owner: 'Crew A' })).toEqual(['B8:D8', 'Crew A', '2026-09-28', '2026-09-30', 'Track']);
    expect(await merged(['B5:B6'])).toEqual(['', 'Sunisa R.', '2026-09-28', '2026-09-30', 'Plan']);
  });

  it('a resource whose removal was saved, then undone, keeps its row when a new name comes with it', async () => {
    const { file, wb } = await withRows(RESOURCES, text('A2', 'ACME'), text('A3', 'Electrician') + text('B3', 'Person') + text('C3', '#0F766E'));
    const { resources } = read(wb).plan;
    await savedWith(wb, () => ({ resources: resources.slice(0, 1), tasks: [] }));
    const saved = await savedWith(wb, () => ({ resources, tasks: [{ ...newTask(1), assigned: ['Crew N'] }] }));
    expect(['A3', 'B3', 'C3'].map((a) => cell(saved.get(RESOURCES), a))).toEqual(['A3', 'B3', 'C3'].map((a) => cell(file.get(RESOURCES), a)));
    expect(read((await patched({}, zip(saved))).wb).plan.resources.map((res) => res.name)).toEqual(['ACME', 'Electrician', 'Crew N']);
  });

  it('a resource added without a color has the one the app shows, save after save, also once a color it was given is undone', async () => {
    const { wb } = await withRows(RESOURCES, text('A2', 'ACME'));
    const colors: (string | undefined)[] = [];
    for (const color of [undefined, undefined, '#112233', undefined]) {
      const saved = await savedWith(wb, () => ({ resources: [{ name: 'ACME' }, { name: 'Spare crew', color }], tasks: [] }));
      colors.push(read((await patched({}, zip(saved))).wb).plan.resources[1]!.color);
    }
    expect(colors).toEqual([RESOURCE_PALETTE[1], RESOURCE_PALETTE[1], '#112233', RESOURCE_PALETTE[1]]);
  });

  it('a new holiday gets a date format of its own; a number with the format its cell had stays a number', async () => {
    const { file, wb } = await withRows(HOLIDAYS, `<c r="A2" s="2"><v>46310</v></c>${text('B2', 'Songkran')}<c r="D2" s="14"><v>2000</v></c>`, '<c r="A3" s="14"/>');
    const saved = await savedWith(wb, (plan) => ({ holidays: [...plan.holidays, { date: '2026-12-31', description: 'New Year’s Eve' }] }));
    expect(cell(saved.get(HOLIDAYS), 'D2')).toBe('<c r="D2" s="14"><v>2000</v></c>');
    const formats = (parts: Map<string, string>) => element(parts.get('xl/styles.xml'), 'cellXfs')!.match(/<xf\b(?:[^>]*\/>|[\s\S]*?<\/xf>)/g)!;
    expect(formats(saved).slice(0, OWN)).toEqual(formats(file));
    const [, s, day] = /s="(\d+)"><v>(\d+)/.exec(cell(saved.get(HOLIDAYS), 'A3')!)!;
    expect([formats(saved)[Number(s)], day]).toEqual([formats(file)[14]!.replace('numFmtId="0"', 'numFmtId="164"').replace(/^(<xf [^>]*?)>/, '$1 applyNumberFormat="1">'), '46387']);
  });

  it('a removed resource or holiday beside a formula that was filled down: the rows below keep theirs', async () => {
    const shared = (address: string, si: string, result: number) => `<c r="${address}"><f t="shared"${si} si="0">${si ? 'LEN(A2)' : ''}</f><v>${result}</v></c>`;
    const { wb } = await withRows(
      RESOURCES,
      `${text('A2', 'Spare crew')}${shared('E2', ' ref="E2:E4"', 10)}`,
      `${text('A3', 'NDT')}${shared('E3', '', 3)}`,
      `${text('A4', 'ValveCo')}${shared('E4', '', 7)}`,
    );
    const saved = await savedWith(wb, (plan) => ({ resources: plan.resources.slice(1) }));
    expect(cell(saved.get(RESOURCES), 'A2')).toBe('<c r="A2"></c>');
    expect(['E2', 'E3', 'E4'].map((a) => cell(saved.get(RESOURCES), a))).toEqual([shared('E2', ' ref="E2:E4"', 10), shared('E3', '', 3), shared('E4', '', 7)]);
  });

  it('a holiday taken out of a chain of dates (=A2+1): the dates after it become dates of their own', async () => {
    const next = (row: number, day: number) => `<c r="A${row}" s="2"><f>A${row - 1}+1</f><v>${day}</v></c>`;
    const { wb } = await withRows(HOLIDAYS, `<c r="A2" s="2"><v>46320</v></c>`, next(3, 46321), next(4, 46322));
    const saved = await savedWith(wb, (plan) => ({ holidays: plan.holidays.filter((h) => h.date !== '2026-10-25') }));
    expect(['A2', 'A3', 'A4'].map((a) => cell(saved.get(HOLIDAYS), a))).toEqual(['<c r="A2" s="2"></c>', '<c r="A3" s="2"><v>46321</v></c>', '<c r="A4" s="2"><v>46322</v></c>']);
  });
});
