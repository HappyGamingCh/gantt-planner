import { useMemo, useState, type KeyboardEvent } from 'react';
import type { Plan } from '../../engine/types';
import { readDate, type DateOrder } from '../../excel/pastedDates';
import { ownColumns } from '../../store/paste';
import { pasteRows, pasteState } from '../../store/pasteTasks';
import { closeDialog, useStore } from '../../store/store';
import { Dialog } from '../common/Dialog';
import { formatDateLong, plural } from '../common/format';
import { Segmented } from '../common/Segmented';
import { PasteTable } from './PasteTable';
import { AS_FOUND, previewOf, withUse, type Preview } from './preview';
import './Paste.css';

/** A table copied outside the plan, before its rows become tasks (SPEC §7.15): what each column is, and what comes of it. */
export function PasteDialog({ plan, rows }: { plan: Plan; rows: string[][] }) {
  const file = useStore((s) => s.file);
  const [choices, setChoices] = useState(AS_FOUND);
  const preview = useMemo(() => {
    const now = pasteState();
    return now && previewOf(now, file, rows, choices);
  }, [plan, file, rows, choices]);
  if (!preview) return null;
  const { read, heading, reading } = preview;
  const count = read.rows.length;
  const add = () => pasteRows(read.rows, { seen: true, leftOut: read.nameless });
  const onKeyDown = (e: KeyboardEvent) => {
    const isButton = e.target instanceof HTMLButtonElement && e.target.getAttribute('role') !== 'radio'; // day or month first: a choice
    if (e.key !== 'Enter' || count === 0 || isButton) return;
    e.preventDefault(); // on a drop-down it would open the list
    add();
  };
  return (
    <Dialog
      title="Paste tasks"
      className="dialog dialog-paste"
      onCancel={closeDialog}
      actions={[
        { label: count > 0 ? `Add ${plural(count, 'task')}` : 'Add tasks', onClick: add, primary: true, focus: true, disabled: count === 0 },
        { label: 'Cancel', onClick: closeDialog },
      ]}
    >
      <div className="paste-body" onKeyDown={onKeyDown}>
        <ul className="paste-notes" aria-live="polite">
          {preview.notes.map(({ text, tone }) => (
            <li key={text} className={`paste-note-${tone}`}>
              {text}
            </li>
          ))}
        </ul>
        <div className="paste-choices">
          <label className="check">
            <input type="checkbox" checked={preview.headed} onChange={(e) => setChoices({ ...choices, headed: e.target.checked })} />
            Column names in {heading.last > heading.first ? `rows ${heading.first + 1} and ${heading.last + 1}` : `row ${heading.first + 1}`}
          </label>
          {read.headings > 0 && (
            <label className="check">
              <input type="checkbox" checked={preview.majors} onChange={(e) => setChoices({ ...choices, majors: e.target.checked })} />
              Rows with only a name are major tasks ({read.headings})
            </label>
          )}
          {reading.ask && <OrderChoice reading={reading} near={plan.project.projectStart} onChange={(order) => setChoices({ ...choices, order })} />}
        </div>
        <PasteTable columns={preview.columns} lines={preview.lines} own={ownColumns(plan, file)} onUse={(column, use) => setChoices(withUse(choices, column, use))} />
      </div>
    </Dialog>
  );
}

/** Day or month first, on a copied date that reads both ways: "11/2/2026 is 11 Feb 2026 / 2 Nov 2026". */
function OrderChoice({ reading: { order, example }, near, onChange }: { reading: Preview['reading']; near: string; onChange: (order: DateOrder) => void }) {
  const read = (as: DateOrder, otherwise: string) => {
    const date = example === undefined ? undefined : readDate(example, as, near);
    return date ? formatDateLong(date.date) : otherwise;
  };
  const label = example === undefined ? 'In the dates comes first' : `${example} is`;
  return (
    <div className="paste-order">
      <span>{label}</span>
      <Segmented
        label={label}
        value={order}
        onChange={onChange}
        options={[
          { value: 'dmy', label: read('dmy', 'the day') },
          { value: 'mdy', label: read('mdy', 'the month') },
        ]}
      />
    </div>
  );
}
