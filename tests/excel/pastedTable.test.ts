import { describe, expect, it } from 'vitest';
import { parseTable, tableText } from '../../src/excel/clipboardText';
import { dateOrder, type PastedDate } from '../../src/excel/pastedDates';
import { findHeading, guessColumns, hasText, headingCells, namesOf, readDuration, readRows, unitOfHeading, usedColumns, type ColumnUse, type PasteContext, type PastedRow } from '../../src/excel/pastedTable';

// Made-up tables as Excel puts them on the clipboard: `|` between cells, `\\n` a line break inside one.
const cellsOf = (text: string) =>
  text
    .replace(/^\n/, '')
    .split('\n')
    .map((line) => line.split('|').map((cell) => cell.trim().replace(/\\n/g, '\n')));
const pasted = (text: string) => parseTable(tableText(cellsOf(text)));

function read(text: string, given: Partial<PasteContext> = {}, majors?: boolean) {
  const rows = pasted(text);
  const near = given.near ?? '2026-11-02';
  const { order, ask } = dateOrder(rows.flat(), near);
  const ctx: PasteContext = { near, order, people: [], ownColumns: [], ...given };
  const heading = findHeading(rows, ctx);
  const uses = guessColumns(rows, heading, ctx);
  return { ...readRows(rows, heading, uses, ctx, majors), rows: readRows(rows, heading, uses, ctx, majors).rows, uses, heading, ask };
}

const at = ({ date, time }: PastedDate) => `${date}${time === undefined ? '' : ` ${time / 60}h`}`;
/** A row in words: name, Level, No., names, start, finish, duration, links, remarks and what can't be read. */
const said = (r: PastedRow) =>
  [
    r.name,
    r.level !== undefined && `L${r.level}`,
    r.no !== undefined && `#${r.no}`,
    r.assigned.length > 0 && `@${r.assigned.join('+')}`,
    r.start && `from ${at(r.start)}`,
    r.finish && `to ${at(r.finish)}`,
    r.duration !== undefined && `for ${r.duration}`,
    r.predecessors && `after ${r.predecessors}`,
    r.remarks && `(${r.remarks})`,
    ...r.unreadable.map((c) => `?${r.cells[c]!.trim()}`),
  ]
    .filter(Boolean)
    .join(' ');

interface Case {
  what: string;
  text: string;
  with?: Partial<PasteContext>;
  rows: string[];
  nameless?: number;
  headings?: number;
  headingFirst?: boolean;
  /** The dates read both ways, so the dialog asks. */
  ask?: boolean;
}

