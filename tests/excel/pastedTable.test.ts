import { describe, expect, it } from 'vitest';
import { createCalendar } from '../../src/engine/calendar';
import { parseTable, tableText } from '../../src/excel/clipboardText';
import { dateOrder, type PastedDate } from '../../src/excel/pastedDates';
import { findHeading, headingBands, headingCells, namesOf, readDuration, unitOfHeading, usedColumns, type ColumnUse, type PasteContext } from '../../src/excel/pastedHeadings';
import { guessColumns, hasText, readRows, type PastedRow } from '../../src/excel/pastedTable';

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
  {
    what: 'names in two languages in one cell',
    text: `
      No. / ลำดับ | Activity\\nกิจกรรม | Responsible / ผู้รับผิดชอบ | Start / เริ่ม | Finish / เสร็จ
      1 | Leak test | Crew B | 02-Nov-26 | 03-Nov-26
      2 | Dry out | Crew C | 04-Nov-26 | 04-Nov-26`,
    rows: ['Leak test #1 @Crew B from 2026-11-02 to 2026-11-03', 'Dry out #2 @Crew C from 2026-11-04 to 2026-11-04'],
  },
  {
    what: 'เริ่ม and เสร็จ: the finish is not lost',
    text: `
      ลำดับ | กิจกรรม | ผู้รับผิดชอบ | เริ่ม | เสร็จ
      1 | ติดตั้งนั่งร้าน | ทีม ก | 2 พ.ย. 69 | 4 พ.ย. 69
      2 | เปิดแมนเวย์ | ทีม ข | 5 พ.ย. 69 | 5 พ.ย. 69`,
    rows: ['ติดตั้งนั่งร้าน #1 @ทีม ก from 2026-11-02 to 2026-11-04', 'เปิดแมนเวย์ #2 @ทีม ข from 2026-11-05 to 2026-11-05'],
  },
  {
    what: 'dates nobody can read: red under Start and Finish, not two columns left out unseen',
    text: `
      No. | Activity | Responsible | Start | Finish
      1 | Leak test | Crew B | 2/11 | 3/11
      2 | Dry out | Crew B | Mon-02-Nov-26 | Nov 4`,
    rows: ['Leak test #1 @Crew B ?2/11 ?3/11', 'Dry out #2 @Crew B ?Mon-02-Nov-26 ?Nov 4'],
  },
  {
    what: 'names over values that say something else: still the names',
    text: `
      Activity | Start | Finish
      Leak test | Day 1 | Day 2
      Dry out | 08:00 | 10:00`,
    rows: ['Leak test', 'Dry out'],
  },
  {
    what: '#### among other texts under Start',
    text: `
      Activity | Start | Days
      Leak test | ######## | 1
      Dry out | TBA | 2`,
    rows: ['Leak test for 1 ?########', 'Dry out for 2 ?TBA'],
  },
  {
    what: 'a date with a time in October, and a Thai time with a dot',
    text: `
      Activity | Start | Finish
      Leak test | 1-Oct 08:00 | 1-Oct 12:00
      Dry out | 2 ต.ค. 69 08.00 น. | 2 ต.ค. 69 17.00 น.`,
    with: { near: '2026-10-01' },
    rows: ['Leak test from 2026-10-01 8h to 2026-10-01 12h', 'Dry out from 2026-10-02 8h to 2026-10-02 17h'],
  },
  {
    what: 'Actual before Plan: the planned pair is the plan',
    text: `
       |  | Actual |  | Plan |
      No. | Activity | Start | Finish | Start | Finish
      1 | Leak test | 03-Nov-26 | 05-Nov-26 | 02-Nov-26 | 03-Nov-26
      2 | Dry out | 06-Nov-26 | 07-Nov-26 | 04-Nov-26 | 05-Nov-26`,
    rows: ['Leak test #1 from 2026-11-02 to 2026-11-03', 'Dry out #2 from 2026-11-04 to 2026-11-05'],
  },
  {
    what: 'one planned and one actual date: the actual one is no finish',
    text: `
      Activity | Plan Date | Actual Date
      Leak test | 02-Nov-26 | 04-Nov-26
      Dry out | 05-Nov-26 |`,
    rows: ['Leak test from 2026-11-02', 'Dry out from 2026-11-05'],
  },
  {
    what: 'a title with the word Actual right above the names',
    text: `
      Actual work plan of pump 1 |  |  |
      No. | Activity | Start | Finish
      1 | Leak test | 02-Nov-26 | 03-Nov-26`,
    rows: ['Leak test #1 from 2026-11-02 to 2026-11-03'],
  },
  {
    what: 'a first task called Start, by Contractor, is no second row of names',
    text: `
      No. | Activity | Responsible | Start | Days
      1 | Start | Contractor | 02-Nov-26 | 0
      2 | Leak test | Crew B | 02-Nov-26 | 3`,
    rows: ['Start #1 @Contractor from 2026-11-02 for 0', 'Leak test #2 @Crew B from 2026-11-02 for 3'],
  },
  {
    what: 'a total and a note under outline numbers: the outline stays, the note is at the top',
    text: `
      No. | Activity | Days | Start
      1 | Preparation | 3 | 02-Nov-26
      1.1 | Erect scaffolding | 2 | 02-Nov-26
      1.2 | Open manway | 1 | 04-Nov-26
      2 | Clean | 3 | 05-Nov-26
      2.1 | Clean inside | 3 | 05-Nov-26
      Total |  | 6 |
      Note: weather may change |  |  |`,
    rows: [
      'Preparation L1 from 2026-11-02 for 3',
      'Erect scaffolding L2 from 2026-11-02 for 2',
      'Open manway L2 from 2026-11-04 for 1',
      'Clean L1 from 2026-11-05 for 3',
      'Clean inside L2 from 2026-11-05 for 3',
      'Note: weather may change L1',
    ],
    nameless: 1,
  },
  {
    what: 'titles merged over outline numbers that start again: each title has its outline',
    text: `
      No. | Activity | Start | Finish
      PUMP 1 |  |  |
      1 | Preparation |  |
      1.1 | Erect scaffolding | 02-Nov-26 | 03-Nov-26
      2 | Clean | 05-Nov-26 | 07-Nov-26
      PUMP 2 |  |  |
      1 | Preparation |  |
      1.1 | Erect scaffolding | 08-Nov-26 | 09-Nov-26`,
    rows: [
      'PUMP 1 L1',
      'Preparation L2',
      'Erect scaffolding L3 from 2026-11-02 to 2026-11-03',
      'Clean L2 from 2026-11-05 to 2026-11-07',
      'PUMP 2 L1',
      'Preparation L2',
      'Erect scaffolding L3 from 2026-11-08 to 2026-11-09',
    ],
  },
  {
    what: 'titles over 1.1, 1.2, 2.1: they are the 1 and the 2',
    text: `
      No. | Activity | Start | Finish
      A. PREPARATION |  |  |
      1.1 | Erect scaffolding | 02-Nov-26 | 03-Nov-26
      1.2 | Open manway | 04-Nov-26 | 04-Nov-26
      B. WORK |  |  |
      2.1 | Clean | 05-Nov-26 | 07-Nov-26`,
    rows: [
      'A. PREPARATION L1',
      'Erect scaffolding L2 from 2026-11-02 to 2026-11-03',
      'Open manway L2 from 2026-11-04 to 2026-11-04',
      'B. WORK L1',
      'Clean L2 from 2026-11-05 to 2026-11-07',
    ],
  },
  {
    what: 'section letters over outline numbers',
    text: `
      No. | Activity | Days
      A | PREPARATION |
      1 | Scaffolding | 3
      1.1 | Erect inside | 2
      1.2 | Erect outside | 1
      B. | WORK | 6
      1 | Clean | 3`,
    rows: ['PREPARATION L1', 'Scaffolding L2 for 3', 'Erect inside L3 for 2', 'Erect outside L3 for 1', 'WORK L1 for 6', 'Clean L2 for 3'],
  },
  {
    what: 'names without a number over outline numbers: major tasks, when the user says so',
    text: `
      No. | Activity | Days
       | PUMP 1 |
      1 | Preparation | 3
      1.1 | Erect scaffolding | 2
       | Gas test | 1
      2 | Clean | 3
       | PUMP 2 |
      1 | Preparation | 2`,
    rows: ['PUMP 1 L1', 'Preparation L2 for 3', 'Erect scaffolding L3 for 2', 'Gas test L3 for 1', 'Clean L2 for 3', 'PUMP 2 L1', 'Preparation L2 for 2'],
    headings: 2, headingFirst: true,
  },
  {
    what: 'a number put in later (1.2a), and a remark in the No. column',
    text: `
      No. | Activity | Days
      1 | Preparation | 3
      1.1 | Erect scaffolding | 2
      1.2a | Gas test | 1
      2 | Clean | 3
      Remark | Dates may change |`,
    rows: ['Preparation L1 for 3', 'Erect scaffolding L2 for 2', 'Gas test L2 for 1', 'Clean L1 for 3', 'Dates may change L1 ?Remark'],
  },
  {
    what: 'Primavera: bands with their own dates are the major tasks',
    text: `
      Activity ID | Activity Name | Original Duration | Start | Finish
      Pump 1 overhaul |  | 6 | 02-Nov-26 | 07-Nov-26
      A1000 | Leak test | 2 | 02-Nov-26 | 03-Nov-26
      A1010 | Dry out | 4 | 04-Nov-26 | 07-Nov-26
      Subtotal |  | 6 |  |
      Pump 2 overhaul |  | 2 | 08-Nov-26 | 09-Nov-26
      A2000 | Box up | 2 | 08-Nov-26 | 09-Nov-26`,
    rows: [
      'Pump 1 overhaul L1 from 2026-11-02 to 2026-11-07 for 6',
      'Leak test L2 from 2026-11-02 to 2026-11-03 for 2',
      'Dry out L2 from 2026-11-04 to 2026-11-07 for 4',
      'Pump 2 overhaul L1 from 2026-11-08 to 2026-11-09 for 2',
      'Box up L2 from 2026-11-08 to 2026-11-09 for 2',
    ],
    nameless: 1, headings: 2, headingFirst: true,
  },
  {
    what: 'no header: amounts are no task names',
    text: `
      Leak test | 1,250.00
      Dry out | 12,500.00`,
    rows: ['Leak test', 'Dry out'],
  },
  {
    what: 'no header: a company of the plan is no task name',
    text: `
      1 | Leak test | North Side Maintenance Co., Ltd. | 02-Nov-26
      2 | Dry out | North Side Maintenance Co., Ltd. | 04-Nov-26`,
    with: { people: ['North Side Maintenance Co., Ltd.'] },
    rows: ['Leak test from 2026-11-02', 'Dry out from 2026-11-04'],
  },
  {
    what: 'units of MS Project after a name, and a crew that has brackets in its own',
    text: `
      Task Name | Duration | Resource Names
      Leak test | 2 days | Crew A[2]
      Dry out | 1 day | Crew A[50%],Crew B [night]`,
    rows: ['Leak test @Crew A for 2', 'Dry out @Crew A+Crew B [night] for 1'],
  },
  {
    what: 'a unit the app does not have: its numbers can not be read',
    text: `
      Activity | Duration (weeks)
      Leak test | 2
      Dry out | 3 days`,
    rows: ['Leak test ?2', 'Dry out for 3'],
  },
  {
    what: 'elevations with a comma under From and To are no dates',
    text: `
      Activity | From | To | Days
      Fill | 1,250 | 2,500 | 1
      Drain | 2,500 | 1,250 | 2`,
    rows: ['Fill for 1', 'Drain for 2'],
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

  it('keeps a value of the plan’s own columns whole: a number only when nothing of it is lost, or in a column of numbers', () => {
    const text = `
      Activity | Section | Cost
      Leak test | 1.10 | 1,250
      Dry out | 12345678901234567890 | 12,000.50
      Box up | 1.9 | 1.10
      Clean | 1,25 | 50%`;
    const values = (numberColumns: string[]) => read(text, { ownColumns: ['Section', 'Cost'], numberColumns: new Set(numberColumns) }).rows.map((r) => [r.extra.Section, r.extra.Cost]);
    expect(values(['Cost'])).toEqual([['1.10', 1250], ['12345678901234567890', 12000.5], [1.9, 1.1], ['1,25', '50%']]);
    expect(values([])).toEqual([['1.10', 1250], ['12345678901234567890', '12,000.50'], [1.9, '1.10'], ['1,25', '50%']]);
  });

  it('gives a heading to the plan’s own column of that name before any name known only here, except Task', () => {
    const own = ['Contractor', 'Hours', 'Note', 'WBS', 'Description'];
    const { uses, rows } = read(
      `
      WBS | Activity | Contractor | Start | Days | Hours | Note
      1 | Preparation | ACME | 02-Nov-26 | 2 | 16 | hot work
      1.1 | Leak test | ACME | 02-Nov-26 | 2 | 16 |`,
      { ownColumns: own },
    );
    expect(uses).toEqual(['level', 'name', 'extra:Contractor', 'plannedStart', 'plannedDuration', 'extra:Hours', 'extra:Note']); // outline numbers stay the Level
    expect(rows[0]).toMatchObject({ level: 1, assigned: [], duration: 2, remarks: '', extra: { Contractor: 'ACME', Hours: 16, Note: 'hot work' } });
    expect(read(`
      Step | Description | Days
      1 | Leak test | 1`, { ownColumns: own }).uses).toEqual(['id', 'name', 'plannedDuration']);
  });

  it('keeps a duration as it was written beside the rounded one', () => {
    const amounts = (given: Partial<PasteContext> = {}) =>
      read(`
      Activity | Days
      Leak test | 0.2
      Dry out | 1.3
      Box up | 2`, given).rows.map((r) => [r.unrounded, r.duration]);
    expect(amounts()).toEqual([[0.2, 0], [1.3, 1.5], [2, 2]]);
    expect(amounts({ hoursPerDay: 8 })).toEqual([[1.6, 2], [10.4, 10], [16, 16]]);
  });

  it('knows the word over Start and Finish: Plan or Actual, never a title', () => {
    const bandsOf = (text: string) => {
      const rows = pasted(text);
      return headingBands(rows, findHeading(rows, { near: '2026-11-02', order: 'dmy', people: [], ownColumns: [] }));
    };
    expect(bandsOf(`
      Shutdown list |  |  |  |  |
      No. | Activity | Plan |  | Actual |
       |  | Start | Finish | Start | Finish
      1 | Leak test | 02-Nov-26 | 03-Nov-26 | 02-Nov-26 |`)).toEqual(['', '', 'Plan', 'Plan', 'Actual', 'Actual']);
    expect(bandsOf(`
      Shutdown list |  |
      Activity | Start | Days
      Leak test | 02-Nov-26 | 1`)).toEqual(['', '', '']);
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

  it('gives a lag without a unit that of the durations’ heading, also when they aren’t used', () => {
    const rowsOf = (duration: string) => pasted(`ID | Activity | ${duration} | Predecessors
      1 | Leak test | 2 |
      2 | Dry out | 1 | 1FS+2
      3 | Box up | 1 | 1SS-1.5, 2 FF + 3; 2SS+1h
      4 | Start up | 1 | 3FS+0, 2`);
    const links = (duration: string, use: ColumnUse = 'plannedDuration') =>
      readRows(rowsOf(duration), { first: 0, last: 0 }, ['id', 'name', use, 'predecessors'], { near: '2026-11-02', order: 'dmy', hoursPerDay: 8, people: [], ownColumns: [] }).rows.map((r) => r.predecessors);
    expect(links('Duration (d)')).toEqual(['', '1FS+2d', '1SS-1.5d, 2 FF + 3d; 2SS+1h', '3FS+0, 2']);
    expect(links('Hours')).toEqual(['', '1FS+2h', '1SS-1.5h, 2 FF + 3h; 2SS+1h', '3FS+0, 2']);
    expect(links('Days', '')).toEqual(links('Duration (d)'));
    expect(links('Duration')).toEqual(['', '1FS+2', '1SS-1.5, 2 FF + 3; 2SS+1h', '3FS+0, 2']);
  });

  it('takes numbers left of Task for its Level only when they run on like an outline, or their heading says so', () => {
    const useOf = (heading: string, ...numbers: string[]) => read(`${heading} | Activity | Start\n${numbers.map((n, i) => `${n} | Step ${'ABCDEFGH'[i]} | 0${i + 2}-Nov-26`).join('\n')}`).uses[0];
    expect(useOf('Size (in)', '6', '2.5', '8', '1.5', '4')).toBe('');
    expect(useOf('Size (in)', '1.5', '2', '2.5', '3', '4', '6', '8')).toBe(''); // sorted
    expect(useOf('Weight (t)', '12', '3.5', '25', '0.8')).toBe('');
    expect(useOf('Man-days', '4', '1.5', '6')).toBe('');
    expect(useOf('Man-days', '1.5', '2', '2.1', '2', '1.5', '1')).toBe(''); // the very next one, but up and down
    for (const times of [['08.00', '09.00', '10.00', '11.30'], ['8.00', '9.00', '10.00', '11.30'], ['8', '8.3', '9', '9.3', '10']]) expect(useOf('เวลา', ...times), times.join()).toBe('');
    expect(useOf('Ref', '2.3', '2.4', '3', '3.1', '3.2')).toBe('level'); // from the middle of a list
    expect(useOf('Ref', '1', '1.1', '1.1a', '1.1b', '2')).toBe('level'); // two put in later
    expect(useOf('Ref', '01', '01.01', '01.02', '02', '02.01')).toBe('level');
    expect(useOf('Ref', '1', '1.1', '1', '1.1', '1', '1.1')).toBe('level'); // short lists, one below the other
    expect(useOf('Ref', '1', '1.3', '2', '2.2', '2.3', '4', '4.2')).toBe('level'); // one crew's rows
    expect(useOf('Ref', 'A', '1.3', 'B', '2.2', '2.6')).toBe('level'); // the same under letters
    expect(useOf('No.', '1', '1.2', '1.4', '1.7', '2', '2.3')).toBe('level'); // and where nothing runs on
  });

  it('takes dates with dots left of Task for its Start, never for outline numbers', () => {
    const { uses, rows } = read('02.11.2026 | Leak test\n03.11.2026 | Dry out\n04.11.2026 | Box up');
    expect(uses).toEqual(['plannedStart', 'name']);
    expect(rows.map((r) => r.start?.date)).toEqual(['2026-11-02', '2026-11-03', '2026-11-04']);
  });

  it('leaves out a total under Task, unless it has a date', () => {
    const withLast = (row: string) => read(`
      Activity | Start | Finish | Days
      Leak test | 02-Nov-26 | 03-Nov-26 | 2
      Dry out | 04-Nov-26 | 04-Nov-26 | 1
      ${row}`);
    const names = (row: string) => withLast(row).rows.map((r) => r.name);
    for (const total of ['Total', 'TOTAL:', 'Sub-total', 'Grand Total', 'Total days', 'Sum', 'รวม', 'รวมทั้งสิ้น', 'รวมทั้งหมด', 'รวมจำนวนวัน']) {
      expect(names(`${total} | | | 3`), total).toEqual(['Leak test', 'Dry out']);
      expect(withLast(`${total} | | | 3`).nameless).toBe(1);
    }
    expect(names('Total | 02-Nov-26 | 04-Nov-26 | 3')).toEqual(['Leak test', 'Dry out', 'Total']);
    for (const name of ['Total station survey', 'Sum up the findings', 'รวมท่อเข้าชุด']) expect(names(`${name} | | | 3`)).toContain(name);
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

  it('has none in percentages and amounts either, but in codes', () => {
    const ctx: PasteContext = { near: '2026-11-02', order: 'dmy', people: [], ownColumns: [] };
    expect(hasText(pasted('50% | 05-Nov-26\n75% | 06-Nov-26\n100% | 07-Nov-26'), ctx)).toBe(false);
    expect(hasText(pasted('1,250.00 | 05-Nov-26\n900.50 | 06-Nov-26'), ctx)).toBe(false);
    expect(hasText(pasted('Cost | Start\n1,250.00 | 05-Nov-26\n12,900.50 | 06-Nov-26'), ctx)).toBe(false);
    expect(hasText(pasted('3-101 | 05-Nov-26\n3-102 | 06-Nov-26'), ctx)).toBe(true);
    expect(read('Leak test | Mon-02-Nov-26\nDry out | Wed-04-Nov-26').uses).toEqual(['name', '']); // no date the app reads, but no name
  });

  it('gives no rows while no column is Task', () => {
    const rows = pasted('Leak test | 02-11-26\nDry out | 03-11-26');
    const none: ColumnUse[] = ['', 'plannedStart'];
    expect(readRows(rows, undefined, none, { near: '2026-11-02', order: 'dmy', people: [], ownColumns: [] })).toEqual({ rows: [], nameless: 0, headings: 0, headingFirst: false });
  });

  describe('no header: which numbers are the duration', () => {
    const H8 = { unit: 'Hours', hoursPerDay: 8, workStart: 480, breakStart: 720, breakEnd: 780 } as const;
    const inHours: Partial<PasteContext> = { hoursPerDay: 8, calendar: createCalendar([], [1, 2, 3, 4, 5, 6], H8) };
    const inDays: Partial<PasteContext> = { calendar: createCalendar(['2026-11-05'], [1, 2, 3, 4, 5]) };

    it('those that agree with all the days from Start to Finish, or with the days the plan works', () => {
      const text = (...days: string[]) => `
        Erect scaffolding | ${days[0]} | 02-Nov-26 | 11-Nov-26
        Clean the column | ${days[1]} | 12-Nov-26 | 20-Nov-26
        Mechanical completion | ${days[2]} | 20-Nov-26 | 20-Nov-26
        Leak test | ${days[3]} | 23-Nov-26 | 23-Nov-26`;
      for (const days of [['7 days', '7 days', '0 days', '0.5 days'], ['10', '9', '0', '1']]) {
        const { uses, rows } = read(text(...days), inDays);
        expect(uses).toEqual(['name', 'plannedDuration', 'plannedStart', 'plannedFinish']);
        expect(rows.map((r) => r.duration)).toEqual(days.map(parseFloat));
      }
    });

    it('never the rows’ own: in front of the tasks, all of them or those a filter left, or running on', () => {
      const text = (numbers: number[], hours: string[]) => ['Isolate', 'Remove coupling', 'Lift the motor', 'Replace the seal'].map((name, i) => `${numbers[i]} | ${name} | 13-Nov-26 | 13-Nov-26${hours[i] ?? ''}`).join('\n');
      for (const numbers of [[1, 2, 3, 4], [2, 3, 5, 6]]) {
        expect(read(text(numbers, []), inHours).uses).toEqual(['', 'name', 'plannedStart', 'plannedFinish']);
        expect(read(text(numbers, [' | 2', ' | 2', ' | 4', ' | 5']), inHours).uses).toEqual(['', 'name', 'plannedStart', 'plannedFinish', 'plannedDuration']);
      }
      expect(read('1 | Erect scaffolding | 13-Nov-26 | 13-Nov-26\n2 | Replace the seal | 14-Nov-26 | 15-Nov-26\n3 | Leak test | 16-Nov-26 | 16-Nov-26').uses[0]).toBe('');
      expect(read('Isolate | 1 | 13-Nov-26 | 13-Nov-26\nLift the motor | 2 | 13-Nov-26 | 13-Nov-26\nLeak test | 3 | 13-Nov-26 | 13-Nov-26', inHours).uses[1]).toBe('');
      expect(read('Isolate | 1 | 13-Nov-26 | 13-Nov-26\nLift the motor | 2 | 14-Nov-26 | 15-Nov-26').uses[1]).toBe('plannedDuration'); // two durations
      expect(read('2 days | Lift the motor | 14-Nov-26 | 15-Nov-26\n0 days | Permit | 15-Nov-26 | 15-Nov-26').uses[0]).toBe('plannedDuration'); // in front, but with a unit
      expect(read('Isolate | 1\nLift the motor | 2\nLeak test | 3').uses).toEqual(['name', 'plannedDuration']); // nothing else says how long
    });

    it('in an hours plan the hours, where the dates have times', () => {
      const text = (...rows: string[]) => read(rows.join('\n'), inHours).uses.slice(1, 3);
      // Men, then hours: both are less than a day.
      expect(text('Isolate | 4 | 2 | 13-Nov-26 08:00 | 13-Nov-26 10:00', 'Lift the motor | 4 | 3 | 13-Nov-26 10:00 | 13-Nov-26 14:00', 'Leak test | 2 | 8 | 13-Nov-26 14:00 | 14-Nov-26 14:00')).toEqual(['', 'plannedDuration']);
      // By the clock, into the night: the plan works until 17:00.
      expect(text('Isolate | 6 | 2 | 13-Nov-26 18:00 | 14-Nov-26 0:00', 'Lift the motor | 9 | 2 | 14-Nov-26 0:00 | 14-Nov-26 09:00')).toEqual(['plannedDuration', '']);
    });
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

  it('takes a name written in two languages, not two different names', () => {
    const fields = (heading: string) => namesOf(heading).map((n) => n.field);
    expect(['No. / ลำดับ', 'Responsible\nผู้รับผิดชอบ', 'Activity/กิจกรรม', 'Item / Description'].map(fields)).toEqual([['id'], ['assigned'], ['name'], ['name']]);
    expect(['Start / Finish', 'Plan Start / Actual Start', 'Task / Equipment', '/', 'S/N'].map(fields)).toEqual([[], [], [], [], ['id']]);
  });

  it('reads a duration’s unit from the cell, then from the heading', () => {
    expect(['Duration (hrs)', 'Hours', 'จำนวนชั่วโมง', 'ระยะเวลา (ชม.)'].map(unitOfHeading)).toEqual(['h', 'h', 'h', 'h']);
    expect(['Duration (days)', 'Days', 'จำนวนวัน', 'ระยะเวลา (วัน)'].map(unitOfHeading)).toEqual(['d', 'd', 'd', 'd']);
    expect(['Duration (working days)', 'Duration (Work Day)', 'ระยะเวลา (วันทำงาน)', 'Working Days', 'No. of Days'].map(unitOfHeading)).toEqual(['d', 'd', 'd', 'd', 'd']);
    expect(['Duration (weeks)', 'Duration (shift)', 'ระยะเวลา (นาที)', 'Duration (min.)'].map(unitOfHeading)).toEqual(['other', 'other', 'other', 'other']);
    expect(['Duration', 'ระยะเวลา', 'Duration (plan)', 'Duration (incl. admin)', 'Duration (8 hr shift)'].map(unitOfHeading)).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect([readDuration('2 days'), readDuration('1,5'), readDuration('0.3'), readDuration('0')]).toEqual([2, 1.5, 0.5, 0]);
    expect([readDuration('2', 8, 'd'), readDuration('2 h', 8, 'd'), readDuration('2 days', 8), readDuration('2', 8)]).toEqual([16, 2, 16, 2]);
    expect([readDuration('16 hrs'), readDuration('16', undefined, 'h'), readDuration('1,200'), readDuration('-2'), readDuration('TBA'), readDuration('9999')]).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
  });

  it('reads the units of a heading in the cell too, with a final dot, and a decimal comma before one', () => {
    expect(['5 working days', '5 Work Days', '5 วันทำงาน', '5 วันทำการ', '5 days.', '5 days?', '1,5 days', '1,5d', '0,5 วัน'].map((text) => readDuration(text))).toEqual([5, 5, 5, 5, 5, 5, 1.5, 1.5, 0.5]);
    expect(['3 hrs.', '3 hr.', '3 h.', '3 ชม.', '3 working hours', '3 ชั่วโมงทำงาน', '1,5 working days'].map((text) => readDuration(text, 8))).toEqual([3, 3, 3, 3, 3, 3, 12]);
    expect(['3 hrs.', '2 weeks', '3 กะ', '1,200 days', '5 wd'].map((text) => readDuration(text))).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });
});
