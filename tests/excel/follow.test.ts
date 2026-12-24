import { describe, expect, it } from 'vitest';
import type { Task } from '../../src/engine/types';
import { newTask, patched, read, savedParts } from './helpers';
import { README, TASKS, TASKS_RELS, all, before, cell, element, relate } from './parts';

// What points at the rows of Tasks follows them on Save, as in Excel when rows are inserted, deleted or moved (SPEC §4.8).
// The sample has 25 tasks: rows 2–26, columns A–U.

const more = (tasks: Task[]) => [...tasks.slice(0, 5), newTask(26), newTask(27), newTask(28), ...tasks.slice(5)]; // rows 2–29
const fewer = (tasks: Task[]) => tasks.slice(8); // rows 2–18
const withoutTasks = (xml: string) => xml.replace(/<row r="2"[\s\S]*<\/sheetData>/, '</sheetData>');

describe('ranges over all the rows — SPEC §4.8', () => {
  const X14 = 'xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"';
  const range = (name: string, text: string, attributes = '') => `<definedName name="${name}"${attributes}>${text}</definedName>`;
  const open = () =>
    patched({
      'xl/workbook.xml': before(
        '<calcPr',
        `<definedNames>${range('_xlnm._FilterDatabase', 'Tasks!$A$1:$U$26', ' localSheetId="1" hidden="1"')}${range('_xlnm.Print_Area', "'Tasks'!$A$1:$U$26", ' localSheetId="1"')}` +
          `${range('All', '&apos;Tasks&apos;!$A$2:$U$26')}${range('Crew', 'Resources!$A$2:$A$10')}${range('Some', 'Tasks!$A$5:$A$9')}${range('Other', '[1]Tasks!$A$2:$A$26')}</definedNames>`,
      ),
      [TASKS]: (xml) =>
        xml
          .replace('<autoFilter ref="A1:U1"/>', '<protectedRanges><protectedRange sqref="C2:K26" name="Inputs"/></protectedRanges><autoFilter ref="A1:U26"/>')
          .replace(
            '<dataValidations count="8">',
            '<conditionalFormatting sqref="A2:A26 C2:C26 D5:D9"><cfRule type="expression" priority="1"><formula>COUNTIF($A$2:$A$26,A2)&gt;1</formula></cfRule></conditionalFormatting>' +
              '<dataValidations count="9"><dataValidation type="list" sqref="D2:D26"><formula1>Resources!$A$2:$A$10</formula1></dataValidation>',
          )
          .replace(
            '</worksheet>',
            `<extLst><ext ${X14}><x14:conditionalFormattings><x14:conditionalFormatting xmlns:xm="m"><x14:cfRule type="expression"><xm:f>ISNUMBER(MATCH(D2,Resources!$A$2:$A$10,0))</xm:f></x14:cfRule><xm:sqref>D2:D26</xm:sqref></x14:conditionalFormatting></x14:conditionalFormattings></ext></extLst></worksheet>`,
          ),
      [README]: before(
        '</sheetData>',
        ['SUM(Tasks!G2:G26)', "SUM('Tasks'!$G$2:$G$26)*COUNTA(Resources!A2:A10)", 'Tasks!C14', 'SUM(Tasks!G5:G9)', 'INDIRECT(&quot;Tasks!A2:A26&quot;)', 'SUM(Tasks!G:G)', 'SUM([1]Tasks!A2:A26,G2:G26)']
          .map((f, i) => `<row r="${i + 40}"><c r="F${i + 40}"><f>${f}</f><v>1</v></c></row>`)
          .join(''),
      ),
      'xl/charts/chart1.xml': () => '<c:chartSpace xmlns:c="c"><c:f>(Tasks!$C$2:$C$26,Tasks!$G$2:$G$26)</c:f><c:f>Tasks!$G$1</c:f></c:chartSpace>',
      'xl/pivotCache/pivotCacheDefinition1.xml': () => '<pivotCacheDefinition><cacheSource type="worksheet"><worksheetSource ref="A1:U26" sheet="Tasks"/></cacheSource></pivotCacheDefinition>',
    });
  const facts = (parts: Map<string, string>) => {
    const tasks = parts.get(TASKS);
    return {
      names: all(parts.get('xl/workbook.xml'), /<definedName [^>]*>([^<]*)/g),
      filter: all(tasks, /<autoFilter ref="([^"]*)"/g)[0],
      editable: all(tasks, /<protectedRange sqref="([^"]*)"/g)[0],
      format: [all(tasks, /<conditionalFormatting sqref="([^"]*)"/g)[0], all(tasks, /<formula>([^<]*)/g)[0]],
      list: [all(tasks, /<dataValidation type="list" sqref="([^"]*)"/g)[0], all(tasks, /<formula1>(Res[^<]*)/g)[0]],
      format14: [all(tasks, /<xm:sqref>([^<]*)/g)[0], all(tasks, /<xm:f>([^<]*)/g)[0]],
      cells: all(parts.get(README), /<f>([^<]*)/g),
      chart: all(parts.get('xl/charts/chart1.xml'), /<c:f>([^<]*)/g),
      pivot: all(parts.get('xl/pivotCache/pivotCacheDefinition1.xml'), /ref="([^"]*)"/g)[0],
    };
  };
  /** The facts with Tasks ending in row `last` and Resources in row `crew`; `list`: where the drop-down ends. */
  const expected = (last: number, crew: number, list = last) => ({
    names: [`Tasks!$A$1:$U$${last}`, `'Tasks'!$A$1:$U$${last}`, last === 26 ? '&apos;Tasks&apos;!$A$2:$U$26' : `'Tasks'!$A$2:$U$${last}`, `Resources!$A$2:$A$${crew}`, 'Tasks!$A$5:$A$9', '[1]Tasks!$A$2:$A$26'],
    filter: `A1:U${last}`,
    editable: `C2:K${last}`,
    format: [`A2:A${last} C2:C${last} D5:D9`, `COUNTIF($A$2:$A$${last},A2)&gt;1`],
    list: [`D2:D${list}`, `Resources!$A$2:$A$${crew}`],
    format14: [`D2:D${last}`, `ISNUMBER(MATCH(D2,Resources!$A$2:$A$${crew},0))`],
    cells: [`SUM(Tasks!G2:G${last})`, `SUM('Tasks'!$G$2:$G$${last})*COUNTA(Resources!A2:A${crew})`, 'Tasks!C14', 'SUM(Tasks!G5:G9)', 'INDIRECT(&quot;Tasks!A2:A26&quot;)', 'SUM(Tasks!G:G)', 'SUM([1]Tasks!A2:A26,G2:G26)'],
    chart: [`(Tasks!$C$2:$C$${last},Tasks!$G$2:$G$${last})`, 'Tasks!$G$1'],
    pivot: `A1:U${last}`,
  });

  it('follow them everywhere: rules, names, filter, formulas on other sheets, charts, pivot tables', async () => {
    const { wb } = await open();
    expect(facts(await savedParts(wb))).toEqual(expected(26, 10));
    expect(facts(await savedParts(wb, (tasks) => more(tasks).map((t) => (t.id === 26 ? { ...t, assigned: ['New crew'] } : t))))).toEqual(expected(29, 11));
    // Validation doesn't shrink: rules may stand ready for the next rows.
    expect(facts(await savedParts(wb, fewer))).toEqual(expected(18, 10, 26));
  });

  it('follow them where they stand in an attribute (limits of data bars, lists of controls, linked pictures), and on a sheet whose part has any name', async () => {
    const list = (text: string) => `<formControlPr objectType="Drop" fmlaLink="$V$2" fmlaRange="${text}"/>`;
    const { wb } = await patched({
      [TASKS]: before(
        '<dataValidations',
        '<conditionalFormatting sqref="G2:G26"><cfRule type="dataBar" priority="1"><dataBar><cfvo type="num" val="0"/><cfvo type="formula" val="MAX($G$2:$G$26)"/><color rgb="FF638EC6"/></dataBar></cfRule></conditionalFormatting>',
      ),
      [TASKS_RELS]: relate({ rId9: ['ctrlProp', '../ctrlProps/ctrlProp1.xml'] }),
      'xl/ctrlProps/ctrlProp1.xml': () => list('$C$2:$C$26'), // on Tasks itself
      'xl/ctrlProps/ctrlProp2.xml': () => list('Tasks!$C$2:$C$26'),
      'xl/drawings/vmlDrawing9.vml': () => '<xml><x:ClientData ObjectType="Drop"><x:FmlaRange>Tasks!$C$2:$C$26</x:FmlaRange></x:ClientData></xml>',
      'xl/drawings/drawing9.xml': () => '<xdr:wsDr><a14:cameraTool cellRange="Tasks!$A$1:$H$26" spid="_x0000_s2049"/></xdr:wsDr>',
      'xl/_rels/workbook.xml.rels': (xml) => xml.replace('worksheets/sheet5.xml', 'worksheets/dashboard.xml'),
      'xl/worksheets/dashboard.xml': () => '<worksheet><sheetData><row r="1"><c r="A1"><f>COUNTA(Tasks!$C$2:$C$26)</f><v>25</v></c></row></sheetData></worksheet>',
    });
    const saved = await savedParts(wb, more);
    expect([
      ...all(saved.get(TASKS), /<cfvo type="formula" val="([^"]*)"/g),
      ...[1, 2].map((n) => saved.get(`xl/ctrlProps/ctrlProp${n}.xml`)),
      ...all(saved.get('xl/drawings/vmlDrawing9.vml'), /<x:FmlaRange>([^<]*)/g),
      ...all(saved.get('xl/drawings/drawing9.xml'), /cellRange="([^"]*)"/g),
      ...all(saved.get('xl/worksheets/dashboard.xml'), /<f>([^<]*)/g),
    ]).toEqual(['MAX($G$2:$G$29)', list('$C$2:$C$29'), list('Tasks!$C$2:$C$29'), 'Tasks!$C$2:$C$29', 'Tasks!$A$1:$H$29', 'COUNTA(Tasks!$C$2:$C$29)']);
  });

  it('follow them in a chart’s series that is switched off; one with some points off keeps both its ranges, which must fit together', async () => {
    const { wb } = await patched({
      'xl/charts/chart1.xml': () =>
        '<c:chartSpace><c15:ser><c15:formulaRef><c15:sqref>Tasks!$I$2:$I$26</c15:sqref></c15:formulaRef></c15:ser>' +
        '<c:val><c15:fullRef><c15:sqref>Tasks!$G$2:$G$26</c15:sqref></c15:fullRef><c:f>(Tasks!$G$2:$G$5,Tasks!$G$8:$G$26)</c:f></c:val></c:chartSpace>',
    });
    expect(all((await savedParts(wb, more)).get('xl/charts/chart1.xml'), /<c(?:15)?:(?:sqref|f)>([^<]*)/g)).toEqual(['Tasks!$I$2:$I$29', 'Tasks!$G$2:$G$26', '(Tasks!$G$2:$G$5,Tasks!$G$8:$G$26)']);
  });

  it('follow them in the own formulas of tables, which Excel gives the next row typed there', async () => {
    const columns = (sheet: string, last: number) =>
      `<tableColumns count="2"><tableColumn id="1" name="Crew"/><tableColumn id="2" name="Days"><calculatedColumnFormula>SUMIFS(${sheet}$G$2:$G$${last},${sheet}$D$2:$D$${last},[@Crew])</calculatedColumnFormula>` +
      `<totalsRowFormula>SUM(${sheet}$G$2:$G$${last})</totalsRowFormula></tableColumn></tableColumns>`;
    const { wb } = await patched({
      'xl/tables/table8.xml': () => `<table ref="X1:Y4">${columns('', 26)}</table>`, // beside the tasks
      'xl/tables/table9.xml': () => `<table ref="A1:B4">${columns('Tasks!', 26)}</table>`, // on another sheet
      [TASKS_RELS]: relate({ rId9: ['table', '../tables/table8.xml'] }),
    });
    const saved = await savedParts(wb, (tasks) => [...tasks, newTask(26), newTask(27), newTask(28)]);
    expect([8, 9].map((n) => element(saved.get(`xl/tables/table${n}.xml`), 'tableColumns'))).toEqual([columns('', 29), columns('Tasks!', 29)]);
  });

  it('made ready in a plan without tasks (row 2, or last year’s rows) reach the ones the app adds; one over the headings alone stays', async () => {
    const { wb } = await patched({
      'xl/workbook.xml': before('<calcPr', `<definedNames>${range('_xlnm.Print_Area', 'Tasks!$A$1:$U$2', ' localSheetId="1"')}${range('Old', 'Tasks!$C$2:$C$26')}${range('Spare', 'Tasks!$C$2:$C$60')}</definedNames>`),
      [TASKS]: (xml) => before('<dataValidations', '<conditionalFormatting sqref="A2:U2"><cfRule type="expression" priority="1"><formula>$N2="Late"</formula></cfRule></conditionalFormatting>')(withoutTasks(xml)),
    });
    const saved = await savedParts(wb, () => Array.from({ length: 40 }, (_, i) => newTask(i + 1)));
    expect(all(saved.get('xl/workbook.xml'), /<definedName [^>]*>([^<]*)/g)).toEqual(['Tasks!$A$1:$U$41', 'Tasks!$C$2:$C$41', 'Tasks!$C$2:$C$60']);
    expect([all(saved.get(TASKS), /<conditionalFormatting sqref="([^"]*)"/g), all(saved.get(TASKS), /<autoFilter ref="([^"]*)"/g)]).toEqual([['A2:U41'], ['A1:U1']]);
  });

  it('a file whose tasks move but end in the same row keeps every other part as it was', async () => {
    const { file, wb } = await open();
    const saved = await savedParts(wb, (tasks) => [...tasks].reverse());
    for (const name of [README, 'xl/charts/chart1.xml', 'xl/pivotCache/pivotCacheDefinition1.xml']) expect(saved.get(name)).toBe(file.get(name));
  });
});