const CASES: Case[] = [
  {
    what: 'header row, dd-mm-yy dates, plain days',
    text: `
      Activity | Responsible | Duration | Start | Finish
      Erect scaffolding | Team A | 2 | 02-11-26 | 03-11-26
      Open manway | Team B | 1 | 04-11-26 | 04-11-26`,
    rows: [
      'Erect scaffolding @Team A from 2026-11-02 to 2026-11-03 for 2',
      'Open manway @Team B from 2026-11-04 to 2026-11-04 for 1',
    ],
    ask: true,
  },
  {
    what: 'no header: name, days, start, finish',
    text: `
      Erect scaffolding | 2 | 02-11-26 | 03-11-26
      Open manway | 1 | 04-11-26 | 04-11-26
      Clean tray deck | 3 | 05-11-26 | 07-11-26`,
    rows: [
      'Erect scaffolding from 2026-11-02 to 2026-11-03 for 2',
      'Open manway from 2026-11-04 to 2026-11-04 for 1',
      'Clean tray deck from 2026-11-05 to 2026-11-07 for 3',
    ],
    ask: true,
  },
  {
    what: 'title rows above the header',
    text: `
      Shutdown plan rev.2 |  |  |
       |  |  |
      Activity | Duration | Start | Finish
      Erect scaffolding | 2 | 02-11-26 | 03-11-26
      Open manway | 1 | 04-11-26 | 04-11-26`,
    rows: [
      'Erect scaffolding from 2026-11-02 to 2026-11-03 for 2',
      'Open manway from 2026-11-04 to 2026-11-04 for 1',
    ],
    ask: true,
  },
  {
    what: 'a Gantt template with day columns and section rows, #### in a section row',
    text: `
      TASK | RP | PROGRESS | START | DAYS | END |  | M | T | W | T | F | S | S
      Preparation |  |  |  |  | ######## |  |  |  |  |  |  |  |
      Erect scaffolding | Team A | 0% | 02-11-26 | 2 | 03-11-26 |  |  |  |  |  |  |  |
      Open manway | Team B | 0% | 04-11-26 | 1 | 04-11-26 |  |  |  |  |  |  |  |
      Internal work |  |  |  |  | ######## |  |  |  |  |  |  |  |
      Clean tray deck | Team A | 0% | 05-11-26 | 3 | 07-11-26 |  |  |  |  |  |  |  |`,
    rows: [
      'Preparation L1 ?########',
      'Erect scaffolding L2 @Team A from 2026-11-02 to 2026-11-03 for 2',
      'Open manway L2 @Team B from 2026-11-04 to 2026-11-04 for 1',
      'Internal work L1 ?########',
      'Clean tray deck L2 @Team A from 2026-11-05 to 2026-11-07 for 3',
    ],
    headings: 2, headingFirst: true, ask: true,
  },
  {
    what: 'two header rows, Plan / Actual merged over Start and Finish',
    text: `
      No. | Activity | Responsible | Plan |  | Actual |
       |  |  | Start | Finish | Start | Finish
      1 | Erect scaffolding | Team A | 02-11-26 | 03-11-26 |  |
      2 | Open manway | Team B | 04-11-26 | 04-11-26 |  |`,
    rows: [
      'Erect scaffolding #1 @Team A from 2026-11-02 to 2026-11-03',
      'Open manway #2 @Team B from 2026-11-04 to 2026-11-04',
    ],
    ask: true,
  },
  {
    what: 'group headings merged across the row (text sits in the No. cell)',
    text: `
      No | Activity | Duration | Start | Finish
      A. PREPARATION |  |  |  |
      1 | Erect scaffolding | 2 | 02-11-26 | 03-11-26
      B. INTERNAL WORK |  |  |  |
      2 | Clean tray deck | 3 | 05-11-26 | 07-11-26`,
    rows: [
      'A. PREPARATION L1',
      'Erect scaffolding L2 #1 from 2026-11-02 to 2026-11-03 for 2',
      'B. INTERNAL WORK L1',
      'Clean tray deck L2 #2 from 2026-11-05 to 2026-11-07 for 3',
    ],
    headings: 2, headingFirst: true, ask: true,
  },
  {
    what: 'outline numbers 1 / 1.1 / 1.1.2 under "No."',
    text: `
      No. | Activity | Duration | Start | Finish
      1 | Preparation |  |  |
      1.1 | Scaffolding |  |  |
      1.1.1 | Erect inside | 2 | 02-11-26 | 03-11-26
      1.1.2 | Erect outside | 1 | 04-11-26 | 04-11-26
      2 | Close up | 1 | 05-11-26 | 05-11-26`,
    rows: [
      'Preparation L1',
      'Scaffolding L2',
      'Erect inside L3 from 2026-11-02 to 2026-11-03 for 2',
      'Erect outside L3 from 2026-11-04 to 2026-11-04 for 1',
      'Close up L1 from 2026-11-05 to 2026-11-05 for 1',
    ],
    ask: true,
  },
  {
    what: 'outline numbers, no header',
    text: `
      1 | Preparation |  |  |
      1.1 | Erect scaffolding | 2 | 02-11-26 | 03-11-26
      1.2 | Open manway | 1 | 04-11-26 | 04-11-26
      2 | Close up | 1 | 05-11-26 | 05-11-26`,
    rows: [
      'Preparation L1',
      'Erect scaffolding L2 from 2026-11-02 to 2026-11-03 for 2',
      'Open manway L2 from 2026-11-04 to 2026-11-04 for 1',
      'Close up L1 from 2026-11-05 to 2026-11-05 for 1',
    ],
    ask: true,
  },
  {
    what: 'durations "2 days", "2 d", "0.5"',
    text: `
      Activity | Duration
      Erect scaffolding | 2 days
      Open manway | 2 d
      Gas test | 0.5`,
    rows: [
      'Erect scaffolding for 2',
      'Open manway for 2',
      'Gas test for 0.5',
    ],
  },
  {
    what: 'header "Duration (hrs)" with plain numbers, days plan',
    text: `
      Activity | Duration (hrs) | Start
      Erect scaffolding | 16 | 02-11-26
      Gas test | 4 | 04-11-26`,
    rows: [
      'Erect scaffolding from 2026-11-02 ?16',
      'Gas test from 2026-11-04 ?4',
    ],
    ask: true,
  },
  {
    what: 'header "Duration (days)" with plain numbers, hours plan (8 h)',
    text: `
      Activity | Duration (days) | Start
      Erect scaffolding | 2 | 02-11-26
      Gas test | 0.5 | 04-11-26`,
    with: { hoursPerDay: 8 },
    rows: [
      'Erect scaffolding from 2026-11-02 for 16',
      'Gas test from 2026-11-04 for 4',
    ],
    ask: true,
  },
  {
    what: 'MS Project: US dates with the weekday',
    text: `
      Task Name | Duration | Start | Finish | Predecessors | Resource Names
      Erect scaffolding | 2 days | Mon 11/2/26 | Tue 11/3/26 |  | Team A
      Open manway | 1 day | Wed 11/4/26 | Wed 11/4/26 | 1 | Team B`,
    rows: [
      'Erect scaffolding @Team A from 2026-11-02 to 2026-11-03 for 2',
      'Open manway @Team B from 2026-11-04 to 2026-11-04 for 1 after 1',
    ],
  },
  {
    what: 'US dates, one day above 12',
    text: `
      Activity | Start | Finish
      Erect scaffolding | 11/2/2026 | 11/3/2026
      Clean tray deck | 11/12/2026 | 11/14/2026`,
    rows: [
      'Erect scaffolding from 2026-11-02 to 2026-11-03',
      'Clean tray deck from 2026-11-12 to 2026-11-14',
    ],
  },
  {
    what: 'Buddhist years, 4 digits',
    text: `
      กิจกรรม | วันที่เริ่ม | วันที่สิ้นสุด
      ติดตั้งนั่งร้าน | 2/11/2569 | 3/11/2569
      เปิดแมนเวย์ | 4/11/2569 | 4/11/2569`,
    rows: [
      'ติดตั้งนั่งร้าน from 2026-11-02 to 2026-11-03',
      'เปิดแมนเวย์ from 2026-11-04 to 2026-11-04',
    ],
    ask: true,
  },
  {
    what: 'Buddhist years, 2 digits, numbers only (02/11/69)',
    text: `
      กิจกรรม | วันที่เริ่ม | วันที่สิ้นสุด
      ติดตั้งนั่งร้าน | 02/11/69 | 03/11/69
      เปิดแมนเวย์ | 04/11/69 | 04/11/69`,
    rows: [
      'ติดตั้งนั่งร้าน from 2026-11-02 to 2026-11-03',
      'เปิดแมนเวย์ from 2026-11-04 to 2026-11-04',
    ],
    ask: true,
  },
  {
    what: 'Thai months, 2-digit Buddhist year',
    text: `
      กิจกรรม | วันที่เริ่ม | วันที่สิ้นสุด
      ติดตั้งนั่งร้าน | 2 พ.ย. 69 | 3 พ.ย. 69`,
    rows: [
      'ติดตั้งนั่งร้าน from 2026-11-02 to 2026-11-03',
    ],
  },
  {
    what: 'Thai month with dashes (d-mmm-yy on Thai regional settings), weekday prefix, Thai digits',
    text: `
      กิจกรรม | วันที่เริ่ม
      ติดตั้งนั่งร้าน | 2-พ.ย.-69
      เปิดแมนเวย์ | พ. 4 พ.ย. 69
      ทำความสะอาด | ๕ พ.ย. ๖๙`,
    rows: [
      'ติดตั้งนั่งร้าน from 2026-11-02',
      'เปิดแมนเวย์ from 2026-11-04',
      'ทำความสะอาด from 2026-11-05',
    ],
  },
  {
    what: 'Thai header',
    text: `
      ลำดับ | รายการ | ผู้รับผิดชอบ | วันที่เริ่ม | วันที่แล้วเสร็จ | จำนวนวัน
      1 | ติดตั้งนั่งร้าน | ทีม ก | 02-11-26 | 03-11-26 | 2
      2 | เปิดแมนเวย์ | ทีม ข | 04-11-26 | 04-11-26 | 1`,
    rows: [
      'ติดตั้งนั่งร้าน #1 @ทีม ก from 2026-11-02 to 2026-11-03 for 2',
      'เปิดแมนเวย์ #2 @ทีม ข from 2026-11-04 to 2026-11-04 for 1',
    ],
    ask: true,
  },
  {
    what: 'd-mmm dates without a year, across New Year',
    text: `
      Activity | Start | Finish
      Erect scaffolding | 28-Dec | 30-Dec
      Open manway | 4-Jan | 5-Jan`,
    with: { near: '2026-12-21' },
    rows: [
      'Erect scaffolding from 2026-12-28 to 2026-12-30',
      'Open manway from 2027-01-04 to 2027-01-05',
    ],
  },
  {
    what: 'mmm-yy format: the day is not shown',
    text: `
      Activity | Start
      Order gaskets | Nov-26
      Erect scaffolding | 02-Nov-26`,
    rows: [
      'Order gaskets ?Nov-26',
      'Erect scaffolding from 2026-11-02',
    ],
  },
  {
    what: 'Primavera: dates with a time and its marks',
    text: `
      Activity ID | Activity Name | Original Duration | Start | Finish
      A-1 | Erect scaffolding | 2 | 02-Nov-26 08:00 | 03-Nov-26 17:00
      A-2 | Open manway | 1 | 04-Nov-26 08:00* | 04-Nov-26 17:00`,
    rows: [
      'Erect scaffolding from 2026-11-02 8h to 2026-11-03 17h for 2',
      'Open manway from 2026-11-04 8h to 2026-11-04 17h for 1',
    ],
  },
  {
    what: 'date columns too narrow (########): the dialog says so',
    text: `
      Activity | Duration | Start | Finish
      Erect scaffolding | 2 | ######## | ########
      Open manway | 1 | ######## | ########`,
    rows: [
      'Erect scaffolding for 2 ?######## ?########',
      'Open manway for 1 ?######## ?########',
    ],
  },
  {
    what: 'formula errors: #REF! in the name, #N/A in Responsible',
    text: `
      Activity | Responsible | Duration
      Erect scaffolding | Team A | 2
      #REF! | Team B | 1
      Open manway | #N/A | 1`,
    rows: [
      'Erect scaffolding @Team A for 2',
      'Open manway for 1 ?#N/A',
    ],
    nameless: 1,
  },
  {
    what: 'inch marks inside names, no line break (Excel leaves them raw)',
    text: `
      Activity | Duration
      Replace 6" valve | 1
      Fit 8" x 6" reducer | 2`,
    rows: [
      'Replace 6" valve for 1',
      'Fit 8" x 6" reducer for 2',
    ],
  },
  {
    what: 'a cell with a line break and an inch mark',
    text: `
      Activity | Duration
      Remove 6" valve\\nand fit blind | 1
      Open manway | 2`,
    rows: [
      'Remove 6" valve and fit blind for 1',
      'Open manway for 2',
    ],
  },
  {
    what: 'no header, equipment tag before the activity',
    text: `
      P-1A | Overhaul feed pump | 5 | 02-11-26 | 06-11-26
      E-2 | Clean, test and box up | 4 | 03-11-26 | 06-11-26
      V-3 | Inspect internals | 2 | 04-11-26 | 05-11-26`,
    rows: [
      'Overhaul feed pump from 2026-11-02 to 2026-11-06 for 5',
      'Clean, test and box up from 2026-11-03 to 2026-11-06 for 4',
      'Inspect internals from 2026-11-04 to 2026-11-05 for 2',
    ],
    ask: true,
  },
  {
    what: 'no header, an equipment name merged down over its activities',
    text: `
      Feed pump | Isolate and drain | 1 | 02-11-26 | 02-11-26
       | Replace seal | 2 | 03-11-26 | 04-11-26
       | Align and test | 1 | 05-11-26 | 05-11-26`,
    rows: [
      'Isolate and drain from 2026-11-02 to 2026-11-02 for 1',
      'Replace seal from 2026-11-03 to 2026-11-04 for 2',
      'Align and test from 2026-11-05 to 2026-11-05 for 1',
    ],
    ask: true,
  },
  {
    what: 'no header, predecessors before the duration, no dates',
    text: `
      1 | Erect scaffolding |  | 2
      2 | Open manway | 1 | 1
      3 | Clean tray deck | 2 | 3
      4 | Inspect internals | 3 | 2`,
    rows: [
      'Erect scaffolding',
      'Open manway',
      'Clean tray deck',
      'Inspect internals',
    ],
  },
  {
    what: '"Resource" is a head count',
    text: `
      Activity | Resource | Duration
      Erect scaffolding | 6 | 2
      Open manway | 4 | 1`,
    rows: [
      'Erect scaffolding for 2',
      'Open manway for 1',
    ],
  },
  {
    what: '"Scope" is the work description',
    text: `
      Equipment | Scope | Start | Finish
      P-1A | Overhaul feed pump | 02-11-26 | 06-11-26
      E-2 | Clean tube bundle | 03-11-26 | 06-11-26`,
    rows: [
      'Overhaul feed pump from 2026-11-02 to 2026-11-06',
      'Clean tube bundle from 2026-11-03 to 2026-11-06',
    ],
    ask: true,
  },
  {
    what: 'no header, the first task is called "Start"',
    text: `
      Start | 0 | 02-11-26 | 02-11-26
      Erect scaffolding | 2 | 02-11-26 | 03-11-26
      Open manway | 1 | 04-11-26 | 04-11-26`,
    rows: [
      'Start from 2026-11-02 to 2026-11-02 for 0',
      'Erect scaffolding from 2026-11-02 to 2026-11-03 for 2',
      'Open manway from 2026-11-04 to 2026-11-04 for 1',
    ],
    ask: true,
  },
  {
    what: 'repeated step names per equipment, no header',
    text: `
      P-1A | Isolate and drain | 02-11-26 | 02-11-26
      P-1A | Replace seal | 03-11-26 | 04-11-26
      P-1B | Isolate and drain | 04-11-26 | 04-11-26
      P-1B | Replace seal | 05-11-26 | 06-11-26`,
    rows: [
      'Isolate and drain from 2026-11-02 to 2026-11-02',
      'Replace seal from 2026-11-03 to 2026-11-04',
      'Isolate and drain from 2026-11-04 to 2026-11-04',
      'Replace seal from 2026-11-05 to 2026-11-06',
    ],
    ask: true,
  },
  {
    what: '"-" for nothing (typed, or a zero in accounting format)',
    text: `
      Activity | Responsible | Duration
      Erect scaffolding | Team A | 2
      Hold point | - | -`,
    rows: [
      'Erect scaffolding @Team A for 2',
      'Hold point',
    ],
  },
  {
    what: 'blank spacer rows',
    text: `
      Activity | Duration | Start
      Erect scaffolding | 2 | 02-11-26
       |  |
      Open manway | 1 | 04-11-26
       |  |
      Clean tray deck | 3 | 05-11-26`,
    rows: [
      'Erect scaffolding from 2026-11-02 for 2',
      'Open manway from 2026-11-04 for 1',
      'Clean tray deck from 2026-11-05 for 3',
    ],
    ask: true,
  },
  {
    what: 'a Plan row and an Actual row per task',
    text: `
      Activity |  | Start | Finish
      Erect scaffolding | Plan | 02-11-26 | 03-11-26
       | Actual | 02-11-26 | 04-11-26
      Open manway | Plan | 04-11-26 | 04-11-26
       | Actual |  |`,
    rows: [
      'Erect scaffolding from 2026-11-02 to 2026-11-03',
      'Open manway from 2026-11-04 to 2026-11-04',
    ],
    nameless: 2, ask: true,
  },
  {
    what: 'thousands separator in a number column',
    text: `
      Activity | Duration
      Order long-lead parts | 1,200
      Erect scaffolding | 2`,
    rows: [
      'Order long-lead parts ?1,200',
      'Erect scaffolding for 2',
    ],
  },
  {
    what: 'date ranges in one cell',
    text: `
      Activity | Start
      Erect scaffolding | 2-4 Nov 26
      Open manway | 04-11-26`,
    rows: [
      'Erect scaffolding ?2-4 Nov 26',
      'Open manway from 2026-11-04',
    ],
    ask: true,
  },
  {
    what: 'header names with a dot or a line break',
    text: `
      No. | Activity | Start\\ndate | Finish\\ndate | Dur.
      1 | Erect scaffolding | 02-11-26 | 03-11-26 | 2
      2 | Open manway | 04-11-26 | 04-11-26 | 1`,
    rows: [
      'Erect scaffolding #1 from 2026-11-02 to 2026-11-03 for 2',
      'Open manway #2 from 2026-11-04 to 2026-11-04 for 1',
    ],
    ask: true,
  },
  {
    what: 'Description is the equipment, Activity is the work',
    text: `
      Tag | Description | Activity | Start
      P-1A | Feed pump | Replace seal | 02-11-26
      P-1A | Feed pump | Align and test | 03-11-26`,
    rows: [
      'Replace seal from 2026-11-02',
      'Align and test from 2026-11-03',
    ],
    ask: true,
  },
  {
    what: 'dates that contradict each other: one order for all',
    text: `
      Activity | Start
      Erect scaffolding | 13/11/26
      Open manway | 11/14/26
      Clean tray deck | 3/4/26`,
    rows: [
      'Erect scaffolding from 2026-11-13',
      'Open manway ?11/14/26',
      'Clean tray deck from 2026-04-03',
    ],
    ask: true,
  },
  {
    what: 'no header: No. | Qty | Description | Remark',
    text: `
      1 | 2 | Replace gasket | Spiral wound
      2 | 4 | Replace bolts | Coated
      3 | 1 | Replace seal | Vendor kit`,
    rows: [
      'Replace gasket',
      'Replace bolts',
      'Replace seal',
    ],
  },
  {
    what: 'header with a date per day to the right, "1" marks as bars',
    text: `
      Activity | Days | Start | Finish | 2-Nov | 3-Nov | 4-Nov
      Erect scaffolding | 2 | 02-11-26 | 03-11-26 | 1 | 1 |
      Open manway | 1 | 04-11-26 | 04-11-26 |  |  | 1`,
    rows: [
      'Erect scaffolding from 2026-11-02 to 2026-11-03 for 2',
      'Open manway from 2026-11-04 to 2026-11-04 for 1',
    ],
    ask: true,
  },
  {
    what: 'outline 1.0 / 1.1 / 2.0',
    text: `
      Item | Description | Days | Start
      1.0 | Preparation |  |
      1.1 | Erect scaffolding | 2 | 02-11-26
      2.0 | Internal work |  |
      2.1 | Clean tray deck | 3 | 05-11-26`,
    rows: [
      'Preparation L1',
      'Erect scaffolding L2 from 2026-11-02 for 2',
      'Internal work L1',
      'Clean tray deck L2 from 2026-11-05 for 3',
    ],
    ask: true,
  },
  {
    what: 'no header, days and man-hours with decimals: no outline, no guess',
    text: `
      Erect scaffolding | 1.5 | 12.5
      Open manway | 0.5 | 4
      Clean tray deck | 3 | 36.5`,
    rows: [
      'Erect scaffolding',
      'Open manway',
      'Clean tray deck',
    ],
  },
  {
    what: 'section letters in No., title in Activity',
    text: `
      No. | Activity | Days | Start
      A | PREPARATION |  |
      1 | Erect scaffolding | 2 | 02-11-26
      2 | Open manway | 1 | 04-11-26
      B | INTERNAL WORK |  |
      1 | Clean tray deck | 3 | 05-11-26`,
    rows: [
      'PREPARATION L1',
      'Erect scaffolding L2 #1 from 2026-11-02 for 2',
      'Open manway L2 #2 from 2026-11-04 for 1',
      'INTERNAL WORK L1',
      'Clean tray deck L2 #1 from 2026-11-05 for 3',
    ],
    headings: 2, headingFirst: true, ask: true,
  },
  {
    what: 'no header: Activity | Contractor | Men | Start | Finish',
    text: `
      Seal repair | ScaffCo | 6 | 02-11-26 | 03-11-26
      Dry out | ACME | 4 | 04-11-26 | 10-11-26
      Leak test | ACME | 3 | 11-11-26 | 11-11-26`,
    rows: [
      'Seal repair from 2026-11-02 to 2026-11-03',
      'Dry out from 2026-11-04 to 2026-11-10',
      'Leak test from 2026-11-11 to 2026-11-11',
    ],
    ask: true,
  },
  {
    what: 'no header: rows of a plan file, predecessors before the dates',
    text: `
      Clean drum | ACME | 12 | 02-Nov-26 | 3 | 04-Nov-26
      Fit new gasket | ColdWorks | 13 | 05-Nov-26 | 1 | 05-Nov-26
      Feed in | ACME | 14 | 06-Nov-26 | 0 | 06-Nov-26`,
    rows: [
      'Clean drum from 2026-11-02 to 2026-11-04 for 3',
      'Fit new gasket from 2026-11-05 to 2026-11-05 for 1',
      'Feed in from 2026-11-06 to 2026-11-06 for 0',
    ],
  },
  {
    what: 'no header: days worked out as End minus Start, so the dates stay',
    text: `
      Clean tray deck | 4 | 02-11-26 | 06-11-26
      Close manway | 2 | 07-11-26 | 09-11-26`,
    rows: [
      'Clean tray deck from 2026-11-02 to 2026-11-06',
      'Close manway from 2026-11-07 to 2026-11-09',
    ],
    ask: true,
  },
  {
    what: 'a header row with names nobody listed',
    text: `
      Work step | Gang | From | To
      Clean drum | Crew B | 02-11-26 | 03-11-26
      Leak test | Crew B | 04-11-26 | 04-11-26`,
    rows: [
      'Clean drum from 2026-11-02 to 2026-11-03',
      'Leak test from 2026-11-04 to 2026-11-04',
    ],
    ask: true,
  },
  {
    what: 'From and To beside names the app knows',
    text: `
      Activity | From | To | Days
      Clean drum | 02-11-26 | 03-11-26 | 2
      Leak test | 04-11-26 | 04-11-26 | 1`,
    rows: ['Clean drum from 2026-11-02 to 2026-11-03 for 2', 'Leak test from 2026-11-04 to 2026-11-04 for 1'],
    ask: true,
  },
  {
    what: 'dates under names nobody listed: the start and the finish, not lost unseen',
    text: `
      Activity | Responsible | Commencement | Target | Men
      Clean drum | Crew B | 02-11-26 | 13-11-26 | 6
      Leak test | Crew B | 04-11-26 | 14-11-26 | 2`,
    rows: ['Clean drum @Crew B from 2026-11-02 to 2026-11-13', 'Leak test @Crew B from 2026-11-04 to 2026-11-14'],
  },
  {
    what: 'a start by name: another date is not taken for the finish',
    text: `
      Activity | Start | Delivery
      Clean drum | 02-11-26 | 20-10-26
      Leak test | 04-11-26 | 21-10-26`,
    rows: ['Clean drum from 2026-11-02', 'Leak test from 2026-11-04'],
  },
  {
    what: 'whole rows with day letters, an empty row between groups',
    text: `
      Shutdown work list |  |  |  |  |  |  |
       |  |  |  |  |  |  |
      No. | Activity | Contractor | Start | Finish | Days | M | T
      1 | Install scaffolding | ScaffCo | 02-11-26 | 03-11-26 | 2 |  |
       |  |  |  |  |  |  |
      2 | Replace gasket | ACME | 04-11-26 | 04-11-26 | 1 |  |`,
    rows: [
      'Install scaffolding #1 @ScaffCo from 2026-11-02 to 2026-11-03 for 2',
      'Replace gasket #2 @ACME from 2026-11-04 to 2026-11-04 for 1',
    ],
    ask: true,
  },
  {
    what: 'group headings in the list, dates only on activities',
    text: `
      Activity | Start | Finish
      PREPARATION |  |
      Install scaffolding | 02-11-26 | 03-11-26
      INSPECTION |  |
      Leak test | 04-11-26 | 04-11-26`,
    rows: [
      'PREPARATION L1',
      'Install scaffolding L2 from 2026-11-02 to 2026-11-03',
      'INSPECTION L1',
      'Leak test L2 from 2026-11-04 to 2026-11-04',
    ],
    headings: 2, headingFirst: true, ask: true,
  },
  {
    what: 'an undated activity in the middle is no major task by itself',
    text: `
      Activity | Start | Finish
      Install scaffolding | 02-11-26 | 03-11-26
      Order gaskets |  |
      Leak test | 04-11-26 | 04-11-26`,
    rows: [
      'Install scaffolding from 2026-11-02 to 2026-11-03',
      'Order gaskets',
      'Leak test from 2026-11-04 to 2026-11-04',
    ],
    headings: 1, ask: true,
  },
  {
    what: 'known assignee in a sheet without headings',
    text: `
      T-1 | Install scaffolding | ScaffCo | 02-11-26
      T-2 | Replace gasket | ACME | 04-11-26`,
    with: { people: ['ScaffCo', 'ACME'] },
    rows: [
      'Install scaffolding @ScaffCo from 2026-11-02',
      'Replace gasket @ACME from 2026-11-04',
    ],
    ask: true,
  },
  {
    what: 'a first task whose dates are TBA is no heading row',
    text: `
      Order gaskets | TBA | TBA
      Clean drum | 02-11-26 | 03-11-26
      Leak test | 04-11-26 | 04-11-26`,
    rows: [
      'Order gaskets ?TBA ?TBA',
      'Clean drum from 2026-11-02 to 2026-11-03',
      'Leak test from 2026-11-04 to 2026-11-04',
    ],
    ask: true,
  },
  {
    what: 'one date column under an unknown heading: the dialog has the box for it',
    text: `
      Work step | When
      Clean drum | 02-11-26
      Leak test | 04-11-26`,
    rows: [
      'Work step ?When',
      'Clean drum from 2026-11-02',
      'Leak test from 2026-11-04',
    ],
    ask: true,
  },
  {
    what: 'a list that starts with a merged heading and has no column names',
    text: `
      A. PREPARATION |  |  |
      1 | Install scaffolding | 02-11-26 | 03-11-26
      2 | Replace gasket | 04-11-26 | 04-11-26`,
    rows: [
      'A. PREPARATION L1',
      'Install scaffolding L2 from 2026-11-02 to 2026-11-03',
      'Replace gasket L2 from 2026-11-04 to 2026-11-04',
    ],
    headings: 1, headingFirst: true, ask: true,
  },
];

