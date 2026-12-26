import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Folder, KeyRound, Plus, Search, Share2, ShieldCheck, Upload } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '@/api/client';
import { useAuthStore, DEFAULT_ORG_SETTINGS } from '@/store/authStore';
import { useDecryptedCredentials } from '@/hooks/useDecryptedCredentials';
import type { CredentialListItem } from '@/hooks/useDecryptedCredentials';
import { useClipboard } from '@/hooks/useClipboard';
import { useCredentialSearch } from '@/lib/search';
import { daysLeft, vaultHealth } from '@/lib/health';
import type { HealthIssue } from '@/lib/health';
import { cn } from '@/lib/utils';
import PasswordGeneratorModal from '@/pages/credentials/components/PasswordGeneratorModal';
import CredentialLine from './CredentialLine';
import { Card, Empty, Spinner } from './shared';

const ISSUES: Array<{ key: HealthIssue; label: string; tone: string }> = [
  { key: 'expired', label: 'expired', tone: 'bg-red-100 text-red-800' },
  { key: 'expiring', label: 'expiring soon', tone: 'bg-amber-100 text-amber-800' },
  { key: 'reused', label: 'reused password', tone: 'bg-amber-100 text-amber-800' },
  { key: 'weak', label: 'weak password', tone: 'bg-amber-100 text-amber-800' },
  { key: 'missing', label: 'missing password', tone: 'bg-indigo-100 text-indigo-800' },
];

