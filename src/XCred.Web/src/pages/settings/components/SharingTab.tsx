import { useState } from 'react';
import toast from 'react-hot-toast';
import api from '@/api/client';
import { apiErrorMessage } from '@/lib/apiError';
import { SHARES_CHANGED } from '@/lib/autoShare';

const CONFIRM_WORD = 'REMOVE';

/** Admin only: ends every share in the organisation, to start over. */
export default function SharingTab() {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);

  const removeAll = async (e: React.FormEvent) => {
    e.preventDefault();
    if (typed !== CONFIRM_WORD) return;
    setBusy(true);
    try {
      const { shares, rules, teams } = (await api.delete('/admin/sharing')).data.data as { shares: number; rules: number; teams: number };
      window.dispatchEvent(new Event(SHARES_CHANGED));
      setTyped('');
      toast.success(`All sharing removed: ${shares} credential share${shares === 1 ? '' : 's'}, ${rules} shared folder${rules === 1 ? '' : 's'}/group${rules === 1 ? '' : 's'}, ${teams} team${teams === 1 ? '' : 's'} sharing everything.`, { duration: 10000 });
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Failed to remove sharing.'));
    } finally { setBusy(false); }
  };

  return (
    <form onSubmit={removeAll} className="bg-white rounded-xl border border-red-200 p-4 sm:p-6 space-y-4">
      <h2 className="font-semibold text-slate-800">Remove all sharing</h2>
      <div className="text-sm text-slate-600 space-y-2">
        <p>This ends all sharing made so far <strong>by every user</strong>:</p>
        <ul className="list-disc pl-5">
          <li>credentials shared one by one or in bulk</li>
          <li>shared folders and credential groups</li>
          <li>"Members share all non-private credentials" on teams</li>
        </ul>
        <p>Everyone is left with only their own credentials. Credentials, folders, groups, teams and team members are kept.</p>
        <p className="text-red-600 font-medium">This cannot be undone. To get access back, it has to be shared again.</p>
      </div>
      <div>
        <label htmlFor="remove-sharing-confirm" className="block text-xs font-medium text-slate-500 mb-1">Type {CONFIRM_WORD} to confirm</label>
        <input id="remove-sharing-confirm" value={typed} onChange={e => setTyped(e.target.value)} autoComplete="off"
          className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-red-500" />
      </div>
      <button type="submit" disabled={typed !== CONFIRM_WORD || busy}
        className="px-4 py-2 bg-red-600 text-white rounded-lg text-sm font-medium hover:bg-red-700 disabled:opacity-50">
        {busy ? 'Removing…' : 'Remove all sharing'}
      </button>
    </form>
  );
}
