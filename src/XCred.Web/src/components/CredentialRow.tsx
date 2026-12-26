import { Eye, Edit2, CopyPlus, KeyRound, Trash2, GripVertical, Folder, Share2 } from 'lucide-react';
import { useDraggable } from '@dnd-kit/core';
import { credentialTypeLabel, credentialTypeIcon, formatDate, cn, credentialIndent } from '@/lib/utils';
import { CREDENTIAL_FIELDS } from '@/lib/vault';
import { useAuthStore } from '@/store/authStore';
import type { CredentialListItem, DecryptedCredentialMeta } from '@/hooks/useDecryptedCredentials';

/** Shared row rendering used by the Credentials, Folders, and Tags pages so an expanded
 *  group/folder/tag looks identical to the flat credential list. `draggable` opts a row into
 *  dnd-kit dragging (id `cred:<id>`, see useCredentialDnd) and `selectable` adds a bulk-edit
 *  checkbox — both default off so pages that don't need them (e.g. Tags) are unaffected.
 *  `onEdit`/`onDuplicate`/`onCopyPassword` are optional too, so a caller that doesn't wire them
 *  up (there currently isn't one, but keeps this component reusable) just gets View/Delete as
 *  before. The Copy Password button only renders when this credential's type actually has a
 *  password-type field — nothing to copy for types that don't. Edit/Delete/dragging are withheld
 *  here, for every page, when this user may only view (or not delete) the credential. */
