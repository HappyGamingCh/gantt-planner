import { describe, expect, it } from 'vitest';
import type { Task } from '../../src/engine/types';
import type { Workbook } from '../../src/excel/exceljs';
import { newTask, patched, read, savedBytes, savedParts } from './helpers';
import { HOLIDAYS, README, RESOURCES, TASKS, TASKS_RELS, all, before, cell, element, relate } from './parts';
import { unzip, zip } from './zip';

// Excel tables on the plan's sheets (SPEC §4.8). Excel opens no file with a table that says something else than its cells, or that
// lies over another one. The sample has 25 tasks: rows 2–26, columns A–U.

const TABLE = 'xl/tables/table1.xml';
const more = (tasks: Task[]) => [...tasks.slice(0, 5), newTask(26), newTask(27), newTask(28), ...tasks.slice(5)]; // rows 2–29
const fewer = (tasks: Task[]) => tasks.slice(8); // rows 2–18
const withoutTasks = (xml: string) => xml.replace(/<row r="2"[\s\S]*<\/sheetData>/, '</sheetData>');
const refOf = (parts: Map<string, string>, part = TABLE) => all(parts.get(part), / ref="([^"]*)"/g)[0];
const columnsOf = (parts: Map<string, string>, part = TABLE) => all(parts.get(part), /<tableColumn [^>]*name="([^"]*)"/g);

const text = (address: string, value: string) => `<c r="${address}" t="inlineStr"><is><t>${value}</t></is></c>`;
const number = (address: string, value: number) => `<c r="${address}"><v>${value}</v></c>`;
/** Cells put at the end of rows: row → the cells. */
const inRows = (cells: Record<number, string>) => (xml: string) =>
  Object.entries(cells).reduce((x, [n, added]) => {
    const row = new RegExp(`(<row r="${n}"[^>]*>[\\s\\S]*?)</row>`);
    return row.test(x) ? x.replace(row, (_, inside: string) => `${inside}${added}</row>`) : x.replace('</sheetData>', `<row r="${n}">${added}</row></sheetData>`);
  }, xml);
type Parts = Record<string, (xml: string) => string>;
/** Tables on a sheet: name → its place, headings and attributes. Its cells come with `edit`. */
function withTables(sheet: string, tables: Record<string, { ref: string; headings: string[]; root?: string; filter?: string }>, edit: (xml: string) => string = (xml) => xml): Parts {
  const parts: Parts = {};
  const ids = Object.entries(tables).map(([name, { ref, headings, root = '', filter = ref }], i) => {
    const n = i + 1;
    parts[`xl/tables/table${n}.xml`] = () =>
      `<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="${n}" name="${name}" displayName="${name}" ref="${ref}"${root}><autoFilter ref="${filter}"/><tableColumns count="${headings.length}">${headings.map((h, c) => `<tableColumn id="${c + 1}" name="${h}"/>`).join('')}</tableColumns></table>`;
    return `rId9${n}`;
  });
  const links = relate(Object.fromEntries(ids.map((id, i) => [id, ['table', `../tables/table${i + 1}.xml`]])));
  return {
    ...parts,
    [sheet]: (xml) => before('</worksheet>', `<tableParts count="${ids.length}">${ids.map((id) => `<tablePart xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="${id}"/>`).join('')}</tableParts>`)(edit(xml)),
    [sheet.replace('worksheets/', 'worksheets/_rels/') + '.rels']: (xml) => links(xml || '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>'),
  };
}

