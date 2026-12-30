import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Copy, Plus, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '@/api/client';
import { useAuthStore } from '@/store/authStore';
import { useDecryptedCredentials } from '@/hooks/useDecryptedCredentials';
import { copyLayout, createMatrix, emptyMatrix, openMatrix, progress } from '@/lib/matrix';
import type { Matrix } from '@/lib/matrix';
import { apiErrorMessage } from '@/lib/apiError';
import TextDialog from './components/TextDialog';
import type { TextDialogSpec } from './components/TextDialog';

export default function MatricesPage() {
  const navigate = useNavigate();
  const { privateKey, publicKey } = useAuthStore();
  const { credentials, decrypted, loading: loadingCredentials } = useDecryptedCredentials();
  const [matrices, setMatrices] = useState<Matrix[] | null>(null);
  const [unreadable, setUnreadable] = useState(0);
  const [dialog, setDialog] = useState<TextDialogSpec | null>(null);

  const load = useCallback(async () => {
    if (!privateKey) return;
    try {
      const res = await api.get('/matrices');
      const opened = await Promise.all((res.data.data as Parameters<typeof openMatrix>[0][])
        .map(m => openMatrix(m, privateKey).catch(() => null)));
      setMatrices(opened.filter((m): m is Matrix => m !== null));
      setUnreadable(opened.filter(m => m === null).length);
    } catch {
      toast.error('Failed to load matrices.');
      setMatrices([]);
    }
  }, [privateKey]);

  useEffect(() => { load(); }, [load]);

  const facts = (id: string) => {
    const meta = decrypted.get(id);
    const item = credentials.find(c => c.id === id);
    return meta && item ? { hasPassword: meta.hasPassword, expiryDate: item.expiryDate } : undefined;
  };

  const add = (title: string, initial: string, layoutOf?: Matrix) => setDialog({
    title, submitLabel: 'Create', fields: [{ label: 'Matrix name', initial, placeholder: 'e.g. Banks, Servers' }],
    onSubmit: ([name]) => {
      if (!publicKey) return 'Vault is locked.';
      createMatrix(layoutOf ? copyLayout(layoutOf.data, name) : emptyMatrix(name), publicKey)
        .then(id => navigate(`/matrices/${id}`))
        .catch(err => toast.error(apiErrorMessage(err, 'Failed to create the matrix.')));
    },
  });

  const remove = async (matrix: Matrix) => {
    if (!confirm(`Delete the matrix "${matrix.data.name}"? Your credentials are not deleted.`)) return;
    try {
      await api.delete(`/matrices/${matrix.id}`);
      setMatrices(prev => prev!.filter(m => m.id !== matrix.id));
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Failed to delete the matrix.'));
    }
  };

  return (
    <div className="p-4 sm:p-6 max-w-3xl mx-auto">
      <div className="flex items-center justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Matrices</h1>
          <p className="text-sm text-slate-500">Check that every expected credential has been entered.</p>
        </div>
        <button onClick={() => add('New matrix', '')}
          className="flex items-center gap-1.5 bg-indigo-600 text-white px-3 py-2 rounded-lg text-sm font-medium hover:bg-indigo-700 shrink-0">
          <Plus className="w-4 h-4" /> New Matrix
        </button>
      </div>

      {unreadable > 0 && (
        <p className="mb-3 text-sm text-red-600">{unreadable} matrix(es) could not be decrypted with your current key.</p>
      )}

      {matrices === null || loadingCredentials ? (
        <div className="flex justify-center py-16"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600" /></div>
      ) : matrices.length === 0 ? (
        <p className="text-sm text-slate-500 bg-white border border-slate-200 rounded-xl p-6">
          No matrices yet. Create one, add people or servers as rows and what each should have as columns.
        </p>
      ) : (
        <ul className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
          {matrices.map(m => {
            const { filled, total } = progress(m.data, facts);
            return (
              <li key={m.id} data-testid="matrix-item" className="flex items-center gap-3 px-4 py-3">
                <Link to={`/matrices/${m.id}`} className="flex-1 min-w-0">
                  <p className="font-medium text-slate-800 truncate">{m.data.name}</p>
                  <p className="text-xs text-slate-500">{total ? `${filled} of ${total} filled` : 'No cells yet'}</p>
                </Link>
                {total > 0 && (
                  <div className="hidden sm:block w-32 h-2 bg-slate-100 rounded-full overflow-hidden">
                    <div className="h-full bg-emerald-500" style={{ width: `${(100 * filled) / total}%` }} />
                  </div>
                )}
                <button onClick={() => add('Duplicate matrix', `${m.data.name} copy`, m)}
                  aria-label={`Duplicate ${m.data.name}`} title="Duplicate rows and columns"
                  className="p-1.5 text-slate-400 hover:text-indigo-600"><Copy className="w-4 h-4" /></button>
                <button onClick={() => remove(m)} aria-label={`Delete ${m.data.name}`} title="Delete"
                  className="p-1.5 text-slate-400 hover:text-red-600"><Trash2 className="w-4 h-4" /></button>
              </li>
            );
          })}
        </ul>
      )}

      {dialog && <TextDialog spec={dialog} onClose={() => setDialog(null)} />}
    </div>
  );
}
