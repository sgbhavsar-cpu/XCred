import { useCallback, useEffect, useState } from 'react';
import api from '@/api/client';

/** A folder or credential group shared as a whole, with one user or one team. */
export interface ShareRule {
  id: string;
  folderId: string | null;
  credentialGroupId: string | null;
  name: string;
  userId: string | null;
  username: string | null;
  teamId: string | null;
  teamName: string | null;
  sharedByUsername: string;
  expiresAt: string | null;
  createdAt: string;
  canManage: boolean;
}

export const ruleExpired = (r: ShareRule) => !!r.expiresAt && new Date(r.expiresAt) <= new Date();
export const ruleRecipient = (r: ShareRule) => r.teamId ? `team ${r.teamName}` : r.username ?? '?';

export function useShareRules() {
  const [rules, setRules] = useState<ShareRule[]>([]);
  const reload = useCallback(async () => {
    try { setRules((await api.get('/share-rules')).data.data); }
    catch { /* the folder just isn't marked as shared */ }
  }, []);
  useEffect(() => { reload(); }, [reload]);

  /** Names of whoever this folder/group is currently shared with. */
  const sharedWith = (id: string) => rules
    .filter(r => (r.folderId === id || r.credentialGroupId === id) && !ruleExpired(r)).map(ruleRecipient);

  return { rules, reload, sharedWith };
}