describe('an Excel table over the tasks — SPEC §4.8', () => {
  /** The sample's task list as an Excel table, as Excel writes it: the sheet's filter is the table's now. */
  async function open({ ref = 'A1:U26', root = '', filter = '', totals = '', more = {} as Record<string, (xml: string) => string> } = {}): Promise<Workbook> {
    const { file } = await patched({});
    const texts = file.get('xl/sharedStrings.xml')!.match(/<si>[\s\S]*?<\/si>/g)!;
    const headings = all(/<row r="1"[\s\S]*?<\/row>/.exec(file.get(TASKS)!)![0], /<v>(\d+)<\/v>/g).map((i) => all(texts[Number(i)], /<t[^>]*>([^<]*)/g).join(''));
    const table =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="1" name="TaskTable" displayName="TaskTable" ref="${ref}"${root}>` +
      `<autoFilter ref="A1:U26">${filter}</autoFilter><tableColumns count="${headings.length}">${headings.map((h, i) => `<tableColumn id="${i + 1}" name="${h}"/>`).join('')}</tableColumns>` +
      '<tableStyleInfo name="TableStyleMedium2" showFirstColumn="0" showLastColumn="0" showRowStripes="1" showColumnStripes="0"/></table>';
    const made = await patched({
      [TASKS]: (xml) => xml.replace(/<autoFilter [^>]*\/>/, '').replace('</sheetData>', `${totals}</sheetData>`).replace('</worksheet>', '<tableParts count="1"><tablePart r:id="rId9"/></tableParts></worksheet>'),
      [TASKS_RELS]: relate({ rId9: ['table', '../tables/table1.xml'] }),
      '[Content_Types].xml': before('</Types>', `<Override PartName="/${TABLE}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml"/>`),
      [TABLE]: () => table,
      [README]: before('</sheetData>', '<row r="40"><c r="F40"><f>SUM(TaskTable[Planned Duration])</f><v>53</v></c></row>'),
    });
    return (await patched(more, zip(made.file))).wb;
  }
  const facts = (parts: Map<string, string>) => {
    const xml = parts.get(TABLE);
    return { ref: all(xml, / ref="([^"]*)"/g), totals: all(xml, / totalsRowCount="(\d)"/g).length, columns: all(xml, /<tableColumn [^>]*name="([^"]*)"/g).length, last: all(xml, /<tableColumn [^>]*name="([^"]*)"/g).at(-1) };
  };

  it('stays a table and takes in the rows and columns the app adds, so sorting it in Excel pulls no task apart', async () => {
    const wb = await open();
    expect(read(wb).issues).toEqual([]);
    expect(facts(await savedParts(wb))).toEqual({ ref: ['A1:U26', 'A1:U26'], totals: 0, columns: 21, last: 'Area' });
    expect(facts(await savedParts(wb, fewer)).ref).toEqual(['A1:U18', 'A1:U18']);
    const saved = await savedParts(wb, (tasks) => more(tasks).map((t) => (t.id === 26 ? { ...t, extra: { Permit: 'P-1' } } : t)));
    expect(facts(saved)).toEqual({ ref: ['A1:V29', 'A1:V29'], totals: 0, columns: 22, last: 'Permit' });
    expect(element(saved.get(TASKS), 'tableParts')).toBe('<tableParts count="1"><tablePart r:id="rId9"/></tableParts>');
    expect(cell(saved.get(README), 'F40')).toContain('SUM(TaskTable[Planned Duration])');
  });

  it('saved filtered: the filter is cleared with the rows it hid, and the app says so at load', async () => {
    const wb = await open({ filter: '<filterColumn colId="3"><filters><filter val="ACME"/></filters></filterColumn>' });
    expect(read(wb).issues.map((i) => i.code)).toEqual(['W_EXCEL_FILTER']);
    expect(element((await savedParts(wb)).get(TABLE), 'autoFilter')).toBe('<autoFilter ref="A1:U26"/>');
  });

  it('its totals row is no task and stays right below the last one, with its formulas', async () => {
    const sum = '<c r="G27"><f>SUBTOTAL(109,TaskTable[Planned Duration])</f><v>53</v></c>';
    const wb = await open({ ref: 'A1:U27', root: ' totalsRowCount="1"', totals: `<row r="27" ht="20" customHeight="1"><c r="A27" t="inlineStr"><is><t>Total</t></is></c>${sum}</row>` });
    const r = read(wb);
    expect(r.plan.tasks).toHaveLength(25);
    expect(r.issues).toEqual([]);
    for (const [change, last] of [[(tasks: Task[]) => tasks, 26], [more, 29], [fewer, 18], [() => [], 2]] as const) {
      const saved = await savedParts(wb, change);
      expect(facts(saved)).toMatchObject({ ref: [`A1:U${last + 1}`, `A1:U${last}`], totals: 1 });
      const rows = all(saved.get(TASKS), /(<row r="[\s\S]*?<\/row>)/g);
      expect(rows.at(-1)).toBe(`<row r="${last + 1}" ht="20" customHeight="1"><c r="A${last + 1}" t="inlineStr"><is><t>Total</t></is></c>${sum.replace('G27', `G${last + 1}`)}</row>`);
      expect(rows.filter((row) => row!.includes('Total'))).toHaveLength(1);
    }
  });

  it('its totals row leaves the group of a major task it stood in, with the group’s hidden rows: Excel would sort it in among the tasks', async () => {
    const wb = await open({ ref: 'A1:U27', root: ' totalsRowCount="1"', totals: '<row r="27" hidden="1" outlineLevel="1"><c r="A27" t="inlineStr"><is><t>Total</t></is></c></row>' });
    const row = (parts: Map<string, string>) => all(parts.get(TASKS), /(<row r="27"[^>]*>)/g)[0];
    expect(row(await savedParts(wb, (tasks) => tasks.map((t) => (t.id === 25 ? { ...t, level: 2 } : t))))).toBe('<row r="27">');
    expect(row(await savedParts(wb))).toBe('<row r="27" hidden="1" outlineLevel="1">'); // without major tasks the groups are the user's
  });

  it('one that a query fills: the query lists the columns the app adds, and its hidden name says the rows of its data. Excel refuses anything else', async () => {
    const QUERY = 'xl/queryTables/queryTable1.xml';
    const fields = Array.from({ length: 21 }, (_, i) => `<queryTableField id="${i + 1}" ${i < 20 ? `name="c${i}"` : 'dataBound="0"'} tableColumnId="${i + 1}"/>`).join(''); // Area is the user's
    const listed = (count: number, next: number, own: number, more = '') =>
      `<queryTable name="ExterneDaten_1"><queryTableRefresh nextId="${next}" unboundColumnsRight="${own}"><queryTableFields count="${count}">${fields}${more}</queryTableFields><queryTableDeletedFields/></queryTableRefresh></queryTable>`;
    const query = (last: number) => ({
      [TABLE]: (xml: string) => xml.replace(/<tableColumn id="(\d+)"/g, '<tableColumn id="$1" uniqueName="$1" queryTableFieldId="$1"'),
      'xl/tables/_rels/table1.xml.rels': () => relate({ rId1: ['queryTable', '../queryTables/queryTable1.xml'] })('<Relationships></Relationships>'),
      [QUERY]: () => listed(21, 22, 1),
      'xl/workbook.xml': before('<calcPr', `<definedNames><definedName name="ExterneDaten_1" localSheetId="1" hidden="1">Tasks!$A$1:$T$${last}</definedName></definedNames>`), // in the words of a German Excel
    });
    const name = (parts: Map<string, string>) => all(parts.get('xl/workbook.xml'), /<definedName [^>]*>([^<]*)/g)[0];
    const wb = await open({ ref: 'A1:U20', root: ' tableType="queryTable"', more: query(20) }); // tasks were typed below it: rows 21–26
    const saved = await savedParts(wb, (tasks) => fewer(tasks).map((t) => ({ ...t, extra: { ...t.extra, Permit: 'P-1' } })));
    expect([facts(saved).ref[0], name(saved)]).toEqual(['A1:V12', 'Tasks!$A$1:$T$12']); // those tasks stay below it
    expect(saved.get(TABLE)).toContain('<tableColumn id="22" name="Permit" uniqueName="22" queryTableFieldId="22"/></tableColumns>');
    expect(saved.get(QUERY)).toBe(listed(22, 23, 2, '<queryTableField id="22" dataBound="0" tableColumnId="22"/>'));
    const totals = '<row r="27"><c r="A27" t="inlineStr"><is><t>Total</t></is></c></row>';
    const none = await savedParts(await open({ ref: 'A1:U27', root: ' tableType="queryTable" totalsRowCount="1"', totals, more: query(26) }), () => []);
    expect([facts(none).ref[0], name(none)]).toEqual(['A1:U3', 'Tasks!$A$1:$T$2']);
  });

  it('one that XML data fills: a column the app adds has a second name, as Excel wants it', async () => {
    const saved = await savedParts(await open({ root: ' tableType="xml"' }), (tasks) => tasks.map((t) => ({ ...t, extra: { ...t.extra, Permit: 'P-1' } })));
    expect(saved.get(TABLE)).toContain('<tableColumn id="22" name="Permit" uniqueName="22"/></tableColumns>');
  });

  it('in a plan without tasks it takes in the ones the app adds', async () => {
    const wb = await open({ ref: 'A1:U2', more: { [TASKS]: withoutTasks, [TABLE]: (xml) => xml.replace('<autoFilter ref="A1:U26">', '<autoFilter ref="A1:U2">') } });
    expect(facts(await savedParts(wb, () => [newTask(1), newTask(2), newTask(3)]))).toMatchObject({ ref: ['A1:U4', 'A1:U4'], columns: 21 });
  });

  it('keeps its alternative text', async () => {
    const text = '<extLst><ext uri="{504A1905-F514-4f6f-8877-14C23A59335A}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:table altText="Shutdown plan" altTextSummary="All tasks"/></ext></extLst>';
    const wb = await open({ more: { [TABLE]: before('</table>', text) } });
    expect(element((await savedParts(wb)).get(TABLE), 'extLst')).toBe(text);
  });
});

describe('small tables beside the tasks — SPEC §4.8', () => {
  const manpower = { 5: text('X5', 'Trade') + text('Y5', 'Qty'), 6: text('X6', 'Welder') + number('Y6', 4), 7: text('X7', 'Fitter') + number('Y7', 6), 8: text('X8', 'Helper') + number('Y8', 8), 9: text('X9', 'Rigger') + number('Y9', 2) };
  const placed = async (change?: (tasks: Task[]) => Task[], others: Record<number, string> = {}) => {
    const { wb } = await patched(withTables(TASKS, { Manpower: { ref: 'X5:Y9', headings: ['Trade', 'Qty'] } }, (xml) => inRows(others)(inRows(manpower)(xml))));
    return refOf(await savedParts(wb, change));
  };

  it('go where their rows go, with the rows that come between them: formulas that name one keep their numbers', async () => {
    expect(await placed()).toBe('X5:Y9');
    expect(await placed((tasks) => [newTask(26), ...tasks])).toBe('X6:Y10');
    expect(await placed((tasks) => tasks.filter((t) => t.id !== 2))).toBe('X4:Y8');
    expect(await placed((tasks) => [...tasks.slice(0, 5), newTask(26), ...tasks.slice(5)])).toBe('X5:Y10');
    expect(await placed((tasks) => [...tasks.slice(0, 5), { ...newTask(26), extra: tasks[5]!.extra }, ...tasks.slice(5)])).toBe('X5:Y10'); // a copy of a task with its row of the table
    expect(await placed((tasks) => tasks.filter((t) => t.id !== 6))).toBe('X5:Y8');
  });

  it('are no tables any more once their headings aren’t above the rest, or something else has come between: a total would be wrong without a sign', async () => {
    expect(await placed((tasks) => [...tasks].reverse())).toBeUndefined();
    expect(await placed((tasks) => tasks.filter((t) => t.id !== 4))).toBeUndefined(); // the row of the headings
    expect(await placed((tasks) => [...tasks.slice(0, 5), tasks[20]!, ...tasks.slice(5, 20), ...tasks.slice(21)], { 22: number('Y22', 50) })).toBeUndefined();
  });

  it('one with its headings in row 1 takes in none of the columns the app adds beside it', async () => {
    const { wb } = await patched(withTables(TASKS, { Manpower: { ref: 'W1:X2', headings: ['Trade', 'Qty'] } }, inRows({ 1: text('W1', 'Trade') + text('X1', 'Qty'), 2: text('W2', 'Welder') + number('X2', 4) })));
    const saved = await savedParts(wb, (tasks) => [newTask(26), ...tasks.map((t) => ({ ...t, extra: { ...t.extra, Permit: 'P-1' } }))]);
    expect([refOf(saved), columnsOf(saved)]).toEqual(['W1:X3', ['Trade', 'Qty']]);
  });

  /** The sample's list as an Excel table. */
  const plan = { ref: 'A1:U26', headings: ['ID', 'Level', 'Task', 'Assigned', 'Predecessors', 'Planned Start', 'Planned Duration', 'Planned Finish', 'Progress (%)', 'Actual Start', 'Actual Finish', 'Actual Duration', 'Successors', 'Status', 'Forecast Start', 'Forecast Finish', 'Variance (d)', 'Critical', 'Remarks', 'Scope', 'Area'] };
  const last = (tasks: Task[]) => [...tasks.slice(0, 24), ...tasks.slice(25), tasks[24]!]; // the plan's last task moved to the end

  it('one below the plan’s own table, whose rows the app reads as tasks, never lies over that', async () => {
    expect(all(/<row r="1"[\s\S]*?<\/row>/.exec((await patched({})).file.get(TASKS)!)![0], /<c r="([A-Z]+)1"/g)).toHaveLength(plan.headings.length);
    const below = (left: string, right: string, names: string[]) =>
      patched(
        withTables(TASKS, { Plan: plan, Manpower: { ref: `${left}28:${right}30`, headings: names } }, (xml) =>
          inRows({ 28: text(`${left}28`, names[0]!) + text(`${right}28`, names[1]!), 29: text(`${left}29`, 'Welder') + number(`${right}29`, 4), 30: text(`${left}30`, 'Fitter') + number(`${right}30`, 6) })(xml.replace(/<autoFilter [^>]*\/>/, '')),
        ),
      );
    const places = async (wb: Workbook, change?: (tasks: Task[]) => Task[]) => {
      const saved = await savedParts(wb, change);
      return [refOf(saved), refOf(saved, 'xl/tables/table2.xml')];
    };
    const { wb } = await below('C', 'D', ['Trade', 'Qty']); // under Task and Assigned; the blank row above it goes
    expect(await places(wb)).toEqual(['A1:U26', 'C27:D29']);
    expect(await places(wb, (tasks) => tasks.slice(1))).toEqual(['A1:U25', 'C26:D28']);
    expect(await places(wb, last)).toEqual(['A1:U29', undefined]);
    expect(await places((await below('C', 'H', ['Trade', 'From'])).wb)).toEqual(['A1:U26', undefined]); // under Planned Finish, which the app calculates
    expect(read((await below('U', 'V', ['Crane', 'Tons'])).wb).issues.map((i) => i.code)).not.toContain('W_TABLE_PARTED'); // nothing has to join the plan's table past it
  });

  it('one below the plan never comes to lie under its filter buttons, which Excel refuses too', async () => {
    const rows = { 28: text('C28', 'Trade') + text('D28', 'Qty'), 29: text('C29', 'Welder') + number('D29', 4), 30: text('C30', 'Fitter') + number('D30', 6) };
    const { file } = await patched(withTables(TASKS, { Manpower: { ref: 'C28:D30', headings: ['Trade', 'Qty'] } }, (xml) => inRows(rows)(xml.replace('<autoFilter ref="A1:U1"/>', '<autoFilter ref="A1:U26"/>'))));
    const pivot: Parts = { [TASKS_RELS]: relate({ rId8: ['pivotTable', '../pivotTables/pivotTable1.xml'] }), 'xl/pivotTables/pivotTable1.xml': () => '<pivotTableDefinition><location ref="T4:U6"/></pivotTableDefinition>' };
    for (const parts of [{}, pivot]) { // a pivot table may stand under them
      const { wb } = await patched(parts, zip(file));
      expect(refOf(await savedParts(wb))).toBe('C27:D29');
      expect(refOf(await savedParts(wb, fewer))).toBeUndefined(); // in rows 19–21
    }
  });

  it('a pivot table there goes along when all its rows went the same way, with its filters; else it stays', async () => {
    const PIVOT = 'xl/pivotTables/pivotTable1.xml';
    const location = (ref: string) => `<location ref="${ref}" firstHeaderRow="1" firstDataRow="1" firstDataCol="1" rowPageCount="1" colPageCount="1"/>`;
    const { wb } = await patched({
      [TASKS]: inRows({ 3: text('X3', 'Crew') + text('Y3', '(All)'), 5: text('X5', 'Row Labels') + text('Y5', 'Count'), 6: text('X6', 'Late') + number('Y6', 4), 7: text('X7', 'Grand Total') + number('Y7', 4) }),
      [TASKS_RELS]: relate({ rId9: ['pivotTable', '../pivotTables/pivotTable1.xml'] }),
      [PIVOT]: () => `<pivotTableDefinition name="ByStatus">${location('X5:Y7')}</pivotTableDefinition>`,
    });
    const at = async (change?: (tasks: Task[]) => Task[]) => element((await savedParts(wb, change)).get(PIVOT), 'location');
    expect(await at((tasks) => [newTask(26), ...tasks])).toBe(location('X6:Y8'));
    expect(await at((tasks) => [...tasks.slice(0, 2), newTask(26), ...tasks.slice(2)])).toBe(location('X5:Y7')); // between its filter and itself
    expect(await at((tasks) => [...tasks].reverse())).toBe(location('X5:Y7'));
  });

  it('a pivot table below the plan’s own table never lies over that: it stays, or is none any more', async () => {
    const PIVOT = 'xl/pivotTables/pivotTable1.xml';
    const places = async (top: number, change: (tasks: Task[]) => Task[]) => {
      const rows = { [top]: text(`C${top}`, 'Row Labels') + text(`D${top}`, 'Count'), [top + 1]: text(`C${top + 1}`, 'Late') + number(`D${top + 1}`, 4), [top + 2]: text(`C${top + 2}`, 'Grand Total') + number(`D${top + 2}`, 4) };
      const { file } = await patched(withTables(TASKS, { Plan: plan }, (xml) => inRows(rows)(xml.replace(/<autoFilter [^>]*\/>/, ''))));
      const { wb } = await patched({ [TASKS_RELS]: relate({ rId8: ['pivotTable', '../pivotTables/pivotTable1.xml'] }), [PIVOT]: () => `<pivotTableDefinition><location ref="C${top}:D${top + 2}"/></pivotTableDefinition>` }, zip(file));
      const saved = await savedParts(wb, change);
      expect(saved.get(TASKS_RELS)!.includes('/pivotTable"')).toBe(saved.has(PIVOT));
      return [refOf(saved), refOf(saved, PIVOT)];
    };
    const first = (tasks: Task[]) => [...tasks.slice(25), ...tasks.slice(0, 25)]; // its rows, which the app reads as tasks, moved to the top
    expect(await places(32, (tasks) => tasks.slice(1))).toEqual(['A1:U25', 'C26:D28']);
    expect(await places(32, first)).toEqual(['A1:U29', 'C32:D34']);
    expect(await places(28, last)).toEqual(['A1:U29', undefined]);
  });

  it('the filter buttons of a small list below the plan’s own table go once that lies over them', async () => {
    const rows = { 28: text('D28', 'Trade') + text('E28', 'Qty'), 29: text('D29', 'Welder') + number('E29', 4), 30: text('D30', 'Fitter') + number('E30', 6) };
    const { wb } = await patched(withTables(TASKS, { Plan: plan }, (xml) => inRows(rows)(xml.replace('<autoFilter ref="A1:U1"/>', '<autoFilter ref="D28:E30"/>'))));
    const places = async (change?: (tasks: Task[]) => Task[]) => {
      const saved = await savedParts(wb, change);
      return [refOf(saved), all(saved.get(TASKS), /<autoFilter ref="([^"]*)"/g)[0]];
    };
    expect(await places()).toEqual(['A1:U26', 'D28:E30']);
    expect(await places(last)).toEqual(['A1:U29', undefined]);
  });
});

describe('something stands right of the list — SPEC §4.8', () => {
  const OWN = ['ID', 'Task', 'Planned Start', 'Planned Duration', 'Remarks'];
  /** A team's own list A1:E4 with `beside` in its rows: a plain one, with filter buttons, or an Excel table. */
  async function list(kind: 'plain' | 'filter' | 'table', beside: Record<number, string>, parts: Parts = {}): Promise<Workbook> {
    const rows = [OWN, ['1', 'Open', '', '2', ''], ['2', 'Leak test', '', '1', ''], ['3', 'Box up', '', '1', '']].map((cells, r) => `<row r="${r + 1}">${cells.map((v, c) => (v ? text(`${'ABCDE'[c]}${r + 1}`, v) : '')).join('')}${beside[r + 1] ?? ''}</row>`);
    const sheet = (xml: string) => xml.replace(/<sheetData>[\s\S]*<\/sheetData>/, `<sheetData>${rows.join('')}</sheetData>`).replace(/<autoFilter [^>]*\/>/, kind === 'filter' ? '<autoFilter ref="A1:E4"/>' : '');
    const table = kind === 'table' ? withTables(TASKS, { List: { ref: 'A1:E4', headings: OWN } }, sheet) : { [TASKS]: sheet };
    return (await patched(parts, zip((await patched(table)).file))).wb;
  }
  /** The headings F, G and H, and how far the table and the filter reach. */
  const facts = async (parts: Map<string, string>) => {
    const { wb } = await patched({}, zip(parts));
    const row = wb.getWorksheet('Tasks')!.getRow(1);
    return { headings: [6, 7, 8].map((c) => row.getCell(c).value), table: refOf(parts), filter: all(parts.get(TASKS), /<autoFilter ref="([^"]*)"/g)[0] };
  };
  const legend = { 2: text('G2', 'red = hot work'), 3: text('G3', 'yellow = permit') };
  const bars = { 1: number('G1', 46293), 2: text('G2', 'x') }; // a bar chart made of cells: dates as headings
  const said = (wb: Workbook) => read(wb).issues.filter((i) => i.code === 'W_TABLE_PARTED').map((i) => i.message);

  it('a table takes in the app’s columns behind a legend, with the blank headings before them named as the app shows them', async () => {
    const wb = await list('table', legend);
    const own = read(wb).plan.tasks.map((t) => t.extra);
    const saved = await savedParts(wb);
    expect(await facts(saved)).toEqual({ headings: ['Column F', 'Column G', 'Assigned'], table: 'A1:T4', filter: undefined });
    expect(columnsOf(saved).slice(4, 8)).toEqual(['Remarks', 'Column F', 'Column G', 'Assigned']);
    expect([said(wb), read((await patched({}, zip(saved))).wb).plan.tasks.map((t) => t.extra)]).toEqual([[], own]);
  });

  it('a column of the user’s that is hidden stays hidden when it gets such a name', async () => {
    const hidden = '<col min="6" max="7" width="0" hidden="1" customWidth="1"/>';
    const wb = await list('table', legend, { [TASKS]: (xml) => xml.replace(/<cols>[\s\S]*<\/cols>/, `<cols>${hidden}</cols>`) });
    const saved = await savedParts(wb);
    expect([(await facts(saved)).headings, element(saved.get(TASKS), 'cols')]).toEqual([['Column F', 'Column G', 'Assigned'], expect.stringMatching(new RegExp(`^<cols>${hidden}<col min="8" max="8" width="22" customWidth="1"/>`))]);
  });

  it('filter buttons reach over what stands there; an empty column in a list without any gets a name, or Excel would sort one half', async () => {
    for (const beside of [legend, bars]) {
      const heading = beside === bars ? 46293 : null;
      expect(await facts(await savedParts(await list('filter', beside)))).toEqual({ headings: [null, heading, 'Assigned'], table: undefined, filter: 'A1:T4' });
      expect(await facts(await savedParts(await list('plain', beside)))).toEqual({ headings: ['Column F', heading, 'Assigned'], table: undefined, filter: undefined });
    }
    // Another table takes nothing from that where it stands below the list. Right of it Excel would sort one half whatever the headings are.
    const withCrews = (ref: string, cells: Record<number, string>, beside: Record<number, string> = {}) => list('plain', beside, withTables(TASKS, { Crews: { ref, headings: ['Crew'] } }, inRows(cells)));
    expect((await facts(await savedParts(await withCrews('E6:E7', { 6: text('E6', 'Crew'), 7: text('E7', 'Welder') }, legend)))).headings).toEqual(['Column F', null, 'Assigned']);
    expect((await facts(await savedParts(await withCrews('G1:G2', { 1: text('G1', 'Crew'), 2: text('G2', 'Welder') })))).headings).toEqual([null, 'Crew', 'Assigned']);
  });

  it('what an earlier Save has left apart is put right; columns that nothing parts from the list stay as the user has them', async () => {
    const old = { 1: text('H1', 'Assigned') + text('I1', 'Status'), ...legend };
    expect(await facts(await savedParts(await list('table', old)))).toMatchObject({ headings: ['Column F', 'Column G', 'Assigned'], table: 'A1:T4' });
    const { wb } = await patched({ [TASKS]: (xml) => inRows({ 2: text('W2', 'red = hot work') })(xml.replace('<autoFilter ref="A1:U1"/>', '<autoFilter ref="A1:H26"/>')) }); // buttons on some columns of a full plan
    const saved = await savedParts(wb);
    expect([all(saved.get(TASKS), /<autoFilter ref="([^"]*)"/g), cell(saved.get(TASKS), 'V1')]).toEqual([['A1:H26'], undefined]);
    // An empty column the user has put in, in a plan without buttons: Successors stands at the end instead.
    const spacer = await patched({ [TASKS]: (xml) => inRows({ 1: text('V1', 'Successors') })(xml.replace(/<autoFilter [^>]*\/>/, '').replace(/<c r="M\d+"(?:[^>]*\/>|[\s\S]*?<\/c>)/g, '')) });
    expect(cell((await savedParts(spacer.wb)).get(TASKS), 'M1')).toBeUndefined();
  });

  it('a table can’t take them in past dates as headings, merged headings, a name twice, a pivot table, filter buttons or another table: the load says so, and Excel can open the file', async () => {
    const pivot: Parts = { [TASKS_RELS]: relate({ rId8: ['pivotTable', '../pivotTables/pivotTable1.xml'] }), 'xl/pivotTables/pivotTable1.xml': () => '<pivotTableDefinition><location ref="G2:G3"/></pivotTableDefinition>' };
    const merged: Parts = { [TASKS]: before('<dataValidations', '<mergeCells count="1"><mergeCell ref="G1:H1"/></mergeCells>') };
    const buttons: Parts = { [TASKS]: before('<dataValidations', '<autoFilter ref="G1:G3"/>') };
    const cases: [Record<number, string>, Parts?][] = [[bars], [{ 1: text('G1', 'Legend') }, merged], [{ 1: text('G1', 'remarks') }], [legend, pivot], [{ 1: text('G1', 'Trade'), ...legend }, buttons]];
    for (const [beside, parts] of cases) {
      const wb = await list('table', beside, parts);
      const saved = await savedParts(wb);
      const again = (await patched({}, zip(saved))).wb;
      expect([refOf(saved), columnsOf(saved), said(wb), said(again)]).toEqual(['A1:E4', OWN, ...Array(2).fill([expect.stringContaining('don\'t sort the table "List" in Excel')])]);
      if (parts === buttons) expect((await facts(saved)).filter).toBe('G1:G3'); // nor do the buttons of another list take them in
    }
  });

  it('nor can filter buttons reach over another table: the load says so', async () => {
    const wb = await list('filter', { 1: text('G1', 'Trade') + text('H1', 'Rate'), 2: text('G2', 'Welder') + number('H2', 9) }, withTables(TASKS, { Rates: { ref: 'G1:H2', headings: ['Trade', 'Rate'] } }));
    const saved = await savedParts(wb);
    const again = (await patched({}, zip(saved))).wb;
    expect([refOf(saved), (await facts(saved)).filter, said(wb), said(again)]).toEqual(['G1:H2', 'A1:E4', ...Array(2).fill([expect.stringContaining("don't sort the list in Excel")])]);
    // Not in row 1, beside a full plan.
    const full = await patched(withTables(TASKS, { Rates: { ref: 'X5:Y6', headings: ['Trade', 'Rate'] } }, (xml) => inRows({ 5: text('X5', 'Trade') + text('Y5', 'Rate'), 6: text('X6', 'Welder') + number('Y6', 9) })(xml.replace('<autoFilter ref="A1:U1"/>', '<autoFilter ref="A1:U26"/>'))));
    const more = await savedParts(full.wb, (tasks) => tasks.map((t) => ({ ...t, extra: { ...t.extra, Permit: 'P-1' } })));
    expect([refOf(more), all(more.get(TASKS), /<autoFilter ref="([^"]*)"/g)]).toEqual(['X5:Y6', ['A1:U26']]);
  });
});

describe('tables on Resources and Holidays — SPEC §4.4, §4.5, §4.8', () => {
  const people = { 1: text('D1', 'People'), 11: text('A11', 'Total') + '<c r="D11"><f>SUBTOTAL(109,[People])</f><v>54</v></c>' };
  const crew = (totals: boolean) => withTables(RESOURCES, { Crew: { ref: totals ? 'A1:D11' : 'A1:C10', headings: ['Name', 'Type', 'Color', ...(totals ? ['People'] : [])], root: totals ? ' totalsRowCount="1"' : '', filter: totals ? 'A1:D10' : 'A1:C10' } }, totals ? inRows(people) : undefined);
  const newCrew = (tasks: Task[]) => tasks.map((t) => (t.id === 5 ? { ...t, assigned: ['New crew'] } : t));

  it('one over the crews takes in a new one; its totals row is no crew, and stays as it is above a new one: taken in, it would add itself up', async () => {
    expect(refOf(await savedParts((await patched(crew(false))).wb, newCrew))).toBe('A1:C11');
    const { wb } = await patched(crew(true));
    expect(read(wb).plan.resources.map((r) => r.name)).not.toContain('Total');
    for (const change of [(tasks: Task[]) => tasks, newCrew]) {
      const saved = await savedParts(wb, change);
      expect(saved.get(TABLE)).toContain('ref="A1:D11" totalsRowCount="1"><autoFilter ref="A1:D10"/>');
      expect(['A11', 'D11'].map((address) => cell(saved.get(RESOURCES), address))).toEqual([text('A11', 'Total'), '<c r="D11"><f>SUBTOTAL(109,[People])</f><v>54</v></c>']);
      expect(cell(saved.get(RESOURCES), 'A12') !== undefined).toBe(change === newCrew);
    }
  });

  it('one beside the crews stays as it is: neither a new crew nor the column Color, added right of it, is a part of it', async () => {
    const rates = inRows({ 1: text('E1', 'Trade') + text('F1', 'Cost'), 10: text('E10', 'Welder') + number('F10', 1300) });
    const { wb } = await patched(withTables(RESOURCES, { Rates: { ref: 'E1:F10', headings: ['Trade', 'Cost'] } }, (xml) => rates(xml.replace(/<c r="C1"[\s\S]*?<\/c>/, ''))));
    const saved = await savedParts(wb, newCrew);
    expect([refOf(saved), columnsOf(saved)]).toEqual(['E1:F10', ['Trade', 'Cost']]);
  });

  it('a totals row on Holidays is no date, also when its cells are blank: no warning at every opening, no holiday in it', async () => {
    for (const label of [text('A4', 'Total'), '']) {
      const { wb } = await patched(withTables(HOLIDAYS, { Days: { ref: 'A1:C4', headings: ['Date', 'Description', 'Paid'], root: ' totalsRowCount="1"' } }, inRows({ 1: text('C1', 'Paid'), 4: `${label}<c r="C4"><f>SUBTOTAL(103,[Paid])</f><v>0</v></c>` })));
      const r = read(wb);
      expect(r.issues.filter((i) => i.code === 'W_BAD_HOLIDAY')).toEqual([]);
      const saved = unzip(await savedBytes(wb, { ...r, plan: { ...r.plan, holidays: [...r.plan.holidays, { date: '2026-12-31', description: 'New Year’s Eve' }] } }));
      expect([cell(saved.get(HOLIDAYS), 'A4'), cell(saved.get(HOLIDAYS), 'A5')?.includes('<v>46387</v>')]).toEqual([label || undefined, true]);
    }
  });
});
