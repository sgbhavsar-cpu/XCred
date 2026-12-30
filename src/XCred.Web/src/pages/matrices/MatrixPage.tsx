import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Check, ChevronDown, ChevronRight, Plus, TriangleAlert, HelpCircle } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '@/api/client';
import { useAuthStore } from '@/store/authStore';
import { useDecryptedCredentials } from '@/hooks/useDecryptedCredentials';
import * as mx from '@/lib/matrix';
import type { CellState, Matrix, MatrixData } from '@/lib/matrix';
import { apiErrorCode, apiErrorMessage } from '@/lib/apiError';
import { cn } from '@/lib/utils';
import TextDialog from './components/TextDialog';
import type { TextDialogSpec } from './components/TextDialog';
import HeaderMenu from './components/HeaderMenu';
import CellDialog from './components/CellDialog';

const STATES: Record<CellState, { label: string; className: string; mark: React.ReactNode }> = {
  missing: { label: 'Missing', className: 'text-slate-400 hover:bg-indigo-50 hover:text-indigo-600', mark: <Plus className="w-4 h-4" /> },
  filled: { label: 'Filled', className: 'bg-emerald-50 text-emerald-600 hover:bg-emerald-100', mark: <Check className="w-4 h-4" /> },
  check: { label: 'Needs checking', className: 'bg-amber-50 text-amber-600 hover:bg-amber-100', mark: <TriangleAlert className="w-4 h-4" /> },
  na: { label: 'Not applicable', className: 'bg-slate-100 text-slate-400 hover:bg-slate-200', mark: <span className="text-xs font-medium">N/A</span> },
  unavailable: { label: 'Unavailable', className: 'bg-red-50 text-red-500 hover:bg-red-100', mark: <HelpCircle className="w-4 h-4" /> },
};

