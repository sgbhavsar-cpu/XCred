import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Copy, Plus, X } from 'lucide-react';
import SearchInput from '@/components/SearchInput';
import { credentialTypeIcon, credentialTypeLabel } from '@/lib/utils';
import type { MatrixCell } from '@/lib/matrix';
import type { CredentialListItem, DecryptedCredentialMeta } from '@/hooks/useDecryptedCredentials';

interface Props {
  title: string;
  cell: MatrixCell | undefined;
  credentials: CredentialListItem[];
  decrypted: Map<string, DecryptedCredentialMeta>;
  onAssign: (credentialId: string) => void;
  onRemove: (credentialId: string) => void;
  onNotApplicable: (na: boolean) => void;
  onCreate: () => void;
  onCopy: (credentialId: string) => void;
  onClose: () => void;
}

/** Everything that can be done with one cell. */
export default function CellDialog(props: Props) {
  const { title, cell, credentials, decrypted, onClose } = props;
  const [query, setQuery] = useState('');
  const assigned = cell?.credentialIds ?? [];

  const name = (id: string) => decrypted.get(id)?.name ?? '';
  const text = (c: CredentialListItem) =>
    `${name(c.id)} ${decrypted.get(c.id)?.username ?? ''} ${credentialTypeLabel(c.type)}`.toLowerCase();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = credentials
    .filter(c => !assigned.includes(c.id) && words.every(w => text(c).includes(w)))
    .sort((a, b) => name(a.id).localeCompare(name(b.id)));

  return (
    <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center z-40 p-4" onClick={onClose}>
      <div role="dialog" aria-label={title} onClick={e => e.stopPropagation()}
        onKeyDown={e => { if (e.key === 'Escape') onClose(); }}
        className="bg-white rounded-xl shadow-xl max-w-md w-full max-h-[85vh] flex flex-col p-5 gap-4">
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-sm font-semibold text-slate-800 break-words">{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1 text-slate-400 hover:text-slate-600">
            <X className="w-4 h-4" />
          </button>
        </div>

        {assigned.length > 0 && (
          <ul className="border border-slate-200 rounded-lg divide-y divide-slate-100 shrink-0 max-h-40 overflow-auto">
            {assigned.map(id => (
              <li key={id} data-testid="assigned-credential" className="flex items-center gap-2 px-3 py-2 text-sm">
                {decrypted.has(id)
                  ? <Link to={`/credentials/${id}`} className="flex-1 truncate text-indigo-600 hover:underline">{name(id)}</Link>
                  : <span className="flex-1 truncate text-slate-400">Deleted or no longer shared with you</span>}
                {decrypted.has(id) && (
                  <button type="button" onClick={() => props.onCopy(id)} aria-label={`Copy password of ${name(id)}`}
                    className="p-1 text-slate-400 hover:text-indigo-600"><Copy className="w-4 h-4" /></button>
                )}
                <button type="button" onClick={() => props.onRemove(id)}
                  className="text-xs text-slate-500 hover:text-red-600">Remove</button>
              </li>
            ))}
          </ul>
        )}

        {cell?.na ? (
          <button type="button" onClick={() => props.onNotApplicable(false)}
            className="py-2 border border-slate-200 rounded-lg text-sm text-slate-600 hover:bg-slate-50">
            Clear “not applicable”
          </button>
        ) : (
          <>
            <SearchInput value={query} onChange={setQuery} placeholder="Assign an existing credential…" autoFocus />
            <ul className="overflow-auto flex-1 min-h-24 -mx-1">
              {matches.slice(0, 50).map(c => (
                <li key={c.id}>
                  <button type="button" data-testid="assignable-credential" onClick={() => props.onAssign(c.id)}
                    className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left text-sm hover:bg-slate-50">
                    <span>{credentialTypeIcon(c.type)}</span>
                    <span className="flex-1 truncate text-slate-800">{name(c.id)}</span>
                    <span className="truncate text-xs text-slate-400">{decrypted.get(c.id)?.username}</span>
                  </button>
                </li>
              ))}
              {matches.length === 0 && <li className="px-2 py-1.5 text-sm text-slate-400">No matching credentials.</li>}
              {matches.length > 50 && <li className="px-2 py-1.5 text-xs text-slate-400">Type to narrow {matches.length} results.</li>}
            </ul>
            <div className="flex gap-2">
              {assigned.length === 0 && (
                <button type="button" onClick={() => props.onNotApplicable(true)}
                  className="flex-1 py-2 border border-slate-200 rounded-lg text-sm text-slate-600 hover:bg-slate-50">
                  Not applicable
                </button>
              )}
              <button type="button" onClick={props.onCreate}
                className="flex-1 flex items-center justify-center gap-1.5 py-2 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700">
                <Plus className="w-4 h-4" /> Create new
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
