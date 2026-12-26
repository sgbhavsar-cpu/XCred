import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Share2, ShieldOff, Clock, User, Users, CheckCircle2, Folder, Layers } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '@/api/client';
import { useAuthStore } from '@/store/authStore';
import { decryptCredentialData } from '@/lib/vault';
import { credentialTypeLabel, credentialTypeIcon, formatDate, formatDateTime } from '@/lib/utils';
import { cn } from '@/lib/utils';
import { apiErrorMessage } from '@/lib/apiError';
import { SHARES_CHANGED } from '@/lib/autoShare';
import { ruleExpired, ruleRecipient } from '@/hooks/useShareRules';
import type { ShareRule } from '@/hooks/useShareRules';

interface SharedCredential {
  id: string;
  credentialId: string;
  encryptedData: string;
  dataIv: string;
  encryptedCredentialKey: string;
  credentialType: string;
  sharedByUsername: string;
  sharedWithUserId?: string;
  sharedWithUsername?: string;
  sharedWithGroupId?: string;
  sharedWithGroupName?: string;
  expiresAt?: string;
  untilChanged: boolean;
  createdAt: string;
  isRevoked: boolean;
  isAutomatic: boolean;
  via?: string | null;
}

interface DecryptedShare extends SharedCredential { name: string }

interface Team { id: string; name: string; sharesEverything: boolean; members: Array<{ userId: string }> }

/** Something shared as a whole: a folder, a credential group, or everything in a team. */
interface Container {
  key: string;
  kind: 'folder' | 'group' | 'team';
  title: string;
  recipient: string;
  sharedBy?: string;
  createdAt?: string;
  expiresAt?: string;
  /** Present when the viewer may end it. */
  stop?: { url: string; method: 'delete' | 'put'; question: string };
}

function fromRule(r: ShareRule): Container {
  const who = ruleRecipient(r);
  const kind = r.folderId ? 'folder' : 'group';
  return {
    key: r.id, kind, title: r.name, recipient: who, sharedBy: r.sharedByUsername,
    createdAt: r.createdAt, expiresAt: r.expiresAt ?? undefined,
    stop: r.canManage ? {
      url: `/share-rules/${r.id}`, method: 'delete',
      question: r.teamId
        ? `Stop sharing "${r.name}" with ${who}? Members lose access to each other's credentials in it, except those shared in another way.`
        : `Stop sharing "${r.name}" with ${who}? They lose access to all your credentials in it, including any you shared with them one by one.`,
    } : undefined,
  };
}

function fromTeam(t: Team, canStop: boolean): Container {
  return {
    key: t.id, kind: 'team', title: 'All non-private credentials', recipient: `team ${t.name}`,
    stop: canStop ? {
      url: `/groups/${t.id}/sharing`, method: 'put',
      question: `Stop sharing all credentials within "${t.name}"? Members lose access to each other's credentials, except those shared in another way.`,
    } : undefined,
  };
}

type Tab = 'with-me' | 'by-me';

