import { useEffect, useState } from 'react';
import { ShieldOff, Users, X } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '@/api/client';
import Select from '@/components/Select';
import { apiErrorMessage } from '@/lib/apiError';
import { syncAutomaticShares } from '@/lib/autoShare';
import { roleLabel, roleOnShared } from '@/lib/roles';
import { formatDate } from '@/lib/utils';
import { useAuthStore } from '@/store/authStore';
import { ruleExpired, ruleRecipient } from '@/hooks/useShareRules';
import type { ShareRule } from '@/hooks/useShareRules';
import type { ShareRecipient } from '@/components/BulkShareModal';

export interface ShareScope { kind: 'folder' | 'group'; id: string; name: string; isPrivate: boolean }

const plural = (n: number) => `${n} credential${n !== 1 ? 's' : ''}`;

/** Share a whole folder / credential group: what is in it now and whatever is added later. Also
 *  lists who it is shared with, and stops it. */
export default function ScopeShareModal({ scope, rules, onChanged, onClose }: {
  scope: ShareScope;
  /** Every rule the user can see; the dialog picks the ones for this folder/group. */
  rules: ShareRule[];
  onChanged: () => Promise<void> | void;
  onClose: () => void;
}) {
  const isAdmin = useAuthStore(s => s.isAdmin());
  const [people, setPeople] = useState<ShareRecipient[] | null>(null);
  const [teams, setTeams] = useState<Array<{ id: string; name: string; memberCount: number }>>([]);
  const [target, setTarget] = useState('');
  const [expiry, setExpiry] = useState('');
  const [busy, setBusy] = useState(false);

  const what = scope.kind === 'folder' ? 'folder' : 'credential group';
  const canPickTeam = isAdmin && !scope.isPrivate;
  const current = rules.filter(r => (scope.kind === 'folder' ? r.folderId : r.credentialGroupId) === scope.id);

  useEffect(() => {
    api.get('/users').then(r => setPeople(r.data.data)).catch(() => { toast.error('Failed to load users.'); setPeople([]); });
    if (canPickTeam) api.get('/groups').then(r => setTeams(r.data.data)).catch(() => toast.error('Failed to load teams.'));
  }, [canPickTeam]);

  const isTeam = target.startsWith('team:');
  const targetId = target.slice(target.indexOf(':') + 1);

  const share = async () => {
    setBusy(true);
    try {
      await api.post('/share-rules', {
        [scope.kind === 'folder' ? 'folderId' : 'credentialGroupId']: scope.id,
        [isTeam ? 'teamId' : 'userId']: targetId,
        expiresAt: expiry || null,
      });
      const name = isTeam ? `team ${teams.find(t => t.id === targetId)?.name}` : people?.find(p => p.id === targetId)?.username;
      const done = await syncAutomaticShares().catch(() => null);
      if (!done) toast.error(`${scope.name} is shared with ${name}, but some credentials still have to be shared. This is retried automatically.`);
      else toast.success(`${done.credentials > 0 ? `Shared ${plural(done.credentials)} from ${scope.name} with ${name}` : `${scope.name} is shared with ${name}`}. New ones are shared automatically.`);
      await onChanged();
      onClose();
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Share failed.'));
    } finally { setBusy(false); }
  };

  const stop = async (rule: ShareRule) => {
    const who = ruleRecipient(rule);
    if (!confirm(rule.teamId
      ? `Stop sharing "${scope.name}" with ${who}? Members lose access to each other's credentials in it, except those shared in another way.`
      : `Stop sharing "${scope.name}" with ${who}? They lose access to all your credentials in it, including any you shared with them one by one.`)) return;
    setBusy(true);
    try {
      const { stillShared } = (await api.delete(`/share-rules/${rule.id}`)).data.data as { stillShared: number };
      toast.success(`Stopped sharing with ${who}.`);
      if (stillShared > 0) toast(`${who} can still open ${plural(stillShared)} here, through a team or another shared folder or group.`, { duration: 8000 });
      await onChanged();
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Failed to stop sharing.'));
    } finally { setBusy(false); }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div data-testid="scope-share-modal" className="bg-white rounded-xl shadow-xl max-w-md w-full p-5 space-y-4 max-h-[85vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Users className="w-4 h-4 text-indigo-600 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-800 truncate">Share {what} <span className="text-indigo-700">{scope.name}</span></h3>
          </div>
          <button onClick={onClose} aria-label="Close" className="p-1 text-slate-400 hover:text-slate-600 rounded"><X className="w-4 h-4" /></button>
        </div>

        {current.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs font-medium text-slate-500">Shared with</p>
            {current.map(r => (
              <div key={r.id} data-testid="share-rule" className="flex items-center justify-between gap-2 border border-slate-200 rounded-lg px-3 py-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-800 truncate">{ruleRecipient(r)}</p>
                  <p className="text-xs text-slate-400">
                    {r.expiresAt ? `${ruleExpired(r) ? 'Ended' : 'Until'} ${formatDate(r.expiresAt)}` : 'No end date'}
                    {r.teamId && ` · set by ${r.sharedByUsername}`}
                  </p>
                </div>
                {r.canManage && (
                  <button onClick={() => stop(r)} disabled={busy}
                    className="flex items-center gap-1.5 shrink-0 px-3 py-1 rounded-md text-xs font-medium border border-red-200 text-red-600 hover:bg-red-50 disabled:opacity-40">
                    <ShieldOff className="w-3.5 h-3.5" /> Stop sharing
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        <div>
          <label className="block text-xs font-medium text-slate-500 mb-1">Share with</label>
          <Select value={target} onChange={setTarget} ariaLabel="Share with"
            placeholder={people === null ? 'Loading…' : canPickTeam ? 'Select a user or team…' : 'Select a user…'}
            options={[
              ...(canPickTeam ? teams.map(t => ({ value: `team:${t.id}`, label: `Team ${t.name}`, hint: `(${t.memberCount} member${t.memberCount === 1 ? '' : 's'}, both ways)` })) : []),
              ...(people ?? []).map(p => ({ value: `user:${p.id}`, label: p.username, hint: `(${p.email}) · ${roleLabel(p.role)}, ${roleOnShared(p.role)}` })),
            ]} />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-500 mb-1">Access expires <span className="text-slate-400 font-normal">(optional)</span></label>
          <input type="date" value={expiry} onChange={e => setExpiry(e.target.value)} min={new Date().toISOString().split('T')[0]}
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
        </div>

        <div className="bg-indigo-50 border border-indigo-100 rounded-lg p-3 text-xs text-indigo-700">
          {isTeam
            ? `Every member sees all members' credentials in this ${what}, now and in future. Each member's are shared when they next sign in.`
            : `They get your credentials in this ${what}${scope.kind === 'folder' ? ' and its subfolders' : ''}, now and in future. Other people's stay hidden, and so does anything in ${scope.isPrivate ? 'another' : 'a'} private folder or group.`}
        </div>

        <div className="flex gap-2 pt-1">
          <button onClick={onClose} disabled={busy}
            className="flex-1 py-2 border border-slate-200 rounded-lg text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-50">Close</button>
          <button onClick={share} disabled={!target || busy}
            className="flex-1 py-2 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700 disabled:opacity-50">
            {busy ? 'Working…' : 'Share'}
          </button>
        </div>
      </div>
    </div>
  );
}
