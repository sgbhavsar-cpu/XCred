import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Folder, Layers, Share2, UserCheck, Users } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '@/api/client';
import Select from '@/components/Select';
import { apiErrorMessage } from '@/lib/apiError';
import { ROLES, roleLabel } from '@/lib/roles';
import type { Role } from '@/lib/roles';
import { ruleExpired, ruleRecipient } from '@/hooks/useShareRules';
import type { ShareRule } from '@/hooks/useShareRules';
import { formatDate, formatDateTime } from '@/lib/utils';
import { Card, Empty, Spinner } from './shared';

interface AdminUser { id: string; username: string; email: string; role: string; isActive: boolean; isApproved: boolean; createdAt: string; lastLoginAt: string | null }
interface Team { id: string; name: string; memberCount: number; sharesEverything: boolean }
interface Entry { id: string; timestamp: string; username: string | null; action: string; detail: string | null }

/** "FolderShared" -> "Folder shared". */
const readable = (action: string) => action.replace(/([a-z])([A-Z])/g, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`);

/** Admin only: who has access, what is shared, and what changed. */
export default function TeamTab() {
  const [data, setData] = useState<{ users: AdminUser[]; teams: Team[]; rules: ShareRule[]; log: Entry[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [roles, setRoles] = useState<Record<string, Role>>({});

  const load = async () => {
    setFailed(false);
    try {
      const [users, teams, rules, log] = await Promise.all([
        api.get('/admin/users?includeInactive=true'),
        api.get('/groups'),
        api.get('/share-rules'),
        api.get('/admin/audit-log', { params: { pageSize: 12 } }),
      ]);
      setData({ users: users.data.data, teams: teams.data.data, rules: rules.data.data, log: log.data.data.items });
    } catch { setFailed(true); }
  };
  useEffect(() => { load(); }, []);

  if (failed) return <Card><Empty>Could not load the team overview. <button onClick={load} className="text-indigo-700 font-semibold">Retry</button></Empty></Card>;
  if (!data) return <Spinner />;

  const pending = data.users.filter(u => !u.isApproved && u.isActive);
  const active = data.users.filter(u => u.isApproved && u.isActive);
  const shared = data.rules.filter(r => !ruleExpired(r));
  const sharingAll = data.teams.filter(t => t.sharesEverything);

  const approve = async (u: AdminUser) => {
    const role = roles[u.id] ?? 'ReadOnly';
    try {
      await api.post(`/admin/users/${u.id}/approve`, { role });
      toast.success(`${u.username} approved as ${roleLabel(role)}.`);
      await load();
    } catch (err) { toast.error(apiErrorMessage(err, 'Failed to approve user.')); }
  };

  const stats = [
    { label: 'Active users', value: active.length, icon: Users, to: '/admin' },
    { label: 'Teams', value: data.teams.length, icon: Users, to: '/groups' },
    { label: 'Shared folders and groups', value: shared.length, icon: Share2, to: '/shares' },
    { label: 'Waiting for approval', value: pending.length, icon: UserCheck, to: '/admin' },
  ];

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {stats.map(s => (
          <Link key={s.label} to={s.to} className="bg-white rounded-xl border border-slate-200 p-4 flex items-center gap-3 hover:bg-slate-50">
            <s.icon className="w-6 h-6 text-indigo-600 shrink-0" />
            <div>
              <p className="text-2xl font-bold text-slate-900">{s.value}</p>
              <p className="text-xs text-slate-500">{s.label}</p>
            </div>
          </Link>
        ))}
      </div>

      {pending.length > 0 && (
        <Card title="Waiting for approval" className="border-amber-300 bg-amber-50">
          <div className="space-y-2">
            {pending.map(u => (
              <div key={u.id} data-testid="pending-user" className="flex flex-wrap items-center gap-3">
                <div className="flex-1 min-w-[10rem]">
                  <p className="text-sm font-semibold text-slate-800">{u.username}</p>
                  <p className="text-xs text-slate-600">{u.email} · registered {formatDate(u.createdAt)}</p>
                </div>
                <div className="w-40">
                  <Select size="sm" ariaLabel={`Role for ${u.username}`} value={roles[u.id] ?? 'ReadOnly'}
                    onChange={v => setRoles(prev => ({ ...prev, [u.id]: v as Role }))}
                    options={ROLES.map(r => ({ value: r.value, label: r.label }))} />
                </div>
                <button onClick={() => approve(u)} className="min-h-10 px-4 rounded-lg text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700">Approve</button>
              </div>
            ))}
          </div>
        </Card>
      )}

      <div className="grid gap-5 lg:grid-cols-5 items-start">
        <div className="lg:col-span-3 space-y-5 min-w-0">
          <Card title="Shared folders, groups and teams" testId="team-shared"
            action={<Link to="/shares" className="text-xs font-semibold text-indigo-700 hover:underline">Manage</Link>}>
            {shared.length + sharingAll.length === 0 ? <Empty>No folder or group is shared.</Empty> : (
              <div className="divide-y divide-slate-100">
                {sharingAll.map(t => <Line key={t.id} icon={<Users className="w-4 h-4 text-indigo-600" />} title="All non-private credentials" sub={`With team ${t.name}`} />)}
                {shared.map(r => (
                  <Line key={r.id} icon={r.folderId ? <Folder className="w-4 h-4 text-indigo-600" /> : <Layers className="w-4 h-4 text-indigo-600" />}
                    title={r.name} sub={`With ${ruleRecipient(r)} · by ${r.sharedByUsername}`} />
                ))}
              </div>
            )}
          </Card>
          <Card title="People" action={<Link to="/admin" className="text-xs font-semibold text-indigo-700 hover:underline">Users</Link>}>
            <div className="divide-y divide-slate-100">
              {data.users.filter(u => u.isApproved || !u.isActive).map(u => (
                <Line key={u.id} icon={<span className="text-xs font-semibold text-slate-600">{u.username[0].toUpperCase()}</span>} title={u.username}
                  sub={`${roleLabel(u.role)} · ${!u.isActive ? 'deactivated' : u.lastLoginAt ? `last sign-in ${formatDate(u.lastLoginAt)}` : 'never signed in'}`} />
              ))}
            </div>
          </Card>
        </div>
        <Card title="Activity across the team" className="lg:col-span-2" testId="team-activity"
          action={<Link to="/admin" className="text-xs font-semibold text-indigo-700 hover:underline">Audit log</Link>}>
          <div className="divide-y divide-slate-100">
            {data.log.map(e => (
              <div key={e.id} className="py-2">
                <p className="text-sm text-slate-800"><span className="font-semibold">{e.username ?? 'Unknown'}</span> · {readable(e.action)}</p>
                <p className="text-xs text-slate-500 break-words">{[formatDateTime(e.timestamp), e.detail].filter(Boolean).join(' · ')}</p>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}

function Line({ icon, title, sub }: { icon: React.ReactNode; title: string; sub: string }) {
  return (
    <div className="flex items-center gap-3 py-2">
      <span className="w-8 h-8 rounded-lg bg-slate-100 flex items-center justify-center shrink-0">{icon}</span>
      <div className="min-w-0">
        <p className="text-sm font-semibold text-slate-800 truncate">{title}</p>
        <p className="text-xs text-slate-500 truncate">{sub}</p>
      </div>
    </div>
  );
}