/** The everyday dashboard: find a credential and copy it, and see what needs fixing. */
export default function MyVault({ recentIds }: { recentIds: string[] }) {
  const navigate = useNavigate();
  const { user, orgSettings } = useAuthStore();
  const { credentials, decrypted, loading } = useDecryptedCredentials();
  const { countdown, copyToClipboard } = useClipboard();
  const [folders, setFolders] = useState<Array<{ id: string; name: string }>>([]);
  const [query, setQuery] = useState('');
  const [issue, setIssue] = useState<HealthIssue | null>(null);
  const [generating, setGenerating] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const warningDays = orgSettings?.expiryWarningDays ?? DEFAULT_ORG_SETTINGS.expiryWarningDays;

  useEffect(() => {
    api.get('/folders').then(r => setFolders(r.data.data)).catch(() => toast.error('Failed to load folders.'));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); searchRef.current?.focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const byId = useMemo(() => new Map(credentials.map(c => [c.id, c])), [credentials]);
  const folderName = useMemo(() => new Map(folders.map(f => [f.id, f.name])), [folders]);
  const search = useCredentialSearch(credentials, decrypted, query);
  const results = search.active
    ? [...search.scores].sort((a, b) => b[1] - a[1]).map(([id]) => byId.get(id)!).filter(Boolean)
    : [];
  const health = useMemo(
    () => vaultHealth(credentials.filter(c => c.ownerId === user?.id), decrypted, warningDays),
    [credentials, decrypted, user?.id, warningDays]);

  const recent = recentIds.map(id => byId.get(id)).filter((c): c is CredentialListItem => !!c).slice(0, 6);
  // Also what others shared with me: an expired shared login blocks me just the same.
  const attention = credentials
    .filter(c => c.expiryDate && daysLeft(c.expiryDate) <= warningDays)
    .sort((a, b) => daysLeft(a.expiryDate!) - daysLeft(b.expiryDate!));
  const topFolders = folders
    .map(f => ({ ...f, count: credentials.filter(c => c.folderId === f.id).length }))
    .filter(f => f.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  const copy = async (item: CredentialListItem, value: string, field: string) => {
    try {
      await copyToClipboard(value);
      api.post(`/credentials/${item.id}/copy`, null, { params: { field } }).catch(() => {});
      toast.success(field === 'username' ? 'Username copied.' : 'Password copied.');
    } catch { toast.error('Could not copy.'); }
  };

  const line = (c: CredentialListItem, badge?: React.ReactNode) => (
    <CredentialLine key={c.id} item={c} meta={decrypted.get(c.id)} folder={c.folderId ? folderName.get(c.folderId) : undefined}
      onCopy={copy} badge={badge} />
  );

  const expiryBadge = (c: CredentialListItem) => {
    const left = daysLeft(c.expiryDate!);
    return (
      <span className={cn('text-xs font-semibold px-2.5 py-1 rounded-full shrink-0',
        left < 0 ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-800')}>
        {left < 0 ? `Expired ${-left}d` : left === 0 ? 'Today' : `${left}d left`}
      </span>
    );
  };

  const action = 'flex items-center gap-2 min-h-11 px-4 rounded-lg text-sm font-semibold border border-slate-300 bg-white text-slate-700 hover:bg-slate-50';

  if (loading) return <Spinner />;

  return (
    <div className="space-y-5">
      <div className="max-w-3xl mx-auto space-y-4">
        <h2 className="text-2xl font-bold text-slate-900 text-center">What do you need, {user?.username}?</h2>
        <label className="flex items-center gap-3 bg-white border-2 border-indigo-600 rounded-2xl px-4 h-14 text-slate-500">
          <Search className="w-5 h-5 shrink-0" />
          <input ref={searchRef} value={query} onChange={e => setQuery(e.target.value)} autoFocus
            onKeyDown={e => {
              if (e.key === 'Escape') setQuery('');
              if (e.key === 'Enter' && results[0]) navigate(`/credentials/${results[0].id}`);
            }}
            aria-label="Search credentials" placeholder="Search name, username, URL or tag"
            className="flex-1 min-w-0 outline-none text-base text-slate-900" />
          <kbd className="hidden sm:inline text-xs bg-slate-100 text-slate-700 rounded-full px-2.5 py-1">Ctrl K</kbd>
        </label>
        {search.active && (
          <Card testId="search-results">
            {results.length === 0 ? <Empty>No credential matches.</Empty>
              : <div className="divide-y divide-slate-100">{results.slice(0, 8).map(c => line(c))}</div>}
            {results.length > 8 && <p className="text-xs text-slate-500 pt-2">{results.length - 8} more. Type more to narrow it down.</p>}
          </Card>
        )}
        <div className="flex flex-wrap justify-center gap-2">
          <Link to="/credentials/new" className="flex items-center gap-2 min-h-11 px-4 rounded-lg text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700">
            <Plus className="w-4 h-4" /> New credential
          </Link>
          <button type="button" onClick={() => setGenerating(true)} className={action}><KeyRound className="w-4 h-4" /> Generate password</button>
          <Link to="/settings?tab=import" className={action}><Upload className="w-4 h-4" /> Import</Link>
          <Link to="/folders" className={action}><Share2 className="w-4 h-4" /> Share a folder</Link>
        </div>
        {countdown > 0 && <p className="text-xs text-slate-500 text-center">Clipboard clears in {countdown}s</p>}
      </div>

      <Card testId="vault-health">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <ShieldCheck className={cn('w-8 h-8 shrink-0', health.score === 100 ? 'text-emerald-600' : 'text-amber-600')} />
          <div>
            <p className="font-semibold text-slate-800">Vault health{health.score !== null && `: ${health.score} / 100`}</p>
            <p className="text-xs text-slate-500">
              {health.score === null ? 'You have no credentials of your own to check.'
                : 'Share of your own credentials with no issue. Checked on this device.'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2 sm:ml-auto">
            {ISSUES.filter(i => health.issues[i.key].length > 0).map(i => (
              <button key={i.key} type="button" aria-pressed={issue === i.key} onClick={() => setIssue(issue === i.key ? null : i.key)}
                className={cn('text-xs font-semibold px-3 min-h-8 rounded-full', i.tone, issue === i.key && 'ring-2 ring-indigo-600')}>
                {health.issues[i.key].length} {i.label}
              </button>
            ))}
          </div>
        </div>
        {issue && health.issues[issue].length > 0 && (
          <div className="mt-3 border-t border-slate-100 divide-y divide-slate-100 max-h-80 overflow-y-auto" data-testid="health-list">
            {health.issues[issue].map(id => line(byId.get(id)!))}
          </div>
        )}
      </Card>

      <div className="grid gap-5 lg:grid-cols-5 items-start">
        <Card title="Recently used" className="lg:col-span-3" testId="recently-used"
          action={<Link to="/credentials" className="text-xs font-semibold text-indigo-700 hover:underline">All credentials</Link>}>
          {recent.length === 0 ? <Empty>Credentials you open or copy appear here.</Empty>
            : <div className="divide-y divide-slate-100">{recent.map(c => line(c))}</div>}
        </Card>
        <div className="lg:col-span-2 space-y-5 min-w-0">
          <Card title="Needs attention" testId="needs-attention">
            {attention.length === 0 ? <Empty>Nothing expired or expiring.</Empty>
              : <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">{attention.map(c => line(c, expiryBadge(c)))}</div>}
          </Card>
          {topFolders.length > 0 && (
            <Card title="Your folders">
              <div className="grid grid-cols-2 gap-2">
                {topFolders.map(f => (
                  <Link key={f.id} to={`/credentials?folder=${f.id}`}
                    className="flex items-center gap-2 border border-slate-200 rounded-lg px-3 py-2.5 text-sm text-slate-800 hover:bg-indigo-50 min-w-0">
                    <Folder className="w-4 h-4 text-indigo-600 shrink-0" />
                    <span className="flex-1 truncate">{f.name}</span>
                    <span className="text-slate-500">{f.count}</span>
                  </Link>
                ))}
              </div>
            </Card>
          )}
        </div>
      </div>

      {generating && (
        <PasswordGeneratorModal onClose={() => setGenerating(false)}
          onSelect={async value => {
            setGenerating(false);
            try { await copyToClipboard(value); toast.success('Password copied.'); }
            catch { toast.error('Could not copy.'); }
          }} />
      )}
    </div>
  );
}
