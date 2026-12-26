import { Lock, LockOpen } from 'lucide-react';

/** Folders and credential groups are common to everyone unless their creator makes them private. */
export interface PrivacyInfo {
  isPrivate: boolean;
  /** This user created it — only they may switch it between public and private. */
  isOwner: boolean;
  canManage: boolean;
}

export function PrivateBadge() {
  return (
    <span title="Only you can see this" data-testid="private-badge"
      className="inline-flex items-center gap-1 shrink-0 align-middle px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[11px] font-medium">
      <Lock className="w-3 h-3" /> Private
    </span>
  );
}

/** "Private" tick box for the create forms. `forced` = the chosen parent folder is private. */
export function PrivateCheckbox({ checked, onChange, forced = false }: {
  checked: boolean; onChange: (value: boolean) => void; forced?: boolean;
}) {
  return (
    <label className="flex items-start gap-2 text-sm text-slate-700 cursor-pointer">
      <input type="checkbox" checked={checked || forced} disabled={forced} onChange={e => onChange(e.target.checked)}
        className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" />
      <span>
        Private
        <span className="block text-xs text-slate-500">
          {forced ? 'Everything inside a private folder is private.' : 'Only you can see it. Leave unticked to make it visible to everyone.'}
        </span>
      </span>
    </label>
  );
}

/** One-click switch, shown only to the creator. */
export function PrivacyButton({ item, onToggle }: { item: PrivacyInfo; onToggle: () => void }) {
  if (!item.isOwner || !item.canManage) return null;
  const Icon = item.isPrivate ? Lock : LockOpen;
  const title = item.isPrivate ? 'Make public (visible to everyone)' : 'Make private (visible only to you)';
  return (
    <button type="button" onClick={e => { e.stopPropagation(); onToggle(); }} title={title} aria-label={title}
      className="p-1.5 rounded hover:bg-indigo-50 text-slate-400 hover:text-indigo-600 transition-colors">
      <Icon className="w-3.5 h-3.5" />
    </button>
  );
}

export function confirmPrivacyChange(kind: 'folder' | 'credential group', name: string, makePrivate: boolean): boolean {
  return confirm(makePrivate
    ? `Make "${name}" private? Only you will see this ${kind}${kind === 'folder' ? ' and its subfolders' : ''}. Sharing the ${kind} as a whole stops, and so does access that comes from a team. Credentials you shared one by one stay shared.`
    : `Make "${name}" public? Everyone will see this ${kind}'s name. Its credentials stay visible only to you, the people you share them with, and any team you are in that shares everything.`);
}