describe('a table copied from Excel (SPEC §7.15)', () => {
  it.each(CASES)('$what', ({ text, with: given, rows, nameless = 0, headings = 0, headingFirst = false, ask = false }) => {
    const result = read(text, given);
    expect(result.rows.map(said)).toEqual(rows);
    expect(result).toMatchObject({ nameless, headings, headingFirst, ask });
  });

  it('reads one order and one heading row for the whole table', () => {
    const { heading, uses } = read(`
      Shutdown list | | |
      No. | Activity | Plan |
      | | Start | Finish
      1 | Leak test | 02-Nov-26 | 03-Nov-26`);
    expect(heading).toEqual({ first: 1, last: 2 });
    expect(uses).toEqual(['id', 'name', 'plannedStart', 'plannedFinish']);
  });

  it('takes headings that are the plan’s own columns, and keeps codes as text', () => {
    const { uses, rows } = read(
      `
      Activity | Area | Tag | Cost
      Leak test | 007 | 12 | -3.5
      Dry out | North | 1e3 |`,
      { ownColumns: ['Area', 'tag', 'Cost '] },
    );
    expect(uses).toEqual(['name', 'extra:Area', 'extra:tag', 'extra:Cost ']);
    expect(rows.map((r) => r.extra)).toEqual([{ Area: '007', tag: 12, 'Cost ': -3.5 }, { Area: 'North', tag: '1e3' }]);
  });

  it('sets progress and actual dates aside: a pasted task starts as a new one', () => {
    const { uses } = read(`
      Activity | Planned Start | Actual Start | Progress | Status
      Leak test | 02-Nov-26 | 02-Nov-26 | 50% | On track`);
    expect(uses).toEqual(['name', 'plannedStart', '', '', '']);
  });

  it('takes rows with only a name for major tasks when the user says so, or not', () => {
    const text = `
      Activity | Start
      PREPARATION |
      Leak test | 02-Nov-26
      Order gaskets |
      Dry out | 03-Nov-26`;
    expect(read(text).rows.map((r) => r.level)).toEqual([1, 2, 1, 2]);
    expect(read(text, {}, false).rows.map((r) => r.level)).toEqual([undefined, undefined, undefined, undefined]);
    expect(read(text, {}, false).headings).toBe(2); // the box is still there to tick
  });

  it('reads a Level column, and no Level from 1.5 days left of nothing', () => {
    expect(read(`
      Level | Task | Start
      1 | Pump overhaul |
      2 | Replace seal | 02-Nov-26
      9 | Align and test | 03-Nov-26`).rows.map(said)).toEqual(['Pump overhaul L1', 'Replace seal L2 from 2026-11-02', 'Align and test L8 from 2026-11-03']);
  });

  it('reads the lag of an MS Project link', () => {
    const links = read(`
      ID | Task Name | Duration | Predecessors
      1 | Erect scaffolding | 2 days |
      2 | Open manway | 1 day | 1FS+2 days
      3 | Clean tray deck | 1 day | 1SS-1 day; 2FF+3 hrs, 2`).rows.map((r) => r.predecessors);
    expect(links).toEqual(['', '1FS+2d', '1SS-1d; 2FF+3h, 2']);
  });

  it('splits assignees, and leaves out a head count', () => {
    expect(read(`
      Activity | Resource Names
      Erect scaffolding | Team A, Team B
      Open manway | Team B;Team C; 4`).rows.map((r) => r.assigned)).toEqual([['Team A', 'Team B'], ['Team B', 'Team C']]);
  });

  it('has no task names in dates and numbers', () => {
    const ctx: PasteContext = { near: '2026-11-02', order: 'dmy', people: [], ownColumns: [] };
    expect(hasText(pasted('02-11-26 | 03-11-26\n04-11-26 | 05-11-26'), ctx)).toBe(false);
    expect(hasText(pasted('2 | 02-11-26\n1 | #REF!'), ctx)).toBe(false);
    expect(hasText(pasted('Leak test | 02-11-26'), ctx)).toBe(true);
  });

  it('gives no rows while no column is Task', () => {
    const rows = pasted('Leak test | 02-11-26\nDry out | 03-11-26');
    const none: ColumnUse[] = ['', 'plannedStart'];
    expect(readRows(rows, undefined, none, { near: '2026-11-02', order: 'dmy', people: [], ownColumns: [] })).toEqual({ rows: [], nameless: 0, headings: 0, headingFirst: false });
  });

  it('shows the columns with something below the heading', () => {
    const rows = pasted('Activity | Note | Start\nLeak test | | 02-Nov-26');
    expect(usedColumns(rows, { first: 0, last: 0 })).toEqual([0, 2]);
    expect(headingCells(rows, { first: 0, last: 0 })).toEqual(['Activity', 'Note', 'Start']);
    expect(headingCells(rows, undefined)).toEqual(['', '', '']);
  });
});

