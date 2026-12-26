import { Link } from 'react-router-dom';
import { Copy, User } from 'lucide-react';
import { CREDENTIAL_FIELDS } from '@/lib/vault';
import { credentialTypeIcon, credentialTypeLabel } from '@/lib/utils';
import type { CredentialListItem, DecryptedCredentialMeta } from '@/hooks/useDecryptedCredentials';

/** Name of the field a copy button copies: the first password-type value the type has. */
export function secretOf(item: CredentialListItem, meta?: DecryptedCredentialMeta): { field: string; value: string } | null {
  const defs = CREDENTIAL_FIELDS[item.type] ?? [];
  // Server types expose their first account's password as `password` (useDecryptedCredentials).
  const field = defs.find(d => d.type === 'password')?.key ?? (defs.some(d => d.type === 'accounts') ? 'password' : null);
  const value = field ? meta?.fields?.[field] : undefined;
  return field && value ? { field, value } : null;
}

export default function CredentialLine({ item, meta, folder, onCopy, badge }: {
  item: CredentialListItem;
  meta?: DecryptedCredentialMeta;
  folder?: string;
  onCopy?: (item: CredentialListItem, value: string, field: string) => void;
  badge?: React.ReactNode;
}) {
  const name = meta?.name ?? credentialTypeLabel(item.type);
  const secret = secretOf(item, meta);
  const sub = [meta?.username, folder].filter(Boolean).join(' · ') || credentialTypeLabel(item.type);
  const button = 'w-11 h-11 shrink-0 flex items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50';
  return (
    <div className="flex items-center gap-3 py-2" data-testid="dashboard-credential">
      <span className="text-lg w-8 text-center shrink-0" aria-hidden="true">{credentialTypeIcon(item.type)}</span>
      <Link to={`/credentials/${item.id}`} className="flex-1 min-w-0 group">
        <p className="text-sm font-semibold text-slate-800 truncate group-hover:text-indigo-700">{name}</p>
        <p className="text-xs text-slate-500 truncate">{sub}</p>
      </Link>
      {badge}
      {onCopy && meta?.username && (
        <button type="button" className={button} title="Copy username" aria-label={`Copy username of ${name}`}
          onClick={() => onCopy(item, meta.username!, 'username')}><User className="w-4 h-4" /></button>
      )}
      {onCopy && secret && (
        <button type="button" className={button} title="Copy password" aria-label={`Copy password of ${name}`}
          onClick={() => onCopy(item, secret.value, secret.field)}><Copy className="w-4 h-4" /></button>
      )}
    </div>
  );
}