export default function CredentialRow({
  cred, decrypted, onOpen, onEdit, onDuplicate, onCopyPassword, onDelete, onTagClick,
  indent, indentLevel = 0, draggable: draggableProp, selectable, selected, selectionActive, onToggleSelect, folderLabel, sharedWith, onShowShares,
}: {
  cred: CredentialListItem;
  decrypted?: DecryptedCredentialMeta;
  onOpen: () => void;
  onEdit?: () => void;
  onDuplicate?: () => void;
  onCopyPassword?: () => void;
  onDelete: (e: React.MouseEvent) => void;
  onTagClick: (tagId: string) => void;
  indent?: boolean;
  /** Depth of the folder this row sits in (0 = top level); only used with `indent`, so rows in nested
   *  folders line up under their folder instead of all sharing the top-level indent. */
  indentLevel?: number;
  draggable?: boolean;
  selectable?: boolean;
  selected?: boolean;
  /** True while ANY credential on the page is selected: a click on the row then toggles its
   *  selection instead of opening it, so a stray click mid-selection can't navigate away. */
  selectionActive?: boolean;
  onToggleSelect?: () => void;
  /** Folder path to show as a badge — for pages (Credentials) that don't group rows by folder. */
  folderLabel?: string;
  /** Names of everyone this credential is currently shared with; shows a clickable icon when non-empty. */
  sharedWith?: string[];
  onShowShares?: () => void;
}) {
  const myId = useAuthStore(s => s.user?.id);
  const pad = credentialIndent(indentLevel);
  const draggable = draggableProp && cred.canEdit;
  const isExpired = cred.expiryDate && new Date(cred.expiryDate) < new Date();
  const hasPasswordField = (CREDENTIAL_FIELDS[cred.type] ?? []).some(f => f.type === 'password' || f.type === 'accounts');
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: `cred:${cred.id}`,
    disabled: !draggable,
  });

  return (
    <div ref={setNodeRef} data-testid="credential-row" data-selected={selected ? 'true' : undefined}
      onClick={selectable && selectionActive ? () => onToggleSelect?.() : onOpen}
      style={{
        ...(indent ? { '--pl-m': `${pad.m}px`, '--pl-d': `${pad.d}px` } : {}),
        ...(transform ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)`, zIndex: 20 } : {}),
      } as React.CSSProperties}
      className={cn('flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-1.5 px-3 sm:px-5 py-3.5 cursor-pointer transition-colors relative',
        selected ? 'bg-indigo-100/70 hover:bg-indigo-100 shadow-[inset_3px_0_0_0_var(--color-indigo-500)]' : cn('hover:bg-slate-50', indent && 'bg-slate-50/30'),
        indent && 'pl-[var(--pl-m)] sm:pl-[var(--pl-d)]', isDragging && 'opacity-40')}>
      {draggable && (
        <button type="button" {...attributes} {...listeners}
          onClick={e => e.stopPropagation()}
          className="shrink-0 text-slate-300 hover:text-slate-500 cursor-grab active:cursor-grabbing touch-none" title="Drag to move">
          <GripVertical className="w-4 h-4" />
        </button>
      )}
      {selectable && (
        <input type="checkbox" checked={!!selected}
          onClick={e => e.stopPropagation()}
          onChange={() => onToggleSelect?.()}
          className="shrink-0 w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" />
      )}
      <span className="text-2xl shrink-0">{credentialTypeIcon(cred.type)}</span>
      <div className="flex-1 min-w-[9rem]">
        <div className="flex items-center gap-2 min-w-0">
          <p className="text-sm font-semibold text-slate-800 truncate">{decrypted?.name ?? '…'}</p>
          {isExpired && <span className="text-xs bg-red-100 text-red-600 px-1.5 py-0.5 rounded-full font-medium shrink-0">Expired</span>}
          {cred.ownerId !== myId && (
            <span data-testid="shared-by" title={cred.canEdit ? 'Shared with you — you can edit it' : 'Shared with you — view only'}
              className="text-[11px] bg-sky-50 text-sky-700 rounded-full px-1.5 py-0.5 font-medium shrink-0">
              From {cred.ownerUsername}{!cred.canEdit && ' · view only'}
            </span>
          )}
          {sharedWith && sharedWith.length > 0 && (
            <button type="button" data-testid="shared-icon" onClick={e => { e.stopPropagation(); onShowShares?.(); }}
              title={`Shared with ${sharedWith.join(', ')} — click to manage`}
              className="flex items-center gap-0.5 text-indigo-600 bg-indigo-50 hover:bg-indigo-100 rounded-full px-1.5 py-0.5 text-[11px] font-medium shrink-0 transition-colors">
              <Share2 className="w-3 h-3" />{sharedWith.length}
            </button>
          )}
        </div>
        <p className="text-xs text-slate-400 truncate">
          {credentialTypeLabel(cred.type)}{decrypted?.username ? ` · ${decrypted.username}` : ''}
        </p>
        {folderLabel && (
          <p className="text-xs text-amber-700 mt-0.5 truncate flex items-center gap-1" title={`Folder: ${folderLabel}`} data-testid="credential-folder">
            <Folder className="w-3 h-3 shrink-0" /> {folderLabel}
          </p>
        )}
        {cred.tags.length > 0 && (
          <div className="flex gap-1 mt-1.5 flex-wrap">
            {cred.tags.slice(0, 5).map(tag => (
              <button key={tag.id}
                onClick={e => { e.stopPropagation(); onTagClick(tag.id); }}
                className="text-xs px-1.5 py-0.5 rounded-full font-medium text-white hover:opacity-80 transition-opacity"
                style={{ backgroundColor: tag.color }}
                title={`Filter by tag: ${tag.name}`}>
                {tag.name}
              </button>
            ))}
          </div>
        )}
      </div>
      {/* Below sm the action icons drop to their own line (date left, icons right) instead of squeezing the name to nothing. */}
      <div className="flex items-center gap-1 shrink-0 w-full sm:w-auto justify-end">
        <p className="text-xs text-slate-400 mr-auto sm:mr-2">{formatDate(cred.updatedAt)}</p>
        <button onClick={e => { e.stopPropagation(); onOpen(); }}
          className="p-1.5 rounded hover:bg-slate-100 text-slate-400 hover:text-indigo-600 transition-colors" title="View">
          <Eye className="w-3.5 h-3.5" />
        </button>
        {onEdit && cred.canEdit && (
          <button onClick={e => { e.stopPropagation(); onEdit(); }}
            className="p-1.5 rounded hover:bg-indigo-50 text-slate-400 hover:text-indigo-600 transition-colors" title="Edit">
            <Edit2 className="w-3.5 h-3.5" />
          </button>
        )}
        {onCopyPassword && hasPasswordField && (
          <button onClick={e => { e.stopPropagation(); onCopyPassword(); }}
            className="p-1.5 rounded hover:bg-indigo-50 text-slate-400 hover:text-indigo-600 transition-colors" title="Copy password">
            <KeyRound className="w-3.5 h-3.5" />
          </button>
        )}
        {onDuplicate && (
          <button onClick={e => { e.stopPropagation(); onDuplicate(); }}
            className="p-1.5 rounded hover:bg-indigo-50 text-slate-400 hover:text-indigo-600 transition-colors" title="Duplicate">
            <CopyPlus className="w-3.5 h-3.5" />
          </button>
        )}
        {cred.canManage && (
          <button onClick={onDelete}
            className="p-1.5 rounded hover:bg-red-50 text-slate-400 hover:text-red-500 transition-colors" title="Delete">
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}
