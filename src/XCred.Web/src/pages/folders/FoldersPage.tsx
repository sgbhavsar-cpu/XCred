import { useEffect, useState } from 'react';
import { Plus, RefreshCw, Share2, ChevronRight, ChevronDown, Edit2, Trash2, Check, X, Folder as FolderIcon, FolderOpen, GripVertical, CornerLeftUp, ShieldOff, AlertTriangle, FileSpreadsheet } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { DndContext, DragOverlay, MeasuringStrategy, pointerWithin, useDraggable, useDroppable } from '@dnd-kit/core';
import api from '@/api/client';
import { cn, credentialTypeLabel, isExpired, folderSpacer, credentialIndent } from '@/lib/utils';
import { buildCredentialsCsv, downloadCsv } from '@/lib/csv';
import { nameMatches, useCredentialSearch } from '@/lib/search';
import { CREDENTIAL_TYPES } from '@/lib/vault';
import { useDecryptedCredentials } from '@/hooks/useDecryptedCredentials';
import type { CredentialListItem, DecryptedCredentialMeta } from '@/hooks/useDecryptedCredentials';
import { useCredentialDnd } from '@/hooks/useCredentialDnd';
import { useViewMode } from '@/hooks/useViewMode';
import CredentialRow from '@/components/CredentialRow';
import CredentialGridView from '@/components/CredentialGridView';
import ViewModeToggle from '@/components/ViewModeToggle';
import BulkActionBar from '@/components/BulkActionBar';
import { QuickCreateFolderModal } from '@/components/QuickCreateModals';
import SelectAllButton from '@/components/SelectAllButton';
import ToolbarIconButton from '@/components/ToolbarIconButton';
import SearchInput from '@/components/SearchInput';
import ScopeShareModal from '@/components/ScopeShareModal';
import type { ShareScope } from '@/components/ScopeShareModal';
import { useShareRules } from '@/hooks/useShareRules';
import { useCredentialShares } from '@/hooks/useCredentialShares';
import Select from '@/components/Select';
import { apiErrorMessage } from '@/lib/apiError';
import { useAuthStore } from '@/store/authStore';
import { PrivacyButton, PrivateBadge, PrivateCheckbox, confirmPrivacyChange } from '@/components/Privacy';

interface FolderItem {
  id: string;
  name: string;
  parentFolderId: string | null;
  sortOrder: number;
  credentialCount: number;
  /** This user may rename, move and delete the folder. */
  canManage: boolean;
  isPrivate: boolean;
  /** This user created the folder. */
  isOwner: boolean;
  children: FolderItem[];
}