describe('column names and durations (SPEC §7.15)', () => {
  it('compares names without case, spaces, parentheses and a final mark', () => {
    const field = (heading: string) => namesOf(heading)[0]?.field;
    expect(['START DATE', 'Start\nDate:', 'Planned Start (plan)', ' วันที่เริ่ม '].map(field)).toEqual(['plannedStart', 'plannedStart', 'plannedStart', 'plannedStart']);
    expect(field('Item')).toBe('id'); // over numbers; over text it is the task (second)
    expect(namesOf('Item').map((n) => n.field)).toContain('name');
    expect(namesOf('Scope').map((n) => n.field)).toEqual(['name']); // never the plan's Scope
    expect(namesOf('Work step')).toEqual([]);
  });

  it('reads a duration’s unit from the cell, then from the heading', () => {
    expect(['Duration (hrs)', 'Hours', 'จำนวนชั่วโมง', 'ระยะเวลา (ชม.)'].map(unitOfHeading)).toEqual(['h', 'h', 'h', 'h']);
    expect(['Duration (days)', 'Days', 'จำนวนวัน', 'ระยะเวลา (วัน)'].map(unitOfHeading)).toEqual(['d', 'd', 'd', 'd']);
    expect(['Duration', 'ระยะเวลา', 'Duration (plan)'].map(unitOfHeading)).toEqual([undefined, undefined, undefined]);
    expect([readDuration('2 days'), readDuration('1,5'), readDuration('0.3'), readDuration('0')]).toEqual([2, 1.5, 0.5, 0]);
    expect([readDuration('2', 8, 'd'), readDuration('2 h', 8, 'd'), readDuration('2 days', 8), readDuration('2', 8)]).toEqual([16, 2, 16, 2]);
    expect([readDuration('16 hrs'), readDuration('16', undefined, 'h'), readDuration('1,200'), readDuration('-2'), readDuration('TBA'), readDuration('9999')]).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
  });
});