export default function SharesPage() {
  const { privateKey, user, isAdmin } = useAuthStore();
  const [received, setReceived] = useState<Container[]>([]);
  const [given, setGiven] = useState<Container[]>([]);
  const [tab, setTab] = useState<Tab>('with-me');
  const [withMe, setWithMe] = useState<DecryptedShare[]>([]);
  const [byMe, setByMe] = useState<DecryptedShare[]>([]);
  const [loading, setLoading] = useState(true);

  const decrypt = async (shares: SharedCredential[]): Promise<DecryptedShare[]> => {
    if (!privateKey) return shares.map(s => ({ ...s, name: credentialTypeLabel(s.credentialType) }));
    return Promise.all(shares.map(async s => {
      try {
        const fields = await decryptCredentialData(s.encryptedData, s.dataIv, s.encryptedCredentialKey, privateKey);
        return { ...s, name: fields.name ?? credentialTypeLabel(s.credentialType) };
      } catch {
        return { ...s, name: credentialTypeLabel(s.credentialType) };
      }
    }));
  };

  // What I share out carries a key wrapped for the recipient, so read the names from my own copies.
  const nameOwn = async (shares: SharedCredential[]): Promise<DecryptedShare[]> => {
    const names = new Map<string, string>();
    if (privateKey && shares.length > 0) {
      const own = (await api.get('/credentials', { params: { includeShared: true } })).data.data as
        Array<{ id: string; encryptedData: string; dataIv: string; encryptedCredentialKey: string }>;
      const wanted = new Set(shares.map(s => s.credentialId));
      await Promise.all(own.filter(c => wanted.has(c.id)).map(async c => {
        try {
          const { name } = await decryptCredentialData(c.encryptedData, c.dataIv, c.encryptedCredentialKey, privateKey);
          if (name) names.set(c.id, name as string);
        } catch { /* falls back to its type */ }
      }));
    }
    return shares.map(s => ({ ...s, name: names.get(s.credentialId) ?? credentialTypeLabel(s.credentialType) }));
  };

  const load = async () => {
    setLoading(true);
    try {
      const [withMeRes, byMeRes, rulesRes, receivedRes, teamsRes] = await Promise.all([
        api.get('/shares/shared-with-me'),
        api.get('/shares/shared-by-me'),
        api.get('/share-rules'),
        api.get('/share-rules/received'),
        api.get('/groups'),
      ]);
      // Credentials that follow from a shared folder, group or team are not listed one by one:
      // what was actually shared is shown instead.
      const byHand = (shares: SharedCredential[]) => shares.filter(s => !s.isAutomatic);
      setWithMe(await decrypt(byHand(withMeRes.data.data)));
      setByMe(await nameOwn(byHand(byMeRes.data.data)));

      const rules = rulesRes.data.data as ShareRule[];
      const sharingAll = (teamsRes.data.data as Team[]).filter(t => t.sharesEverything && t.members);
      const mine = sharingAll.filter(t => t.members.some(m => m.userId === user?.id));
      setReceived([
        ...mine.map(t => fromTeam(t, false)),
        ...(receivedRes.data.data as ShareRule[]).map(fromRule),
      ]);
      // An Admin sees every team's sharing here, so it can be stopped.
      setGiven([
        ...sharingAll.map(t => fromTeam(t, isAdmin())),
        ...rules.map(fromRule),
      ]);
    } catch {
      toast.error('Failed to load shares.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [privateKey]);

  const stopSharing = async (c: Container) => {
    if (!c.stop || !confirm(c.stop.question)) return;
    try {
      if (c.stop.method === 'put') await api.put(c.stop.url, { sharesEverything: false });
      else await api.delete(c.stop.url);
      window.dispatchEvent(new Event(SHARES_CHANGED));
      toast.success('Sharing stopped.');
      await load();
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Failed to stop sharing.'));
    }
  };

  const revoke = async (shareId: string) => {
    if (!confirm('Revoke this share? The recipient will lose access immediately.')) return;
    try {
      await api.delete(`/shares/${shareId}`);
      setByMe(prev => prev.filter(s => s.id !== shareId));
      toast.success('Share revoked.');
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Failed to revoke.'));
    }
  };

  const withMeActive = withMe.filter(s => !s.isRevoked);
  const byMeActive = byMe.filter(s => !s.isRevoked);
  const byMeRevoked = byMe.filter(s => s.isRevoked);

  return (
    <div className="p-4 sm:p-6 max-w-4xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-slate-900">Shared</h1>
        <p className="text-slate-500 text-sm">Folders, groups and credentials shared with you and by you.</p>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 bg-slate-100 rounded-xl p-1 mb-6 w-fit">
        {([
          { key: 'with-me' as Tab, label: 'Shared With Me', count: received.length + withMeActive.length },
          { key: 'by-me' as Tab, label: 'Shared By Me', count: given.length + byMeActive.length },
        ]).map(t => (
          <button key={t.key} onClick={() => setTab(t.key)}
            className={cn(
              'flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors',
              tab === t.key ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'
            )}>
            {t.label}
            {t.count > 0 && (
              <span className="bg-indigo-600 text-white text-xs rounded-full px-1.5 py-0.5 min-w-[18px] text-center">
                {t.count}
              </span>
            )}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="flex justify-center py-16">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600" />
        </div>
      ) : tab === 'with-me' ? (
        <div className="space-y-3">
          <Containers items={received} />
          {(withMeActive.length > 0 || received.length === 0) && <SharedWithMe shares={withMeActive} />}
        </div>
      ) : (
        <div className="space-y-3">
          <Containers items={given} onStop={stopSharing} />
          {(byMeActive.length > 0 || byMeRevoked.length > 0 || given.length === 0) && (
            <SharedByMe active={byMeActive} revoked={byMeRevoked} onRevoke={revoke} />
          )}
        </div>
      )}
    </div>
  );
}

const KINDS = {
  folder: { label: 'Folder and its subfolders', icon: Folder, to: '/folders' },
  group: { label: 'Credential group', icon: Layers, to: '/credentials' },
  team: { label: 'Team sharing', icon: Users, to: '/groups' },
};

function Containers({ items, onStop }: { items: Container[]; onStop?: (c: Container) => void }) {
  return (
    <>
      {items.map(c => {
        const { label, icon: Icon, to } = KINDS[c.kind];
        return (
          <div key={c.key} data-testid="shared-container" className="bg-white rounded-xl border border-slate-200 p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <Icon className="w-6 h-6 text-indigo-600 shrink-0" />
                <div className="min-w-0">
                  {c.title === '(private)'
                    ? <p className="font-semibold text-slate-900">Private {c.kind === 'folder' ? 'folder' : 'group'}</p>
                    : <Link to={to} className="font-semibold text-indigo-700 hover:underline break-words">{c.title}</Link>}
                  <p className="text-sm text-slate-500">{label}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge expiresAt={c.expiresAt} untilChanged={false} />
                {onStop && c.stop && (
                  <button onClick={() => onStop(c)}
                    className="flex items-center gap-1.5 px-3 py-1.5 border border-red-200 text-red-600 rounded-lg text-sm hover:bg-red-50 transition-colors">
                    <ShieldOff className="w-3.5 h-3.5" /> Stop sharing
                  </button>
                )}
              </div>
            </div>
            <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
              <MetaItem icon={<Users className="w-3.5 h-3.5" />} label="Shared with" value={c.recipient} />
              {c.sharedBy && <MetaItem icon={<User className="w-3.5 h-3.5" />} label="Shared by" value={c.sharedBy} />}
              {c.createdAt && <MetaItem icon={<Clock className="w-3.5 h-3.5" />} label="Shared on" value={formatDate(c.createdAt)} />}
            </div>
          </div>
        );
      })}
    </>
  );
}

function SharedWithMe({ shares }: { shares: DecryptedShare[] }) {
  if (shares.length === 0) {
    return (
      <EmptyState icon={<Share2 className="w-10 h-10 opacity-30" />} message="No credentials shared with you yet." />
    );
  }

  return (
    <div className="space-y-3">
      {shares.map(s => (
        <div key={s.id} className="bg-white rounded-xl border border-slate-200 p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <span className="text-2xl">{credentialTypeIcon(s.credentialType)}</span>
              <div>
                {s.sharedWithUserId
                  ? <Link to={`/credentials/${s.credentialId}`} className="font-semibold text-indigo-700 hover:underline">{s.name}</Link>
                  : <p className="font-semibold text-slate-900">{s.name}</p>}
                <p className="text-sm text-slate-500">{credentialTypeLabel(s.credentialType)}</p>
              </div>
            </div>
            <StatusBadge expiresAt={s.expiresAt} untilChanged={s.untilChanged} />
          </div>

          <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
            <MetaItem icon={<User className="w-3.5 h-3.5" />} label="Shared by" value={s.sharedByUsername} />
            <MetaItem icon={<Clock className="w-3.5 h-3.5" />} label="Shared on" value={formatDate(s.createdAt)} />
            {s.expiresAt && (
              <MetaItem icon={<Clock className="w-3.5 h-3.5" />} label="Expires" value={formatDateTime(s.expiresAt)} />
            )}
            {s.untilChanged && (
              <MetaItem icon={<ShieldOff className="w-3.5 h-3.5" />} label="Access" value="Revokes if credential changes" />
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function SharedByMe({ active, revoked, onRevoke }: {
  active: DecryptedShare[];
  revoked: DecryptedShare[];
  onRevoke: (id: string) => void;
}) {
  if (active.length === 0 && revoked.length === 0) {
    return <EmptyState icon={<Share2 className="w-10 h-10 opacity-30" />} message="You haven't shared any credentials yet." />;
  }

  return (
    <div className="space-y-6">
      {active.length > 0 && (
        <div>
          <h2 className="text-sm font-semibold text-slate-500 uppercase tracking-wide mb-3">
            Active ({active.length})
          </h2>
          <div className="space-y-3">
            {active.map(s => (
              <div key={s.id} className="bg-white rounded-xl border border-slate-200 p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="text-2xl">{credentialTypeIcon(s.credentialType)}</span>
                    <div>
                      <p className="font-semibold text-slate-900">{s.name}</p>
                      <p className="text-sm text-slate-500">{credentialTypeLabel(s.credentialType)}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge expiresAt={s.expiresAt} untilChanged={s.untilChanged} />
                    {!s.isAutomatic && <button
                      onClick={() => onRevoke(s.id)}
                      className="flex items-center gap-1.5 px-3 py-1.5 border border-red-200 text-red-600 rounded-lg text-sm hover:bg-red-50 transition-colors"
                    >
                      <ShieldOff className="w-3.5 h-3.5" />
                      Revoke
                    </button>}
                  </div>
                </div>

                <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                  {s.sharedWithUsername && (
                    <MetaItem icon={<User className="w-3.5 h-3.5" />} label="Shared with" value={s.sharedWithUsername} />
                  )}
                  {s.sharedWithGroupName && (
                    <MetaItem icon={<Users className="w-3.5 h-3.5" />} label="Shared with group" value={s.sharedWithGroupName} />
                  )}
                  <MetaItem icon={<Clock className="w-3.5 h-3.5" />} label="Shared on" value={formatDate(s.createdAt)} />
                  {s.isAutomatic && s.via && (
                    <MetaItem icon={<Share2 className="w-3.5 h-3.5" />} label="Through" value={s.via} />
                  )}
                  {s.expiresAt && (
                    <MetaItem icon={<Clock className="w-3.5 h-3.5" />} label="Expires" value={formatDateTime(s.expiresAt)} />
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {revoked.length > 0 && (
        <div>
          <h2 className="text-sm font-semibold text-slate-400 uppercase tracking-wide mb-3">
            Revoked / Expired ({revoked.length})
          </h2>
          <div className="space-y-2">
            {revoked.map(s => (
              <div key={s.id} className="bg-slate-50 rounded-xl border border-slate-200 px-5 py-3 opacity-60">
                <div className="flex items-center gap-3">
                  <span className="text-xl">{credentialTypeIcon(s.credentialType)}</span>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-slate-700 truncate">{s.name}</p>
                    <p className="text-xs text-slate-400">
                      {s.sharedWithUsername ?? s.sharedWithGroupName} · {formatDate(s.createdAt)}
                    </p>
                  </div>
                  <span className="text-xs text-slate-400 font-medium">Revoked</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function StatusBadge({ expiresAt, untilChanged }: { expiresAt?: string; untilChanged: boolean }) {
  if (expiresAt) {
    const expired = new Date(expiresAt) < new Date();
    return (
      <span className={cn('text-xs font-medium px-2 py-1 rounded-full flex items-center gap-1',
        expired ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-700')}>
        <Clock className="w-3 h-3" />
        {expired ? 'Expired' : `Until ${formatDate(expiresAt)}`}
      </span>
    );
  }
  if (untilChanged) {
    return (
      <span className="text-xs font-medium px-2 py-1 rounded-full bg-blue-100 text-blue-700 flex items-center gap-1">
        <ShieldOff className="w-3 h-3" />
        Until changed
      </span>
    );
  }
  return (
    <span className="text-xs font-medium px-2 py-1 rounded-full bg-emerald-100 text-emerald-700 flex items-center gap-1">
      <CheckCircle2 className="w-3 h-3" />
      No expiry
    </span>
  );
}

function MetaItem({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="flex items-center gap-2 text-slate-500">
      <span className="shrink-0 text-slate-400">{icon}</span>
      <span className="text-xs text-slate-400">{label}:</span>
      <span className="text-sm text-slate-700 font-medium truncate">{value}</span>
    </div>
  );
}

function EmptyState({ icon, message }: { icon: React.ReactNode; message: string }) {
  return (
    <div className="text-center py-16 text-slate-400">
      <div className="flex justify-center mb-3">{icon}</div>
      <p className="font-medium">{message}</p>
    </div>
  );
}