export default function FoldersPage() {
  const navigate = useNavigate();
  const canCreate = useAuthStore(s => s.canMaintain());
  const { credentials, decrypted, loading: credsLoading, refetch: refetchCredentials, deleteCredential, bulkAssign, bulkEdit, bulkDelete, bulkShare, copyPassword, duplicateCredential } = useDecryptedCredentials();
  const { viewMode, setViewMode } = useViewMode();
  const shares = useCredentialShares(decrypted);
  const sharedNames = (id: string) => shares.activeFor(id).map(s => s.sharedWithUsername ?? s.sharedWithGroupName ?? '?');
  const shareRules = useShareRules();
  const [shareScope, setShareScope] = useState<ShareScope | null>(null);
  const [filterType, setFilterType] = useState('');

  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [foldersLoading, setFoldersLoading] = useState(true);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newParentId, setNewParentId] = useState('');
  const [newPrivate, setNewPrivate] = useState(false);
  const [quickParent, setQuickParent] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [noPasswordFilter, setNoPasswordFilter] = useState(false);
  const [expiredFilter, setExpiredFilter] = useState(false);

  const loadFolders = async () => {
    setFoldersLoading(true);
    try {
      const res = await api.get('/folders');
      setFolders(res.data.data);
    } finally { setFoldersLoading(false); }
  };

  useEffect(() => { loadFolders(); }, []);

  const createFolder = async () => {
    if (!newName.trim()) return;
    try {
      await api.post('/folders', { name: newName.trim(), parentFolderId: newParentId || null, isPrivate: newPrivate });
      await loadFolders();
      setNewName(''); setNewParentId(''); setNewPrivate(false); setCreating(false);
      toast.success('Folder created.');
    } catch (err) { toast.error(apiErrorMessage(err, 'Failed to create.')); }
  };

  const updateFolder = async (id: string) => {
    if (!editName.trim()) return;
    // Must resend the folder's current parentFolderId/sortOrder too, not just the new name —
    // the API takes a full replace, so omitting them would silently un-nest this folder and
    // reset its sort position on every rename.
    const current = folderById(folders).get(id);
    try {
      await api.put(`/folders/${id}`, {
        name: editName.trim(),
        parentFolderId: current?.parentFolderId ?? null,
        sortOrder: current?.sortOrder ?? 0,
      });
      await loadFolders();
      setEditingId(null);
      toast.success('Folder renamed.');
    } catch (err) { toast.error(apiErrorMessage(err, 'Failed to rename.')); }
  };

  const moveFolder = async (id: string, newParentId: string | null) => {
    const byId = folderById(folders);
    const current = byId.get(id);
    if (!current) return;
    if (current.parentFolderId === newParentId) return; // already there
    if (newParentId && isDescendant(current, newParentId)) {
      toast.error('Cannot move a folder into its own subtree.');
      return;
    }
    if (newParentId && byId.get(newParentId)?.isPrivate && !current.isPrivate
      && !confirm(`Move "${current.name}" into a private folder? It will become private too, so only you will see it.`)) return;
    try {
      await api.put(`/folders/${id}`, { name: current.name, parentFolderId: newParentId, sortOrder: current.sortOrder });
      await loadFolders();
      toast.success(newParentId ? 'Folder moved.' : 'Moved to top level.');
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Failed to move folder.'));
    }
  };

  const togglePrivacy = async (folder: FolderItem) => {
    if (!confirmPrivacyChange('folder', folder.name, !folder.isPrivate)) return;
    try {
      await api.put(`/folders/${folder.id}`, {
        name: folder.name, parentFolderId: folder.parentFolderId, sortOrder: folder.sortOrder, isPrivate: !folder.isPrivate,
      });
      await Promise.all([loadFolders(), shareRules.reload()]);
      toast.success(folder.isPrivate ? 'Folder is now public.' : 'Folder is now private.');
    } catch (err) { toast.error(apiErrorMessage(err, 'Failed to update the folder.')); }
  };

  const deleteFolder = async (id: string) => {
    const isPrivate = !!folderById(folders).get(id)?.isPrivate;
    if (!confirm(`Delete this folder${isPrivate ? '' : ' for everyone'}? Credentials inside will be moved to "No Folder" and its subfolders move up one level.`
      + (isPrivate ? ' The credentials are then no longer private: a team you are in that shares everything will see them.' : ' If the folder is shared, that sharing ends.'))) return;
    try {
      await api.delete(`/folders/${id}`);
      await Promise.all([loadFolders(), refetchCredentials(), shareRules.reload()]);
      toast.success('Folder deleted.');
    } catch (err) { toast.error(apiErrorMessage(err, 'Failed to delete.')); }
  };

  const shareFolder = (folder: FolderItem) =>
    setShareScope({ kind: 'folder', id: folder.id, name: folder.name, isPrivate: folder.isPrivate });

  const toggleExpand = (id: string) => setExpanded(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const toggleSelect = (id: string) => setSelectedIds(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const clearSelection = () => setSelectedIds(new Set());

  const handleDeleteCredential = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm('Delete this credential? This cannot be undone.')) return;
    try {
      await deleteCredential(id);
      toast.success('Credential deleted.');
    } catch { toast.error('Failed to delete.'); }
  };

  const handleDuplicateCredential = async (id: string) => {
    try {
      const newId = await duplicateCredential(id);
      if (!newId) { toast.error('Failed to duplicate credential.'); return; }
      toast.success('Credential duplicated.');
      navigate(`/credentials/${newId}/edit`);
    } catch { toast.error('Failed to duplicate credential.'); }
  };

  const handleCopyPassword = async (id: string) => {
    try {
      const ok = await copyPassword(id);
      toast[ok ? 'success' : 'error'](ok ? 'Password copied to clipboard.' : 'Nothing to copy for this credential.');
    } catch { toast.error('Failed to copy password.'); }
  };

  const { sensors, active, handleDragStart, handleDragEnd } = useCredentialDnd(async (kind, dragId, targetId) => {
    if (kind === 'folder') {
      await moveFolder(dragId, targetId);
      return;
    }
    const cred = credentials.find(c => c.id === dragId);
    if (cred && cred.folderId === targetId) return;
    try {
      await bulkAssign([dragId], { updateFolder: true, folderId: targetId });
      toast.success(targetId ? 'Moved to folder.' : 'Removed from folder.');
    } catch (err) { toast.error(apiErrorMessage(err, 'Failed to move credential.')); }
  });

  // Search: credential fields always; in the tree view a matching folder name also pulls in every
  // credential in that folder and its subfolders (grid view is a flat credential table, so there
  // only the credentials' own fields are searched).
  const { active: searching, tokens, scores } = useCredentialSearch(credentials, decrypted, search);
  const matchedFolderIds = new Set<string>();
  if (searching && viewMode !== 'grid') {
    const walk = (list: FolderItem[], inherited: boolean) => {
      for (const f of list) {
        const hit = inherited || nameMatches(f.name, tokens);
        if (hit) matchedFolderIds.add(f.id);
        walk(f.children, hit);
      }
    };
    walk(folders, false);
  }

  const matchesSearch = (c: CredentialListItem) => {
    if (filterType && c.type !== filterType) return false;
    if (noPasswordFilter && decrypted.get(c.id)?.hasPassword !== false) return false;
    if (expiredFilter && !isExpired(c.expiryDate)) return false;
    if (!searching) return true;
    return scores.has(c.id) || (!!c.folderId && matchedFolderIds.has(c.folderId));
  };
  const activeFilter = !!search || !!filterType || noPasswordFilter || expiredFilter;
  const visibleCredentials = credentials.filter(matchesSearch);
  if (searching) visibleCredentials.sort((a, b) => (scores.get(b.id) ?? 0) - (scores.get(a.id) ?? 0));

  const handleExportCsv = () => {
    downloadCsv(`xcred-folders-${new Date().toISOString().slice(0, 10)}.csv`, buildCredentialsCsv(visibleCredentials, decrypted));
    toast.success(`Exported ${visibleCredentials.length} credential${visibleCredentials.length === 1 ? '' : 's'} to CSV.`);
  };

  const byFolder = new Map<string, CredentialListItem[]>();
  const unassigned: CredentialListItem[] = [];
  for (const c of visibleCredentials) {
    if (!c.folderId) { unassigned.push(c); continue; }
    if (!byFolder.has(c.folderId)) byFolder.set(c.folderId, []);
    byFolder.get(c.folderId)!.push(c);
  }

  const flatFolders = flattenFolderList(folders);
  const loading = foldersLoading || credsLoading;
  const refreshAll = () => { loadFolders(); refetchCredentials(); };

  const nothingAtAll = folders.length === 0 && unassigned.length === 0;
  const nothingVisible = activeFilter && folders.every(f => !folderSubtreeHasMatch(f, byFolder)) && unassigned.length === 0;

  const allVisibleSelected = visibleCredentials.length > 0 && visibleCredentials.every(c => selectedIds.has(c.id));
  const toggleSelectAll = () => setSelectedIds(allVisibleSelected ? new Set() : new Set(visibleCredentials.map(c => c.id)));

  return (
    <div className="p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Folders</h1>
          <p className="text-slate-500 text-sm">Common to everyone unless marked private. You see the credentials you own or that are shared with you.</p>
        </div>
        {canCreate && (
          <button onClick={() => setCreating(true)}
            className="flex items-center gap-2 shrink-0 whitespace-nowrap bg-indigo-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-indigo-700 transition-colors">
            <Plus className="w-4 h-4" /> New Folder
          </button>
        )}
      </div>

      {/* Search + type filter */}
      <div className="flex flex-wrap gap-3 mb-5">
        <SearchInput value={search} onChange={setSearch} className="flex-1 min-w-[16rem]"
          placeholder="Search name, IP, user, notes, tags… (any words, any order)" />
        <Select className="w-52" ariaLabel="Filter by type" value={filterType} onChange={setFilterType}
          options={[{ value: '', label: 'All Types' }, ...CREDENTIAL_TYPES.map(t => ({ value: t, label: credentialTypeLabel(t) }))]} />
        <ViewModeToggle viewMode={viewMode} onChange={setViewMode} />
        <button onClick={refreshAll} title="Refresh" className="p-2 border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors">
          <RefreshCw className="w-4 h-4 text-slate-500" />
        </button>
      </div>

      {creating && (
        <div className="bg-white rounded-xl border border-indigo-200 p-4 mb-4 space-y-3">
          <h3 className="text-sm font-semibold text-slate-700">New Folder</h3>
          <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="Folder name"
            autoFocus onKeyDown={e => e.key === 'Enter' && createFolder()}
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
          <div>
            <label className="block text-xs text-slate-500 mb-1">Parent Folder (optional)</label>
            <Select value={newParentId} onChange={setNewParentId} ariaLabel="Parent folder"
              options={[{ value: '', label: 'None (top-level)' }, ...flatFolders.map(f => ({ value: f.id, label: f.name }))]}
              onCreate={() => setQuickParent(true)} createTitle="Create a new folder" />
          </div>
          <PrivateCheckbox checked={newPrivate} onChange={setNewPrivate}
            forced={!!newParentId && !!folderById(folders).get(newParentId)?.isPrivate} />
          <div className="flex gap-2">
            <button onClick={() => { setCreating(false); setNewName(''); setNewParentId(''); setNewPrivate(false); }}
              className="flex-1 py-2 border border-slate-200 rounded-lg text-sm text-slate-600 hover:bg-slate-50">Cancel</button>
            <button onClick={createFolder}
              className="flex-1 py-2 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700">Create</button>
          </div>
        </div>
      )}

      {quickParent && (
        <QuickCreateFolderModal parentOptions={flatFolders.map(f => ({ value: f.id, label: f.name }))}
          onClose={() => setQuickParent(false)}
          onCreated={async f => { await loadFolders(); setNewParentId(f.id); setQuickParent(false); }} />
      )}

      <div className="flex flex-wrap gap-3 mb-4">
        <ToolbarIconButton icon={ShieldOff} active={noPasswordFilter} onClick={() => setNoPasswordFilter(v => !v)}
          title="Show only credentials missing a password" />
        <ToolbarIconButton icon={AlertTriangle} active={expiredFilter} onClick={() => setExpiredFilter(v => !v)}
          title="Show only expired credentials" />
        <ToolbarIconButton icon={FileSpreadsheet} onClick={handleExportCsv} disabled={visibleCredentials.length === 0}
          title="Export filtered list to CSV" />
        <SelectAllButton allSelected={allVisibleSelected} onToggle={toggleSelectAll} disabled={visibleCredentials.length === 0} />
      </div>

      <BulkActionBar selectedIds={selectedIds} credentials={credentials} decrypted={decrypted}
        bulk={{ bulkEdit, bulkDelete, bulkShare }} onClear={clearSelection} onShared={shares.reload} />

      {loading ? (
        <div className="flex justify-center py-16"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600" /></div>
      ) : viewMode === 'grid' ? (
        visibleCredentials.length === 0 ? (
          <div className="text-center py-16 text-slate-400">
            <p className="text-4xl mb-3">🔐</p>
            <p className="font-medium">No credentials match your search.</p>
          </div>
        ) : (
          <CredentialGridView credentials={visibleCredentials} decrypted={decrypted}
            onOpen={id => navigate(`/credentials/${id}`)}
            onDelete={handleDeleteCredential}
            onTagClick={tagId => navigate(`/credentials?tag=${tagId}`)}
            selectedIds={selectedIds} onToggleSelect={toggleSelect} onToggleSelectAll={toggleSelectAll}
            sharedWith={sharedNames} onShowShares={shares.open}
          />
        )
      ) : nothingAtAll ? (
        <div className="text-center py-16 text-slate-400">
          <FolderOpen className="w-10 h-10 mx-auto mb-3 opacity-30" />
          <p className="font-medium">No folders yet.</p>
          {canCreate && <button onClick={() => setCreating(true)} className="mt-3 text-indigo-600 text-sm hover:underline">Create the first folder →</button>}
        </div>
      ) : nothingVisible ? (
        <div className="text-center py-16 text-slate-400">
          <p className="text-4xl mb-3">🔍</p>
          <p className="font-medium">No credentials match your search.</p>
        </div>
      ) : (
        // pointerWithin, not dnd-kit's default rectIntersection: the "move to top level" zone
        // sits right above the (much taller) folder tree, so overlap-area-based detection would
        // keep resolving to the tree underneath even once the cursor is past the boundary.
        // Pointer-position-based detection follows the cursor itself instead.
        <DndContext sensors={sensors} collisionDetection={pointerWithin}
          measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
          onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
          {/* Absolutely positioned, not part of normal flow — always mounted (never
              conditionally rendered) and toggled by opacity/pointer-events only, so it never
              affects layout either way: not a permanent gap above the folder card while
              inactive, and no shift of every row's position out from under wherever the drag
              interaction (or a test) had just measured it, right as a drag starts. */}
          <div className="relative">
            <DroppableRow id="root" testId="folder-root-drop-zone"
              className={cn(
                'absolute inset-x-0 bottom-full mb-2 flex items-center gap-2 px-5 py-3 rounded-lg border-2 border-dashed bg-white text-sm transition-opacity z-10',
                active?.kind === 'folder'
                  ? 'border-slate-300 text-slate-500 opacity-100'
                  : 'border-transparent text-transparent opacity-0 pointer-events-none select-none',
              )}>
              <CornerLeftUp className="w-4 h-4 shrink-0" /> Drop here to move to the top level
            </DroppableRow>

            <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100 overflow-hidden">
              {folders.length > 0 && (
                <FolderTree
                  folders={folders} depth={0}
                  byFolder={byFolder} decrypted={decrypted}
                  expanded={expanded} toggleExpand={toggleExpand} activeFilter={activeFilter}
                  editingId={editingId} editName={editName}
                  setEditingId={setEditingId} setEditName={setEditName}
                  onUpdate={updateFolder} onDelete={deleteFolder}
                  onAddCredential={id => navigate(`/credentials/new?folderId=${id}&returnTo=${encodeURIComponent('/folders')}`)}
                  onOpenCredential={id => navigate(`/credentials/${id}`)}
                  onEditCredential={id => navigate(`/credentials/${id}/edit`)}
                  onDuplicateCredential={handleDuplicateCredential}
                  onCopyPassword={handleCopyPassword}
                  onDeleteCredential={handleDeleteCredential}
                  onTagClick={tagId => navigate(`/credentials?tag=${tagId}`)}
                  selectedIds={selectedIds} onToggleSelect={toggleSelect}
                  sharedNames={sharedNames} onShowShares={shares.open} onShareFolder={shareFolder} folderSharedWith={shareRules.sharedWith}
                  onTogglePrivacy={togglePrivacy}
                />
              )}

              {unassigned.length > 0 && (
                <div>
                  {folders.length > 0 && (
                    <DroppableRow id="unassigned" className="px-5 py-2 bg-slate-50">
                      <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Unassigned</p>
                    </DroppableRow>
                  )}
                  <div className="divide-y divide-slate-100">
                    {unassigned.map(cred => (
                      <CredentialRow key={cred.id} cred={cred} decrypted={decrypted.get(cred.id)}
                        onOpen={() => navigate(`/credentials/${cred.id}`)}
                        onEdit={() => navigate(`/credentials/${cred.id}/edit`)}
                        onDuplicate={() => handleDuplicateCredential(cred.id)}
                        onCopyPassword={() => handleCopyPassword(cred.id)}
                        onDelete={e => handleDeleteCredential(cred.id, e)}
                        onTagClick={tagId => navigate(`/credentials?tag=${tagId}`)}
                        draggable selectable
                        selected={selectedIds.has(cred.id)} selectionActive={selectedIds.size > 0}
                        sharedWith={sharedNames(cred.id)} onShowShares={() => shares.open(cred.id)}
                        onToggleSelect={() => toggleSelect(cred.id)}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          <DragOverlay>
            {active?.kind === 'folder' && (
              <div className="flex items-center gap-2 bg-white border border-indigo-300 shadow-lg rounded-lg px-4 py-2.5 text-sm font-medium text-slate-800">
                <FolderIcon className="w-4 h-4 text-amber-500" /> {folderById(folders).get(active.id)?.name ?? 'Folder'}
              </div>
            )}
            {active?.kind === 'cred' && (
              <div className="flex items-center gap-2 bg-white border border-indigo-300 shadow-lg rounded-lg px-4 py-2.5 text-sm font-medium text-slate-800">
                {credentialTypeLabel(credentials.find(c => c.id === active.id)?.type ?? '')}: {decrypted.get(active.id)?.name ?? 'Credential'}
              </div>
            )}
          </DragOverlay>
        </DndContext>
      )}

      {shares.dialog}
      {shareScope && (
        <ScopeShareModal scope={shareScope} rules={shareRules.rules}
          onChanged={async () => { await Promise.all([shareRules.reload(), shares.reload()]); }} onClose={() => setShareScope(null)} />
      )}
    </div>
  );
}

function DroppableRow({ id, dragId, onClick, className, children, testId }: {
  id: string; dragId?: string; onClick?: () => void; className: string; children: React.ReactNode; testId?: string;
}) {
  const { setNodeRef: setDropRef, isOver } = useDroppable({ id: `drop:${id}` });
  const { attributes, listeners, setNodeRef: setDragRef, isDragging } = useDraggable({
    id: dragId ?? `__nodrag__${id}`,
    disabled: !dragId,
  });
  const setNodeRef = (node: HTMLElement | null) => { setDropRef(node); setDragRef(node); };
  return (
    <div ref={setNodeRef} onClick={onClick} data-testid={testId}
      className={cn(className, isOver && 'ring-2 ring-inset ring-indigo-400 bg-indigo-50/60', isDragging && 'opacity-40')}>
      {dragId && (
        <button type="button" {...attributes} {...listeners}
          onClick={e => e.stopPropagation()}
          className="shrink-0 text-slate-300 hover:text-slate-500 cursor-grab active:cursor-grabbing touch-none" title="Drag to move">
          <GripVertical className="w-4 h-4" />
        </button>
      )}
      {children}
    </div>
  );
}

function FolderTree({
  folders, depth, byFolder, decrypted, expanded, toggleExpand, activeFilter,
  editingId, editName, setEditingId, setEditName, onUpdate, onDelete,
  onAddCredential, onOpenCredential, onEditCredential, onDuplicateCredential, onCopyPassword, onDeleteCredential, onTagClick,
  selectedIds, onToggleSelect, sharedNames, onShowShares, onShareFolder, folderSharedWith, onTogglePrivacy, parentPrivate = false,
}: {
  folders: FolderItem[]; depth: number;
  byFolder: Map<string, CredentialListItem[]>; decrypted: Map<string, DecryptedCredentialMeta>;
  expanded: Set<string>; toggleExpand: (id: string) => void; activeFilter: boolean;
  editingId: string | null; editName: string;
  setEditingId: (id: string | null) => void; setEditName: (name: string) => void;
  onUpdate: (id: string) => void; onDelete: (id: string) => void;
  onAddCredential: (id: string) => void; onOpenCredential: (id: string) => void;
  onEditCredential: (id: string) => void; onDuplicateCredential: (id: string) => void; onCopyPassword: (id: string) => void;
  onDeleteCredential: (id: string, e: React.MouseEvent) => void; onTagClick: (tagId: string) => void;
  selectedIds: Set<string>; onToggleSelect: (id: string) => void;
  sharedNames: (id: string) => string[]; onShowShares: (id: string) => void; onShareFolder: (folder: FolderItem) => void;
  /** Who the folder itself is shared with. */
  folderSharedWith: (id: string) => string[];
  onTogglePrivacy: (folder: FolderItem) => void; parentPrivate?: boolean;
}) {
  return (
    <>
      {folders.filter(f => !activeFilter || folderSubtreeHasMatch(f, byFolder)).map(folder => {
        const members = byFolder.get(folder.id) ?? [];
        // Only auto-open because of an active filter when THIS folder's own direct members
        // matched — a folder shown solely because a descendant matched (folderSubtreeHasMatch)
        // stays collapsed here; that descendant applies this same check at its own level.
        const isOpen = expanded.has(folder.id) || (activeFilter && members.length > 0);
        const isEditing = editingId === folder.id;
        const sharedTo = folderSharedWith(folder.id);
        return (
          <div key={folder.id}>
            <DroppableRow id={folder.id} dragId={isEditing || !folder.canManage ? undefined : `folder:${folder.id}`}
              onClick={() => !isEditing && toggleExpand(folder.id)}
              className={cn('flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-1 px-3 sm:px-5 py-3.5', depth > 0 && 'bg-slate-50/60', !isEditing && 'cursor-pointer hover:bg-slate-50 transition-colors')}>
              {depth > 0 && <div style={{ '--sp-m': `${folderSpacer(depth).m}px`, '--sp-d': `${folderSpacer(depth).d}px` } as React.CSSProperties}
                className="shrink-0 w-[var(--sp-m)] sm:w-[var(--sp-d)]" />}
              {isOpen ? <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" /> : <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />}

              <div className={cn('w-9 h-9 rounded-lg flex items-center justify-center shrink-0', depth === 0 ? 'bg-amber-100' : 'bg-amber-50')}>
                <FolderIcon className={cn('w-4.5 h-4.5', depth === 0 ? 'text-amber-600' : 'text-amber-400')} />
              </div>

              {isEditing ? (
                <>
                  <input value={editName} onChange={e => setEditName(e.target.value)} autoFocus
                    onClick={e => e.stopPropagation()}
                    onKeyDown={e => { if (e.key === 'Enter') onUpdate(folder.id); if (e.key === 'Escape') setEditingId(null); }}
                    className="flex-1 px-3 py-1.5 border border-indigo-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                  <button onClick={e => { e.stopPropagation(); onUpdate(folder.id); }} className="p-1.5 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 transition-colors"><Check className="w-3.5 h-3.5" /></button>
                  <button onClick={e => { e.stopPropagation(); setEditingId(null); }} className="p-1.5 text-slate-400 hover:text-slate-600 transition-colors"><X className="w-3.5 h-3.5" /></button>
                </>
              ) : (
                <>
                  <div className="flex-1 min-w-[7rem]">
                    <p className="text-sm font-semibold text-slate-800 break-words sm:truncate">{folder.name}{folder.isPrivate && <> <PrivateBadge /></>}</p>
                    <p className="text-xs text-slate-400 mt-0.5">
                      {members.length === 0 ? 'Empty' : `${members.length} credential${members.length !== 1 ? 's' : ''}`}
                    </p>
                  </div>

                  <div className="flex items-center gap-1 shrink-0 w-full sm:w-auto justify-end">
                    <button onClick={e => { e.stopPropagation(); onAddCredential(folder.id); }}
                      className="p-1.5 rounded hover:bg-indigo-50 text-slate-400 hover:text-indigo-600 transition-colors" title="Add credential to this folder">
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                    <button onClick={e => { e.stopPropagation(); onShareFolder(folder); }} data-testid="share-folder"
                      className={cn('p-1.5 rounded hover:bg-indigo-50 hover:text-indigo-600 transition-colors', sharedTo.length > 0 ? 'text-indigo-600' : 'text-slate-400')}
                      title={sharedTo.length > 0 ? `Folder shared with ${sharedTo.join(', ')}` : 'Share this folder and its subfolders'}>
                      <Share2 className="w-3.5 h-3.5" />
                    </button>
                    {/* Inside a private folder everything is private, so there is nothing to switch. */}
                    {!parentPrivate && <PrivacyButton item={folder} onToggle={() => onTogglePrivacy(folder)} />}
                    {folder.canManage && (
                      <>
                        <button onClick={e => { e.stopPropagation(); setEditingId(folder.id); setEditName(folder.name); }}
                          className="p-1.5 rounded hover:bg-indigo-50 text-slate-400 hover:text-indigo-600 transition-colors" title="Rename">
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        <button onClick={e => { e.stopPropagation(); onDelete(folder.id); }}
                          className="p-1.5 rounded hover:bg-red-50 text-slate-400 hover:text-red-500 transition-colors" title="Delete">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </>
              )}
            </DroppableRow>

            {isOpen && !isEditing && (
              members.length === 0 ? (
                <div className="pr-5 py-4 text-xs text-slate-400 bg-slate-50/50 pl-[var(--pl-m)] sm:pl-[var(--pl-d)]"
                  style={{ '--pl-m': `${credentialIndent(depth).m}px`, '--pl-d': `${credentialIndent(depth).d}px` } as React.CSSProperties}>
                  No credentials directly in this folder yet. <button onClick={() => onAddCredential(folder.id)} className="text-indigo-600 hover:underline">Add one</button>.
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {members.map(cred => (
                    <CredentialRow key={cred.id} cred={cred} decrypted={decrypted.get(cred.id)}
                      onOpen={() => onOpenCredential(cred.id)}
                      onEdit={() => onEditCredential(cred.id)}
                      onDuplicate={() => onDuplicateCredential(cred.id)}
                      onCopyPassword={() => onCopyPassword(cred.id)}
                      onDelete={e => onDeleteCredential(cred.id, e)}
                      onTagClick={onTagClick}
                      indent indentLevel={depth} draggable selectable
                      selected={selectedIds.has(cred.id)} selectionActive={selectedIds.size > 0}
                      sharedWith={sharedNames(cred.id)} onShowShares={() => onShowShares(cred.id)}
                      onToggleSelect={() => onToggleSelect(cred.id)}
                    />
                  ))}
                </div>
              )
            )}

            {folder.children.length > 0 && (
              <div className="border-t border-slate-100">
                <FolderTree
                  folders={folder.children} depth={depth + 1}
                  byFolder={byFolder} decrypted={decrypted}
                  expanded={expanded} toggleExpand={toggleExpand} activeFilter={activeFilter}
                  editingId={editingId} editName={editName}
                  setEditingId={setEditingId} setEditName={setEditName}
                  onUpdate={onUpdate} onDelete={onDelete}
                  onAddCredential={onAddCredential} onOpenCredential={onOpenCredential}
                  onEditCredential={onEditCredential} onDuplicateCredential={onDuplicateCredential} onCopyPassword={onCopyPassword}
                  onDeleteCredential={onDeleteCredential} onTagClick={onTagClick}
                  selectedIds={selectedIds} onToggleSelect={onToggleSelect}
                  sharedNames={sharedNames} onShowShares={onShowShares} onShareFolder={onShareFolder} folderSharedWith={folderSharedWith}
                  onTogglePrivacy={onTogglePrivacy} parentPrivate={folder.isPrivate}
                />
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

function flattenFolderList(folders: FolderItem[], prefix = ''): Array<{ id: string; name: string }> {
  const result: Array<{ id: string; name: string }> = [];
  for (const f of folders) {
    result.push({ id: f.id, name: prefix + f.name });
    if (f.children.length) result.push(...flattenFolderList(f.children, prefix + f.name + ' / '));
  }
  return result;
}

function folderById(folders: FolderItem[]): Map<string, FolderItem> {
  const map = new Map<string, FolderItem>();
  (function index(list: FolderItem[]) {
    for (const f of list) { map.set(f.id, f); index(f.children); }
  })(folders);
  return map;
}

/** True if candidateId is folder itself or anywhere in its subtree — used to block dropping a
 *  folder onto one of its own descendants, which would otherwise create a cycle in the tree. */
function isDescendant(folder: FolderItem, candidateId: string): boolean {
  if (folder.id === candidateId) return true;
  return folder.children.some(child => isDescendant(child, candidateId));
}

/** True if folder directly holds a search-matching credential, or any descendant folder does —
 *  a parent stays visible during a search as long as something inside its subtree matches, even
 *  if nothing directly in the parent itself does. */
function folderSubtreeHasMatch(folder: FolderItem, byFolder: Map<string, CredentialListItem[]>): boolean {
  if ((byFolder.get(folder.id)?.length ?? 0) > 0) return true;
  return folder.children.some(child => folderSubtreeHasMatch(child, byFolder));
}