describe('links and notes — SPEC §4.8', () => {
  const links = (parts: Map<string, string>) => all(parts.get(TASKS), /<hyperlink (ref="[^"]*"[^>]*?)\/>/g).map((a) => a!.replace(/"/g, ''));

  it('a link travels with its task, also one that was filled down; it goes with its task or its text', async () => {
    const { wb } = await patched({
      [TASKS]: before(
        '<pageMargins',
        '<hyperlinks><hyperlink ref="C3:C5" r:id="rId8"/><hyperlink ref="S8" location="Resources!A1" tooltip="Crew"/><hyperlink ref="U9" r:id="rId9"/><hyperlink ref="A1" r:id="rId8"/></hyperlinks>',
      ),
      [TASKS_RELS]: relate({ rId8: ['hyperlink', 'https://example.com/steps'], rId9: ['hyperlink', 'https://example.com/area'] }),
    });
    const [first, second, third, ...rest] = read(wb).plan.tasks;
    const moved = await savedParts(wb, (tasks) => [tasks[2]!, newTask(26), tasks[1]!, tasks[0]!, ...tasks.slice(3)]);
    expect([first!.id, second!.id, third!.id, rest.length]).toEqual([1, 2, 3, 22]);
    expect(links(moved)).toEqual(['ref=C4 r:id=rId8', 'ref=C2 r:id=rId8', 'ref=C6 r:id=rId8', 'ref=S9 location=Resources!A1 tooltip=Crew', 'ref=U10 r:id=rId9', 'ref=A1 r:id=rId8']);
    const cleared = await savedParts(wb, (tasks) => tasks.filter((t) => t.id !== 3).map((t) => (t.id === 8 ? { ...t, extra: {} } : t)));
    expect(links(cleared)).toEqual(['ref=C3:C4 r:id=rId8', 'ref=S7 location=Resources!A1 tooltip=Crew', 'ref=A1 r:id=rId8']);
    expect(cleared.get(TASKS_RELS)).not.toContain('https://example.com/area');
  });

  it('a link on a whole column stays one link, parted only where a new task stands: Excel takes no million of them', async () => {
    const { wb } = await patched({ [TASKS]: before('<pageMargins', '<hyperlinks><hyperlink ref="S1:S1048576" location="Resources!A1"/></hyperlinks>') });
    expect(links(await savedParts(wb))).toEqual(['ref=S1:S1048576 location=Resources!A1']);
    expect(links(await savedParts(wb, (tasks) => [newTask(26), ...tasks]))).toEqual(['ref=S1 location=Resources!A1', 'ref=S3:S1048576 location=Resources!A1']);
  });

  it('an address with a $ in it stays what it is when another link goes', async () => {
    const order = 'mailto:stores@example.com?subject=Pump P-1 US$&amp;body=$$ $1';
    const { wb } = await patched({
      [TASKS]: before('<pageMargins', '<hyperlinks><hyperlink ref="C3" r:id="rId8"/><hyperlink ref="C9" r:id="rId9"/></hyperlinks>'),
      [TASKS_RELS]: relate({ rId8: ['hyperlink', order], rId9: ['hyperlink', 'https://example.com/area'] }),
    });
    const saved = await savedParts(wb, (tasks) => tasks.filter((t) => t.id !== 8));
    expect(all(saved.get(TASKS_RELS), /Target="([^"]*)"/g)).toEqual(['../comments2.xml', '../drawings/vmlDrawing2.vml', order]);
  });

  it('notes, threads and their boxes travel too; buttons and the notes of other rows stay where they are', async () => {
    const box = (id: number, row: number, column: number, type = 'Note') =>
      `<v:shape id="_x0000_s${id}" type="#_x0000_t202" style="width:260pt"><x:ClientData ObjectType="${type}"><x:Anchor>${column + 1}, 15, ${row - 1}, 2, ${column + 3}, 31, ${row + 3}, 9</x:Anchor><x:Visible/>${type === 'Note' ? `<x:Row>${row}</x:Row><x:Column>${column}</x:Column>` : ''}</x:ClientData></v:shape>`;
    const note = (ref: string) => `<comment ref="${ref}" authorId="0"><text><t>Note at ${ref}</t></text></comment>`;
    const { wb } = await patched({
      'xl/comments2.xml': before('</commentList>', note('C5') + note('X5') + note('C9') + note('C40')),
      'xl/drawings/vmlDrawing2.vml': before('</xml>', box(2001, 4, 2) + box(2002, 4, 23) + box(2003, 8, 2) + box(2004, 39, 2) + box(2005, 4, 6, 'Button')),
      'xl/threadedComments/threadedComment1.xml': () => '<ThreadedComments><threadedComment ref="C5" id="{1}"><text>Booked?</text></threadedComment><threadedComment ref="C5" id="{2}" parentId="{1}"><text>Yes</text></threadedComment><threadedComment ref="C9" id="{3}"><text>Second</text></threadedComment></ThreadedComments>',
      [TASKS_RELS]: relate({ rId9: ['threadedComment', '../threadedComments/threadedComment1.xml'] }),
    });
    const saved = await savedParts(wb, (tasks) => [tasks[3]!, ...tasks.filter((t) => t.id !== 4 && t.id !== 8)]); // task 4 to the top, task 8 away
    const notes = saved.get('xl/comments2.xml')!;
    expect([...notes.matchAll(/<comment ref="(\w+)" authorId="0"><text><t>Note at (\w+)/g)].map((m) => [m[2], m[1]])).toEqual([['C5', 'C2'], ['X5', 'X2'], ['C40', 'C40']]);
    expect(all(saved.get('xl/threadedComments/threadedComment1.xml'), /<threadedComment ref="(\w+)"/g)).toEqual(['C2', 'C2']);
    const boxes = saved.get('xl/drawings/vmlDrawing2.vml')!;
    const placed = [...boxes.matchAll(/id="_x0000_s(200\d)"[\s\S]*?<x:Anchor>([^<]*)<\/x:Anchor><x:Visible\/>(?:<x:Row>(\d+))?/g)].map((m) => [m[1], m[2], m[3]]);
    expect(placed).toEqual([
      ['2001', '3, 15, 0, 2, 5, 31, 4, 9', '1'],
      ['2002', '24, 15, 0, 2, 26, 31, 4, 9', '1'],
      ['2004', '3, 15, 38, 2, 5, 31, 42, 9', '39'],
      ['2005', '7, 15, 3, 2, 9, 31, 7, 9', undefined],
    ]);
  });

  describe('boxes', () => {
    /** The box of a note in column C: [row, offset] of its two corners, in pixels; `sizes`: it sizes with the cells. */
    const box = (row: number, [top, y, bottom, y2]: number[], sizes = false) =>
      `<v:shape id="_x0000_s${3000 + row}" type="#_x0000_t202"><x:ClientData ObjectType="Note"><x:MoveWithCells/>${sizes ? '' : '<x:SizeWithCells/>'}<x:Anchor>3, 15, ${top}, ${y}, 5, 31, ${bottom}, ${y2}</x:Anchor><x:Row>${row}</x:Row><x:Column>2</x:Column></x:ClientData></v:shape>`;
    const corners = (parts: Map<string, string>) => Object.fromEntries([...parts.get('xl/drawings/vmlDrawing2.vml')!.matchAll(/_s30(\d\d)"[\s\S]*?<x:Anchor>([^<]*)/g)].map((m) => [Number(m[1]), m[2]!.split(',').map(Number).filter((_, i) => [2, 3, 6, 7].includes(i))]));
    /** A picture right of the plan, in EMU: 12,700 to a point. */
    const picture = (editAs: string, [top, y, bottom, y2]: number[]) =>
      `<xdr:twoCellAnchor${editAs}><xdr:from><xdr:col>22</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${top}</xdr:row><xdr:rowOff>${y}</xdr:rowOff></xdr:from><xdr:to><xdr:col>25</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${bottom}</xdr:row><xdr:rowOff>${y2}</xdr:rowOff></xdr:to></xdr:twoCellAnchor>`;

    it('of notes and pictures that don’t size with the cells keep their height once the rows a filter hid show again', async () => {
      const oneCell = ' editAs="oneCell"';
      const { wb } = await patched({
        // Rows 3–19 are hidden. Row 1 is 30 points high, row 4 is 45, the others 15.
        [TASKS]: (xml) =>
          xml
            .replace(/<autoFilter [^>]*\/>/, '<autoFilter ref="A1:U26"><filterColumn colId="13"><filters><filter val="Late"/></filters></filterColumn></autoFilter>')
            .replace(/<row r="([3-9]|1\d)"/g, '<row hidden="1" r="$1"')
            .replace('<row hidden="1" r="4"', '<row hidden="1" ht="45" r="4"'),
        'xl/drawings/vmlDrawing2.vml': before('</xml>', box(0, [0, 2, 22, 9]) + box(1, [1, 0, 20, 5], true)),
        'xl/drawings/drawing5.xml': () => `<xdr:wsDr>${picture(oneCell, [1, 0, 21, 12700])}${picture('', [1, 0, 21, 12700])}</xdr:wsDr>`,
        [TASKS_RELS]: relate({ rId8: ['drawing', '../drawings/drawing5.xml'] }),
      });
      const saved = await savedParts(wb);
      expect(corners(saved)).toEqual({ 0: [0, 2, 3, 49], 1: [1, 0, 20, 5] }); // 90 points below the top of row 1 and 9 pixels: 30 + 15 + 15 + 30 and 9
      expect(saved.get('xl/drawings/drawing5.xml')).toBe(`<xdr:wsDr>${picture(oneCell, [1, 0, 3, 16 * 12700])}${picture('', [1, 0, 21, 12700])}</xdr:wsDr>`);
    });

    it('of a note drawn above its cell stay on the sheet when its task moves to the top', async () => {
      const { wb } = await patched({
        'xl/drawings/vmlDrawing2.vml': before('</xml>', box(19, [4, 2, 8, 9])),
        'xl/comments2.xml': before('</commentList>', '<comment ref="C20" authorId="0"><text><t>Up here</t></text></comment>'),
      });
      expect(corners(await savedParts(wb, (tasks) => [tasks[18]!, ...tasks.filter((_, i) => i !== 18)]))).toEqual({ 19: [0, 2, 3, 9] });
    });
  });

  it('a column the app adds gets its note into the parts the file has for notes', async () => {
    const { wb } = await patched({
      [TASKS]: (xml) => xml.replace(cell(xml, 'M1')!, ''), // Successors
      'xl/comments2.xml': (xml) => xml.replace(/<comment ref="M1"[\s\S]*?<\/comment>/, ''),
    });
    const saved = await savedParts(wb);
    expect([...saved.keys()].filter((name) => /comments|vmlDrawing/.test(name))).toEqual(['xl/comments2.xml', 'xl/drawings/vmlDrawing2.vml']);
    expect(all(saved.get('xl/comments2.xml'), /<comment ref="(\w+)"/g)).toEqual(['H1', 'L1', 'N1', 'O1', 'P1', 'Q1', 'R1', 'V1']);
    expect(saved.get('xl/drawings/vmlDrawing2.vml')).toMatch(/<x:Row>0<\/x:Row><x:Column>21<\/x:Column>/);
  });
});

describe('rows below the tasks — SPEC §4.3, §4.8', () => {
  it('stay as they are (numbers written ahead), and a new task takes the first of them', async () => {
    const ready = (n: number) => `<row r="${n}" ht="18" customHeight="1"><c r="A${n}"><v>${n + 74}</v></c></row>`;
    const { wb } = await patched({ [TASKS]: before('</sheetData>', ready(27) + ready(28)) });
    const rows = async (change: (tasks: Task[]) => Task[]) => all((await savedParts(wb, change)).get(TASKS), /(<row r="2[678]"[\s\S]*?<\/row>)/g);
    expect((await rows((tasks) => tasks)).slice(1)).toEqual([ready(27), ready(28)]);
    const [, added, spare] = await rows((tasks) => [...tasks, newTask(26)]);
    expect(cell(added, 'A27')).toBe('<c r="A27"><v>26</v></c>');
    expect(spare).toBe(ready(28));
    expect((await rows((tasks) => tasks.slice(1)))).toEqual([ready(27), ready(28)]); // row 26 is gone
  });

  it('a new task there has none of the notes, threads and links that stood there', async () => {
    const { wb } = await patched({
      [TASKS]: before('<pageMargins', '<hyperlinks><hyperlink ref="S27" r:id="rId8"/><hyperlink ref="S28" r:id="rId8"/></hyperlinks>'),
      'xl/comments2.xml': before('</commentList>', '<comment ref="C27" authorId="0"><text><t>Wait for the scaffold</t></text></comment>'),
      'xl/drawings/vmlDrawing2.vml': before('</xml>', '<v:shape id="_x0000_s2001"><x:ClientData ObjectType="Note"><x:Row>26</x:Row><x:Column>2</x:Column></x:ClientData></v:shape>'),
      'xl/threadedComments/threadedComment1.xml': () => '<ThreadedComments><threadedComment ref="D27" id="{1}"><text>Booked?</text></threadedComment></ThreadedComments>',
      [TASKS_RELS]: relate({ rId8: ['hyperlink', 'https://example.com/permit'], rId9: ['threadedComment', '../threadedComments/threadedComment1.xml'] }),
    });
    const left = (parts: Map<string, string>) => [
      all(parts.get('xl/comments2.xml'), /<comment ref="(C\d+)"/g),
      all(parts.get('xl/drawings/vmlDrawing2.vml'), /<x:Row>(26)</g),
      all(parts.get('xl/threadedComments/threadedComment1.xml'), /<threadedComment ref="(\w+)"/g),
      all(parts.get(TASKS), /<hyperlink ref="(\w+)"/g),
    ];
    expect(left(await savedParts(wb))).toEqual([['C27'], ['26'], ['D27'], ['S27', 'S28']]);
    expect(left(await savedParts(wb, (tasks) => [...tasks, newTask(26)]))).toEqual([[], [], [], ['S28']]);
  });
});
