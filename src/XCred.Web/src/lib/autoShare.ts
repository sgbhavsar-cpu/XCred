import api, { VAULT_CHANGED } from '@/api/client';
import { decryptKeyWithPrivateKey, encryptKeyWithPublicKey } from '@/lib/crypto';
import { useAuthStore } from '@/store/authStore';

/** Fired after automatic shares were added or removed, so "shared" icons can refresh. */
export const SHARES_CHANGED = 'xcred:shares-changed';

interface Pending {
  credentialId: string;
  dataIv: string;
  encryptedCredentialKey: string;
  recipients: Array<{ userId: string; username: string; publicKey: string; via: string }>;
}

export interface AutoShareResult { credentials: number; people: string[]; via: string[] }

const NOTHING: AutoShareResult = { credentials: 0, people: [], via: [] };
let queue: Promise<unknown> = Promise.resolve();

/** Finishes what sharing a folder, group or team started: the server knows who should have access,
 *  but only the owner's browser can wrap a credential's key for them. Runs one at a time; whatever
 *  fails stays pending and is picked up by the next run. */
export function syncAutomaticShares(): Promise<AutoShareResult> {
  const run = queue.then(shareOutstanding, shareOutstanding);
  queue = run.catch(() => {});
  return run;
}

async function shareOutstanding(): Promise<AutoShareResult> {
  const { privateKey } = useAuthStore.getState();
  if (!privateKey) return NOTHING;
  const pending: Pending[] = (await api.get('/shares/automatic/pending')).data.data;
  if (pending.length === 0) return NOTHING;

  const credentials = new Set<string>(), people = new Set<string>(), via = new Set<string>();
  let items: Array<{ credentialId: string; userId: string; dataIv: string; encryptedCredentialKey: string }> = [];
  const flush = async () => {
    if (items.length === 0) return;
    const batch = items;
    items = [];
    await api.post('/shares/automatic', { items: batch });
  };

  for (const c of pending) {
    try {
      const key = await decryptKeyWithPrivateKey(privateKey, c.encryptedCredentialKey);
      const wrapped = await Promise.all(c.recipients.map(async r => ({
        credentialId: c.credentialId, userId: r.userId, dataIv: c.dataIv,
        encryptedCredentialKey: await encryptKeyWithPublicKey(r.publicKey, key),
      })));
      items.push(...wrapped);
      credentials.add(c.credentialId);
      for (const r of c.recipients) { people.add(r.username); r.via.split('; ').forEach(v => via.add(v)); }
    } catch (err) {
      console.warn('Could not share credential automatically', c.credentialId, err);
    }
    if (items.length >= 100) await flush();
  }
  await flush();
  window.dispatchEvent(new Event(SHARES_CHANGED));
  return { credentials: credentials.size, people: [...people], via: [...via] };
}

export { VAULT_CHANGED };
