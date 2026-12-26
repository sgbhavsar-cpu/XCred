import { useEffect } from 'react';
import toast from 'react-hot-toast';
import { X } from 'lucide-react';
import { useAuthStore } from '@/store/authStore';
import { SHARES_CHANGED, syncAutomaticShares, VAULT_CHANGED } from '@/lib/autoShare';
import type { AutoShareResult } from '@/lib/autoShare';

const list = (names: string[]) => names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');

/** Tells the owner what was shared on their behalf. It stays until closed when they didn't just do
 *  something themselves, e.g. an Admin turned on team sharing while they were away. */
function announce(r: AutoShareResult, sticky: boolean) {
  if (r.credentials === 0) return;
  const text = `${r.credentials} of your credentials ${r.credentials === 1 ? 'is' : 'are'} now shared with ${list(r.people)} (${list(r.via)}).`;
  toast.success(t => (
    <span className="flex items-start gap-2" data-testid="auto-share-notice">
      <span>{text}</span>
      {sticky && (
        <button type="button" onClick={() => toast.dismiss(t.id)} aria-label="Dismiss" style={{ pointerEvents: 'auto' }}
          className="shrink-0 text-slate-400 hover:text-slate-700"><X className="w-4 h-4" /></button>
      )}
    </span>
  ), { duration: sticky ? Infinity : 8000 });
}

/** Mounted once for the whole app: shares whatever is outstanding when the vault is unlocked, after
 *  every change this user makes, and now and then in case somebody else changed what is shared. */
export default function AutomaticShares() {
  const privateKey = useAuthStore(s => s.privateKey);

  useEffect(() => {
    if (!privateKey) return;
    let timer: number | undefined;
    let last = 0;
    const run = async (sticky: boolean) => {
      last = Date.now();
      try { announce(await syncAutomaticShares(), sticky); } catch { /* still pending: the next run retries */ }
    };
    const onChange = (e: Event) => {
      const removed = (e as CustomEvent<{ accessRemoved: number }>).detail.accessRemoved;
      if (removed > 0) {
        toast(`Access changed: sharing ended for ${removed} credential${removed === 1 ? '' : 's'} because of this move.`, { duration: 8000 });
        window.dispatchEvent(new Event(SHARES_CHANGED));
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(() => run(false), 300);
    };
    const onFocus = () => { if (Date.now() - last > 60_000) run(true); };

    run(true);
    const interval = window.setInterval(() => run(true), 5 * 60_000);
    window.addEventListener(VAULT_CHANGED, onChange);
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(interval);
      window.removeEventListener(VAULT_CHANGED, onChange);
      window.removeEventListener('focus', onFocus);
    };
  }, [privateKey]);

  return null;
}
