import type { ColumnUse, PasteField } from '../../excel/pastedTable';
import { PASTE_FIELDS } from '../../excel/pastedTable';
import type { Preview } from './preview';

const LABEL: Record<PasteField, string> = {
  name: 'Task',
  assigned: 'Assigned',
  plannedStart: 'Start',
  plannedDuration: 'Duration',
  plannedFinish: 'Finish',
  remarks: 'Remarks',
  level: 'Level',
  id: 'No. (for links)',
  predecessors: 'Predecessors',
};

const INDENT = 16; // px a Level

/**
 * The copied columns, each under a drop-down that says what it is, with the values the tasks will get (SPEC §7.15).
 * `own`: the plan's own columns.
 */
export function PasteTable({ columns, lines, own, onUse }: Pick<Preview, 'columns' | 'lines'> & { own: readonly string[]; onUse: (column: number, use: ColumnUse) => void }) {
  const named = columns.some((c) => c.use === 'name');
  return (
    <div className="paste-table-box" tabIndex={0} role="region" aria-label="Tasks to add">
      <table className="paste-table">
        <thead>
          <tr>
            {columns.map(({ index, name, use }, i) => (
              <th key={index} scope="col">
                <select
                  aria-label={name ? `Use of column ${name}` : `Use of column ${i + 1}`}
                  value={use}
                  data-unused={use === '' ? '' : undefined}
                  data-autofocus={!named && i === 0 ? '' : undefined} // the choice that is needed before anything can be added
                  onChange={(e) => onUse(index, e.target.value as ColumnUse)}
                >
                  <option value="">Don't use</option>
                  {PASTE_FIELDS.map((field) => (
                    <option key={field} value={field}>
                      {LABEL[field]}
                    </option>
                  ))}
                  {own.map((key) => (
                    <option key={key} value={`extra:${key}`}>
                      {key}
                    </option>
                  ))}
                </select>
                {name && (
                  <span className="paste-heading" title={name}>
                    {name}
                  </span>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.map(({ cells, major, indent }, row) => (
            <tr key={row} className={major ? 'paste-major' : undefined}>
              {cells.map(({ text, tone }, i) => (
                <td key={columns[i]!.index} className={tone && `paste-${tone}`} title={text} style={columns[i]!.use === 'name' && indent > 0 ? { paddingLeft: 8 + indent * INDENT } : undefined}>
                  {text}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
