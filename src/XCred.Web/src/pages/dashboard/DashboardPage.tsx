import { useEffect, useState } from 'react';
import api from '@/api/client';
import { useAuthStore } from '@/store/authStore';
import { cn } from '@/lib/utils';
import MyVault from './components/MyVault';
import TeamTab from './components/TeamTab';
import { Card, Empty, Spinner } from './components/shared';

export default function DashboardPage() {
  const isAdmin = useAuthStore(s => s.user?.role === 'Admin');
  const [recentIds, setRecentIds] = useState<string[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState<'vault' | 'team'>('vault');

  const load = async () => {
    setFailed(false);
    try { setRecentIds((await api.get('/dashboard')).data.data.recentCredentialIds ?? []); }
    catch { setFailed(true); }
  };
  useEffect(() => { load(); }, []);

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <h1 className="text-2xl font-bold text-slate-900">Dashboard</h1>
        {isAdmin && (
          <div className="flex gap-1 bg-slate-100 rounded-xl p-1" role="tablist">
            {([['vault', 'My vault'], ['team', 'Team']] as const).map(([key, label]) => (
              <button key={key} role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
                className={cn('px-4 py-2 rounded-lg text-sm font-medium', tab === key ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900')}>
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
      {tab === 'team' && isAdmin ? <TeamTab />
        : failed ? <Card><Empty>Could not load the dashboard. <button onClick={load} className="text-indigo-700 font-semibold">Retry</button></Empty></Card>
        : recentIds === null ? <Spinner />
        : <MyVault recentIds={recentIds} />}
    </div>
  );
}
