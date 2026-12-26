import { CREDENTIAL_FIELDS } from './vault';
import { hasAccountsField, readAccounts } from './accounts';
import { passwordStrength } from './crypto';
import type { CredentialListItem, DecryptedCredentialMeta } from '@/hooks/useDecryptedCredentials';

export type HealthIssue = 'expired' | 'expiring' | 'reused' | 'weak' | 'missing';

export interface VaultHealth {
  /** Share of the checked credentials that have no issue, 0-100; null when there is nothing to check. */
  score: number | null;
  issues: Record<HealthIssue, string[]>;
}

/** Login passwords only: PINs, card and document numbers are short or fixed by someone else. */
function passwords(type: string, meta: DecryptedCredentialMeta | undefined): string[] {
  const fields = meta?.fields;
  if (!fields) return [];
  const defs = CREDENTIAL_FIELDS[type] ?? [];
  const values = hasAccountsField(defs)
    ? readAccounts(fields).map(a => a.password)
    : defs.filter(d => d.type === 'password' && /password$/i.test(d.key)).map(d => fields[d.key]);
  return values.filter((v): v is string => !!v);
}

const DAY = 24 * 60 * 60 * 1000;

export function daysLeft(expiryDate: string): number {
  return Math.floor(new Date(expiryDate).getTime() / DAY) - Math.floor(Date.now() / DAY);
}

/** Runs in the browser on the decrypted vault: the server never sees a password. Pass only the
 *  credentials the user can fix (their own). */
export function vaultHealth(
  credentials: CredentialListItem[],
  decrypted: Map<string, DecryptedCredentialMeta>,
  warningDays: number,
): VaultHealth {
  const issues: VaultHealth['issues'] = { expired: [], expiring: [], reused: [], weak: [], missing: [] };
  const usedBy = new Map<string, Set<string>>();
  for (const c of credentials) {
    const meta = decrypted.get(c.id);
    if (c.expiryDate) {
      const left = daysLeft(c.expiryDate);
      if (left < 0) issues.expired.push(c.id);
      else if (left <= warningDays) issues.expiring.push(c.id);
    }
    if (meta && !meta.hasPassword) issues.missing.push(c.id);
    const mine = passwords(c.type, meta);
    if (mine.some(p => p.length < 8 || passwordStrength(p).score <= 1)) issues.weak.push(c.id);
    for (const p of mine) {
      if (!usedBy.has(p)) usedBy.set(p, new Set());
      usedBy.get(p)!.add(c.id);
    }
  }
  issues.reused = [...new Set([...usedBy.values()].filter(ids => ids.size > 1).flatMap(ids => [...ids]))];
  const affected = new Set(Object.values(issues).flat());
  return {
    score: credentials.length ? Math.round(100 * (credentials.length - affected.size) / credentials.length) : null,
    issues,
  };
}