export default function MatrixPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { privateKey } = useAuthStore();
  const { credentials, decrypted, loading: loadingCredentials, copyPassword } = useDecryptedCredentials();

  const [data, setData] = useState<MatrixData | null>(null);
  const [dialog, setDialog] = useState<TextDialogSpec | null>(null);
  const [openCell, setOpenCell] = useState<{ rowId: string; columnId: string } | null>(null);
  const [missingOnly, setMissingOnly] = useState(false);
  // Which row groups are folded is a view preference, kept in this browser (ids only, no names).
  const collapsedKey = `xcred.matrix.collapsed.${id}`;
  const [collapsed, setCollapsed] = useState<string[]>(() => JSON.parse(localStorage.getItem(collapsedKey) ?? '[]'));
  const toggleGroup = (groupId: string) => setCollapsed(prev => {
    const next = prev.includes(groupId) ? prev.filter(g => g !== groupId) : [...prev, groupId];
    localStorage.setItem(collapsedKey, JSON.stringify(next));
    return next;
  });
  // What is being edited, ahead of React state so that quick successive edits build on each other.
  const current = useRef<Matrix | null>(null);
  // Saves run one at a time: each must name the version the previous one produced.
  const queue = useRef(Promise.resolve());

  const load = useCallback(async () => {
    if (!privateKey || !id) return;
    try {
      const res = await api.get(`/matrices/${id}`);
      current.current = await mx.openMatrix(res.data.data, privateKey);
      setData(current.current.data);
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Failed to open the matrix.'));
      navigate('/matrices', { replace: true });
    }
  }, [id, privateKey, navigate]);

  useEffect(() => { load(); }, [load]);

  const update = useCallback((change: (d: MatrixData) => MatrixData) => {
    const matrix = current.current;
    if (!matrix) return;
    const next = change(matrix.data);
    if (next === matrix.data) return;
    matrix.data = next;
    setData(next);
    queue.current = queue.current.then(async () => {
      // A reload replaced the matrix (after a conflict), so this edit belongs to the discarded version.
      if (current.current !== matrix) return;
      try {
        matrix.dataIv = await mx.saveMatrix(matrix.id, next, matrix.key, matrix.dataIv);
      } catch (err) {
        toast.error(apiErrorCode(err) === 'STALE_MATRIX'
          ? 'This matrix was changed somewhere else. Reloaded; please repeat your last change.'
          : apiErrorMessage(err, 'Failed to save. Reloaded the last saved version.'));
        await load();
      }
    });
  }, [load]);

  // Coming back from "Create new": put the new credential in the cell it was created for.
  const assignKey = params.get('assign');
  const newCredential = params.get('credential');
  useEffect(() => {
    if (!data || !assignKey || !newCredential) return;
    update(d => mx.assign(d, assignKey, newCredential));
    setParams({}, { replace: true });
  }, [data, assignKey, newCredential, update, setParams]);

  if (!data || loadingCredentials) {
    return <div className="flex justify-center items-center h-full"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600" /></div>;
  }

  const byId = new Map(credentials.map(c => [c.id, c]));
  const facts = (credentialId: string) => {
    const meta = decrypted.get(credentialId);
    const item = byId.get(credentialId);
    return meta && item ? { hasPassword: meta.hasPassword, expiryDate: item.expiryDate } : undefined;
  };
  const stateOf = (rowId: string, columnId: string) => mx.cellState(data.cells[mx.cellKey(rowId, columnId)], facts);

  const { filled, total } = mx.progress(data, facts);
  const segments = mx.columnSegments(data);
  const rowSegments = mx.rowSegments(data);
  const rowGroups = data.rowGroups ?? [];
  const grouped = segments.some(s => s.group);
  const visibleRows = missingOnly
    ? data.rows.filter(r => data.columns.some(c => stateOf(r.id, c.id) === 'missing'))
    : data.rows;

  const cellRow = data.rows.find(r => r.id === openCell?.rowId);
  const cellColumn = data.columns.find(c => c.id === openCell?.columnId);
  const cellGroup = data.columnGroups.find(g => g.id === cellColumn?.groupId);
  const cellRowGroup = rowGroups.find(g => g.id === cellRow?.groupId);
  const cellTitle = [cellRowGroup?.label, cellRow?.label, cellGroup?.label, cellColumn?.label].filter(Boolean).join(' / ');
  const openKey = openCell ? mx.cellKey(openCell.rowId, openCell.columnId) : '';

  /* ─── Dialogs ───────────────────────────────────────────────────────── */
  const ask = (title: string, label: string, initial: string, apply: (value: string) => string | void) =>
    setDialog({ title, submitLabel: 'Save', fields: [{ label, initial }], onSubmit: ([v]) => apply(v) });

  const askRows = () => setDialog({
    title: 'Add rows', submitLabel: 'Add',
    fields: [{ label: 'Names, one per line', multiline: true, placeholder: 'e.g. family members or servers' }],
    onSubmit: ([text]) => update(d => mx.addRows(d, mx.parseLabels(text))),
  });

  const askRowsInGroup = (groupId: string) => setDialog({
    title: 'Add rows to group', submitLabel: 'Add',
    fields: [{ label: 'Names, one per line', multiline: true }],
    onSubmit: ([text]) => update(d => mx.addRows(d, mx.parseLabels(text), groupId)),
  });

  const askRowGroup = () => setDialog({
    title: 'Add row group', submitLabel: 'Add',
    fields: [
      { label: 'Group name', placeholder: 'e.g. Production servers' },
      { label: 'Its rows, one per line', multiline: true, placeholder: 'server-01\nserver-02' },
    ],
    onSubmit: ([name, text]) => {
      if (mx.hasRowGroup(current.current!.data, name)) return 'A group with this name already exists.';
      update(d => mx.addRowGroup(d, name, mx.parseLabels(text)));
    },
  });

  const askDuplicateRowGroup = (groupId: string) => setDialog({
    title: 'Duplicate row group', submitLabel: 'Duplicate', fields: [{ label: 'New group name' }],
    onSubmit: ([name]) => {
      if (mx.hasRowGroup(current.current!.data, name)) return 'A group with this name already exists.';
      update(d => mx.duplicateRowGroup(d, groupId, name));
    },
  });

  const askColumns = (groupId?: string) => setDialog({
    title: 'Add columns', submitLabel: 'Add',
    fields: [{ label: 'Column names, one per line', multiline: true, placeholder: 'e.g. Admin password' }],
    onSubmit: ([text]) => update(d => mx.addColumns(d, mx.parseLabels(text), groupId)),
  });

  const askGroup = () => setDialog({
    title: 'Add column group', submitLabel: 'Add',
    fields: [
      { label: 'Group name', placeholder: 'e.g. Bank1' },
      { label: 'Its columns, one per line', multiline: true, placeholder: 'Card\nMobile\nNetbanking' },
    ],
    onSubmit: ([name, text]) => {
      if (mx.hasGroup(current.current!.data, name)) return 'A group with this name already exists.';
      update(d => mx.addGroup(d, name, mx.parseLabels(text)));
    },
  });

  const askDuplicateGroup = (groupId: string) => setDialog({
    title: 'Duplicate group', submitLabel: 'Duplicate', fields: [{ label: 'New group name' }],
    onSubmit: ([name]) => {
      if (mx.hasGroup(current.current!.data, name)) return 'A group with this name already exists.';
      update(d => mx.duplicateGroup(d, groupId, name));
    },
  });

  /** Asks first only when something assigned would be lost. */
  const removeWithCheck = (what: string, change: (d: MatrixData) => MatrixData) => {
    const count = (d: MatrixData) => Object.values(d.cells).filter(c => c.credentialIds?.length).length;
    const lost = count(data) - count(change(data));
    if (lost && !confirm(`Delete ${what}? ${lost} filled cell(s) will be cleared. Your credentials are not deleted.`)) return;
    update(change);
  };

  /* ─── Headers ───────────────────────────────────────────────────────── */
  const columnHeader = (column: mx.MatrixColumn, rowSpan: number, top: string) => (
    <th key={column.id} rowSpan={rowSpan} data-testid="matrix-column"
      className={cn('sticky z-10 bg-slate-50 border-b border-r border-slate-200 px-2 py-1.5 font-medium text-slate-600 min-w-24', top)}>
      <span className="flex items-center justify-center gap-1">
        <span className="truncate max-w-40">{column.label}</span>
        <HeaderMenu label={column.label} items={[
          { label: 'Rename', onClick: () => ask('Rename column', 'Column name', column.label, v => {
            if (data.columns.some(c => c.id !== column.id && c.groupId === column.groupId && c.label.toLowerCase() === v.toLowerCase())) {
              return 'This name is already used.';
            }
            update(d => mx.renameColumn(d, column.id, v));
          }) },
          { label: 'Move left', onClick: () => update(d => mx.moveColumn(d, column.id, -1)) },
          { label: 'Move right', onClick: () => update(d => mx.moveColumn(d, column.id, 1)) },
          { label: 'Delete column', danger: true, onClick: () => removeWithCheck(`column "${column.label}"`, d => mx.removeColumn(d, column.id)) },
        ]} />
      </span>
    </th>
  );

  const bodyRow = (row: mx.MatrixRow, rowGroup?: mx.MatrixRowGroup) => (
    <tr key={row.id} data-testid="matrix-row">
      <th className={cn('sticky left-0 z-10 bg-white border-b border-r border-slate-200 pr-3 py-1.5 text-left font-medium text-slate-700',
        rowGroup ? 'pl-8' : 'pl-3')}>
        <span className="flex items-center justify-between gap-2">
          <span className="truncate max-w-56">{row.label}</span>
          <HeaderMenu label={row.label} items={[
            { label: 'Rename', onClick: () => ask('Rename row', 'Row name', row.label, v => update(d => mx.renameRow(d, row.id, v))) },
            { label: 'Move up', onClick: () => update(d => mx.moveRow(d, row.id, -1)) },
            { label: 'Move down', onClick: () => update(d => mx.moveRow(d, row.id, 1)) },
            { label: 'Delete row', danger: true, onClick: () => removeWithCheck(`row "${row.label}"`, d => mx.removeRow(d, row.id)) },
          ]} />
        </span>
      </th>
      {data.columns.map(column => {
        const state = stateOf(row.id, column.id);
        const group = data.columnGroups.find(g => g.id === column.groupId);
        const count = data.cells[mx.cellKey(row.id, column.id)]?.credentialIds?.length ?? 0;
        const label = [rowGroup?.label, row.label, group?.label, column.label].filter(Boolean).join(' / ');
        return (
          <td key={column.id} className="border-b border-r border-slate-200 p-0">
            <button type="button" data-state={state} onClick={() => setOpenCell({ rowId: row.id, columnId: column.id })}
              aria-label={`${label}: ${STATES[state].label}`} title={STATES[state].label}
              className={cn('w-full h-10 flex items-center justify-center gap-0.5', STATES[state].className)}>
              {STATES[state].mark}
              {count > 1 && <span className="text-xs">{count}</span>}
            </button>
          </td>
        );
      })}
    </tr>
  );

  const button = 'flex items-center gap-1.5 border border-slate-300 bg-white text-slate-700 px-3 py-1.5 rounded-lg text-sm hover:bg-slate-50';

  return (
    <div className="p-4 sm:p-6 h-full flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Link to="/matrices" aria-label="Back to matrices" className="text-slate-400 hover:text-slate-700">
          <ArrowLeft className="w-5 h-5" />
        </Link>
        <h1 className="text-2xl font-bold text-slate-900 break-all">{data.name}</h1>
        <button onClick={() => ask('Rename matrix', 'Matrix name', data.name, v => update(d => ({ ...d, name: v })))}
          className="text-xs text-indigo-600 hover:underline">Rename</button>
        <span data-testid="matrix-progress" className="text-sm text-slate-500">{total ? `${filled} of ${total} filled` : ''}</span>
        <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
          <label className="flex items-center gap-1.5 text-sm text-slate-600 mr-1">
            <input type="checkbox" checked={missingOnly} onChange={e => setMissingOnly(e.target.checked)} /> Show missing only
          </label>
          <button onClick={askRows} className={button}><Plus className="w-4 h-4" /> Rows</button>
          <button onClick={askRowGroup} className={button}><Plus className="w-4 h-4" /> Row group</button>
          <button onClick={() => askColumns()} className={button}><Plus className="w-4 h-4" /> Columns</button>
          <button onClick={askGroup} className={button}><Plus className="w-4 h-4" /> Column group</button>
        </div>
      </div>

      {data.rows.length === 0 && data.columns.length === 0 ? (
        <p className="text-sm text-slate-500 bg-white border border-slate-200 rounded-xl p-6">
          Start by adding rows (people or servers) and columns. Use a column group for a set you repeat, such as
          Card, Mobile and Netbanking for each bank.
        </p>
      ) : (
        <div className="overflow-auto bg-white border border-slate-200 rounded-xl min-h-0">
          <table className="border-separate border-spacing-0 text-sm w-max min-w-full">
            <thead>
              <tr>
                <th rowSpan={grouped ? 2 : 1}
                  className="sticky left-0 top-0 z-20 bg-slate-50 border-b border-r border-slate-200 min-w-40" />
                {segments.map(segment => !segment.group
                  ? columnHeader(segment.items[0], grouped ? 2 : 1, 'top-0')
                  : (
                    <th key={segment.group.id} colSpan={segment.items.length} data-testid="matrix-group"
                      className="sticky top-0 z-10 h-9 bg-slate-100 border-b border-r border-slate-200 px-2 font-semibold text-slate-700">
                      <span className="flex items-center justify-center gap-1">
                        {segment.group.label}
                        <HeaderMenu label={segment.group.label} items={[
                          { label: 'Add columns', onClick: () => askColumns(segment.group!.id) },
                          { label: 'Duplicate group', onClick: () => askDuplicateGroup(segment.group!.id) },
                          { label: 'Rename', onClick: () => ask('Rename group', 'Group name', segment.group!.label, v => {
                            if (mx.hasGroup(data, v, segment.group!.id)) return 'A group with this name already exists.';
                            update(d => mx.renameGroup(d, segment.group!.id, v));
                          }) },
                          { label: 'Move left', onClick: () => update(d => mx.moveGroup(d, segment.group!.id, -1)) },
                          { label: 'Move right', onClick: () => update(d => mx.moveGroup(d, segment.group!.id, 1)) },
                          { label: 'Delete group', danger: true, onClick: () => removeWithCheck(`group "${segment.group!.label}"`, d => mx.removeGroup(d, segment.group!.id)) },
                        ]} />
                      </span>
                    </th>
                  ))}
              </tr>
              {grouped && <tr>{segments.filter(s => s.group).flatMap(s => s.items).map(c => columnHeader(c, 1, 'top-9'))}</tr>}
            </thead>
            <tbody>
              {rowSegments.map(segment => {
                const group = segment.group;
                const rows = segment.items.filter(r => visibleRows.includes(r));
                if (!group) return rows.map(r => bodyRow(r));
                if (rows.length === 0) return null;
                const open = !collapsed.includes(group.id);
                return (
                  <Fragment key={group.id}>
                    <tr data-testid="matrix-row-group">
                      <th className="sticky left-0 z-10 bg-slate-100 border-b border-r border-slate-200 px-2 py-1.5 text-left font-semibold text-slate-700">
                        <span className="flex items-center justify-between gap-2">
                          <button type="button" onClick={() => toggleGroup(group.id)} aria-expanded={open}
                            className="flex items-center gap-1 min-w-0">
                            {open ? <ChevronDown className="w-4 h-4 shrink-0" /> : <ChevronRight className="w-4 h-4 shrink-0" />}
                            <span className="truncate max-w-48">{group.label}</span>
                            <span className="text-xs font-normal text-slate-400">({segment.items.length})</span>
                          </button>
                          <HeaderMenu label={group.label} items={[
                            { label: 'Add rows', onClick: () => askRowsInGroup(group.id) },
                            { label: 'Duplicate group', onClick: () => askDuplicateRowGroup(group.id) },
                            { label: 'Rename', onClick: () => ask('Rename group', 'Group name', group.label, v => {
                              if (mx.hasRowGroup(data, v, group.id)) return 'A group with this name already exists.';
                              update(d => mx.renameRowGroup(d, group.id, v));
                            }) },
                            { label: 'Move up', onClick: () => update(d => mx.moveRowGroup(d, group.id, -1)) },
                            { label: 'Move down', onClick: () => update(d => mx.moveRowGroup(d, group.id, 1)) },
                            { label: 'Delete group', danger: true, onClick: () => removeWithCheck(`group "${group.label}"`, d => mx.removeRowGroup(d, group.id)) },
                          ]} />
                        </span>
                      </th>
                      {data.columns.map(column => {
                        const sum = mx.progress(data, facts, segment.items, [column]);
                        return (
                          <td key={column.id} data-testid="group-summary"
                            className={cn('bg-slate-100 border-b border-r border-slate-200 text-center text-xs',
                              sum.filled < sum.total ? 'text-slate-500' : 'text-emerald-600')}>
                            {sum.total ? `${sum.filled}/${sum.total}` : 'N/A'}
                          </td>
                        );
                      })}
                    </tr>
                    {open && rows.map(r => bodyRow(r, group))}
                  </Fragment>
                );
              })}
              {visibleRows.length === 0 && (
                <tr><td colSpan={data.columns.length + 1} className="px-3 py-4 text-slate-500">
                  {data.rows.length === 0 ? 'Add rows to start filling this matrix.' : 'Nothing is missing.'}
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {cellRow && cellColumn && (
        <CellDialog title={cellTitle} cell={data.cells[openKey]} credentials={credentials} decrypted={decrypted}
          onClose={() => setOpenCell(null)}
          onAssign={credentialId => { update(d => mx.assign(d, openKey, credentialId)); setOpenCell(null); }}
          onRemove={credentialId => update(d => mx.unassign(d, openKey, credentialId))}
          onNotApplicable={na => { update(d => mx.setNotApplicable(d, openKey, na)); setOpenCell(null); }}
          onCopy={async credentialId => {
            if (await copyPassword(credentialId).catch(() => false)) toast.success('Password copied.');
            else toast.error('There is no password to copy.');
          }}
          onCreate={() => {
            const name = [cellColumn.label, cellGroup?.label, cellRow.label, cellRowGroup?.label].filter(Boolean).join(' - ');
            const query = new URLSearchParams({ returnTo: `/matrices/${id}`, assign: openKey, name });
            navigate(`/credentials/new?${query}`);
          }} />
      )}

      {dialog && <TextDialog spec={dialog} onClose={() => setDialog(null)} />}
    </div>
  );
}
