import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Plus, RefreshCw, FolderOpen, Share2, ArrowLeft, X,
  ChevronDown, ChevronRight, Boxes, Settings, Trash2, ShieldOff, AlertTriangle, FileSpreadsheet,
} from 'lucide-react';
import { DndContext, DragOverlay, pointerWithin, useDroppable } from '@dnd-kit/core';
import api from '@/api/client';
import { useDecryptedCredentials } from '@/hooks/useDecryptedCredentials';
import { useCredentialDnd } from '@/hooks/useCredentialDnd';
import { useViewMode } from '@/hooks/useViewMode';
import CredentialRow from '@/components/CredentialRow';
import CredentialGridView from '@/components/CredentialGridView';
import ViewModeToggle from '@/components/ViewModeToggle';
import BulkActionBar from '@/components/BulkActionBar';
import SelectAllButton from '@/components/SelectAllButton';
import ToolbarIconButton from '@/components/ToolbarIconButton';
import SearchInput from '@/components/SearchInput';
import ScopeShareModal from '@/components/ScopeShareModal';
import type { ShareScope } from '@/components/ScopeShareModal';
import { useShareRules } from '@/hooks/useShareRules';
import { useCredentialShares } from '@/hooks/useCredentialShares';
import Select from '@/components/Select';
import { CREDENTIAL_TYPES } from '@/lib/vault';
import { credentialTypeLabel, isExpired } from '@/lib/utils';
import { cn } from '@/lib/utils';
import { buildCredentialsCsv, downloadCsv } from '@/lib/csv';
import { nameMatches, useCredentialSearch } from '@/lib/search';
import toast from 'react-hot-toast';
import { apiErrorMessage } from '@/lib/apiError';
import { useAuthStore } from '@/store/authStore';
import { PrivacyButton, PrivateBadge, PrivateCheckbox, confirmPrivacyChange } from '@/components/Privacy';
import type { PrivacyInfo } from '@/components/Privacy';

interface CredGroup extends PrivacyInfo { id: string; name: string; icon: string; credentialCount: number }
interface FolderInfo { id: string; name: string }
interface TagInfo { id: string; name: string; color: string }

const ALL_TYPES = CREDENTIAL_TYPES;
const ICON_OPTIONS = ['🏦', '📧', '🌐', '📱', '🏢', '🚗', '🏥', '📦'];

export default function CredentialsPage() {
  const navigate = useNavigate();
  const canCreateGroups = useAuthStore(s => s.canMaintain());
  const [searchParams, setSearchParams] = useSearchParams();
  const { credentials, decrypted, loading, refetch, deleteCredential, bulkAssign, bulkEdit, bulkDelete, bulkShare, copyPassword, duplicateCredential } = useDecryptedCredentials();
  const { viewMode, setViewMode } = useViewMode();
  const shares = useCredentialShares(decrypted);
  const sharedNames = (id: string) => shares.activeFor(id).map(s => s.sharedWithUsername ?? s.sharedWithGroupName ?? '?');
  const shareRules = useShareRules();
  const [shareScope, setShareScope] = useState<ShareScope | null>(null);

  // URL-driven context filters (linked from Folders/Tags pages)
  const folderFilter = searchParams.get('folder');
  const tagFilter = searchParams.get('tag');

  const [groups, setGroups] = useState<CredGroup[]>([]);
  const [groupsLoading, setGroupsLoading] = useState(true);
  const [folders, setFolders] = useState<FolderInfo[]>([]);
  const [search, setSearch] = useState('');
  const [filterType, setFilterType] = useState('');
  const [noPasswordFilter, setNoPasswordFilter] = useState(false);
  const [expiredFilter, setExpiredFilter] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupIcon, setNewGroupIcon] = useState('🏦');
  const [newGroupPrivate, setNewGroupPrivate] = useState(false);

  // Context info (folder name / tag name) loaded for the header
  const [contextLabel, setContextLabel] = useState<{ icon: React.ReactNode; name: string } | null>(null);

  const fetchGroups = async () => {
    setGroupsLoading(true);
    try {
      const res = await api.get('/credential-groups');
      setGroups(res.data.data);
    } catch {
      toast.error('Failed to load credential groups.');
    } finally {
      setGroupsLoading(false);
    }
  };

  const fetchFolders = async () => {
    try {
      const res = await api.get('/folders');
      setFolders(flattenFolders(res.data.data));
    } catch { /* the bulk-edit folder picker just stays empty; not worth a toast */ }
  };

  useEffect(() => { fetchGroups(); fetchFolders(); }, []);

  useEffect(() => {
    if (!folderFilter && !tagFilter) { setContextLabel(null); return; }

    if (folderFilter) {
      api.get('/folders').then(res => {
        const flat = flattenFolders(res.data.data);
        const found = flat.find((f: FolderInfo) => f.id === folderFilter);
        if (found) setContextLabel({ icon: <FolderOpen className="w-4 h-4" />, name: found.name });
      }).catch(() => {});
    }

    if (tagFilter) {
      api.get('/tags').then(res => {
        const found = (res.data.data as TagInfo[]).find(t => t.id === tagFilter);
        if (found) setContextLabel({
          icon: <span className="w-3 h-3 rounded-full" style={{ backgroundColor: found.color }} />,
          name: found.name,
        });
      }).catch(() => {});
    }
  }, [folderFilter, tagFilter]);

  const clearContextFilter = () => setSearchParams({});
  const isFiltered = !!(folderFilter || tagFilter);
  const activeFilter = !!(search || filterType || isFiltered || noPasswordFilter || expiredFilter);

  // Search: credential fields always; in the grouped (list) view a matching credential-group or
  // folder name also pulls in every credential inside it, shown ahead of field-only matches.
  const { active: searching, tokens, scores } = useCredentialSearch(credentials, decrypted, search);
  const groupedView = viewMode !== 'grid';
  const matchedGroupIds = new Set(groupedView && searching ? groups.filter(g => nameMatches(g.name, tokens)).map(g => g.id) : []);
  const matchedFolderIds = new Set(groupedView && searching ? folders.filter(f => nameMatches(f.name, tokens)).map(f => f.id) : []);
  const containerMatch = (c: (typeof credentials)[number]) =>
    (!!c.credentialGroupId && matchedGroupIds.has(c.credentialGroupId)) || (!!c.folderId && matchedFolderIds.has(c.folderId));
  // Containers (name hits) outrank field-only hits, which rank by how many words matched.
  const rank = (c: (typeof credentials)[number]) => (containerMatch(c) ? 100000 : 0) + (scores.get(c.id) ?? 0);

  const matchesFilters = (c: (typeof credentials)[number]) => {
    if (folderFilter && c.folderId !== folderFilter) return false;
    if (tagFilter && !c.tags.some(t => t.id === tagFilter)) return false;
    if (filterType && c.type !== filterType) return false;
    if (noPasswordFilter && decrypted.get(c.id)?.hasPassword !== false) return false;
    if (expiredFilter && !isExpired(c.expiryDate)) return false;
    if (searching && !scores.has(c.id) && !containerMatch(c)) return false;
    return true;
  };

  const filtered = credentials.filter(matchesFilters);
  if (searching) filtered.sort((a, b) => rank(b) - rank(a));

  const handleExportCsv = () => {
    downloadCsv(`xcred-credentials-${new Date().toISOString().slice(0, 10)}.csv`, buildCredentialsCsv(filtered, decrypted));
    toast.success(`Exported ${filtered.length} credential${filtered.length === 1 ? '' : 's'} to CSV.`);
  };

  const byGroup = new Map<string, typeof credentials>();
  const ungrouped: typeof credentials = [];
  for (const c of filtered) {
    if (c.credentialGroupId) {
      if (!byGroup.has(c.credentialGroupId)) byGroup.set(c.credentialGroupId, []);
      byGroup.get(c.credentialGroupId)!.push(c);
    } else {
      ungrouped.push(c);
    }
  }

  const groupRank = (g: CredGroup) => (matchedGroupIds.has(g.id) ? 100000 : 0)
    + Math.max(0, ...(byGroup.get(g.id) ?? []).map(rank));
  const visibleGroups = groups
    .filter(g => !activeFilter || (byGroup.get(g.id)?.length ?? 0) > 0 || matchedGroupIds.has(g.id))
    .sort((a, b) => (searching ? groupRank(b) - groupRank(a) : 0) || a.name.localeCompare(b.name));

  const folderNameById = new Map(folders.map(f => [f.id, f.name]));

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
  const allFilteredSelected = filtered.length > 0 && filtered.every(c => selectedIds.has(c.id));
  const toggleSelectAll = () => setSelectedIds(allFilteredSelected ? new Set() : new Set(filtered.map(c => c.id)));

  const { sensors, active, handleDragStart, handleDragEnd } = useCredentialDnd(async (kind, credId, groupId) => {
    if (kind !== 'cred') return; // this page only drags credentials, never folders
    const cred = credentials.find(c => c.id === credId);
    if (cred && cred.credentialGroupId === groupId) return;
    try {
      await bulkAssign([credId], { updateCredentialGroup: true, credentialGroupId: groupId });
      toast.success(groupId ? 'Moved to credential group.' : 'Removed from credential group.');
    } catch (err) { toast.error(apiErrorMessage(err, 'Failed to move credential.')); }
  });

  const handleDelete = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm('Delete this credential? This cannot be undone.')) return;
    try {
      await deleteCredential(id);
      toast.success('Credential deleted.');
    } catch { toast.error('Failed to delete.'); }
  };

  const handleDuplicate = async (id: string) => {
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

  const createGroup = async () => {
    if (!newGroupName.trim()) return;
    try {
      await api.post('/credential-groups', { name: newGroupName.trim(), icon: newGroupIcon, isPrivate: newGroupPrivate });
      await fetchGroups();
      setNewGroupName(''); setNewGroupIcon('🏦'); setNewGroupPrivate(false); setShowCreateGroup(false);
      toast.success('Credential group created.');
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Failed to create credential group.'));
    }
  };

  const togglePrivacy = async (group: CredGroup) => {
    if (!confirmPrivacyChange('credential group', group.name, !group.isPrivate)) return;
    try {
      await api.put(`/credential-groups/${group.id}`, { name: group.name, icon: group.icon, isPrivate: !group.isPrivate });
      await Promise.all([fetchGroups(), shareRules.reload()]);
      toast.success(group.isPrivate ? 'Credential group is now public.' : 'Credential group is now private.');
    } catch (err) { toast.error(apiErrorMessage(err, 'Failed to update the credential group.')); }
  };

  const deleteGroup = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const scope = groups.find(g => g.id === id)?.isPrivate ? '' : ' for everyone';
    if (!confirm(`Delete this credential group${scope}? Its credentials will not be deleted, just unlinked. If the group is shared, that sharing ends.`)) return;
    try {
      await api.delete(`/credential-groups/${id}`);
      await Promise.all([fetchGroups(), shareRules.reload()]);
      toast.success('Credential group deleted.');
    } catch (err) { toast.error(apiErrorMessage(err, 'Failed to delete credential group.')); }
  };

  const shareGroup = (group: CredGroup) =>
    setShareScope({ kind: 'group', id: group.id, name: group.name, isPrivate: group.isPrivate });

  const totalVisible = filtered.length;
  const nothingAtAll = credentials.length === 0 && groups.length === 0;
  const anyLoading = loading || groupsLoading;

  const refreshAll = () => { refetch(); fetchGroups(); };

  return (
    <div className="p-4 sm:p-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div className="flex items-center gap-3">
          {isFiltered && (
            <button onClick={clearContextFilter}
              className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors" title="Back to all credentials">
              <ArrowLeft className="w-5 h-5" />
            </button>
          )}
          <div>
            {isFiltered && contextLabel ? (
              <>
                <div className="flex items-center gap-2 mb-0.5">
                  {contextLabel.icon}
                  <h1 className="text-2xl font-bold text-slate-900">{contextLabel.name}</h1>
                  <button onClick={clearContextFilter}
                    className="ml-1 p-0.5 text-slate-400 hover:text-slate-600 rounded" title="Clear filter">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <p className="text-slate-500 text-sm">
                  {totalVisible} credential{totalVisible !== 1 ? 's' : ''} ·{' '}
                  <button onClick={clearContextFilter} className="text-indigo-600 hover:underline">View all credentials</button>
                </p>
              </>
            ) : (
              <>
                <h1 className="text-2xl font-bold text-slate-900">Credentials</h1>
                <p className="text-slate-500 text-sm">{credentials.length} encrypted credential{credentials.length !== 1 ? 's' : ''} in {groups.length} group{groups.length !== 1 ? 's' : ''}</p>
              </>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canCreateGroups && (
            <button onClick={() => setShowCreateGroup(true)}
              className="flex items-center gap-2 border border-slate-300 text-slate-700 px-4 py-2 rounded-lg text-sm font-medium hover:bg-slate-50 transition-colors">
              <Boxes className="w-4 h-4" /> New Credential Group
            </button>
          )}
          <button onClick={() => navigate('/credentials/new')}
            className="flex items-center gap-2 bg-indigo-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-indigo-700 transition-colors">
            <Plus className="w-4 h-4" /> Add Credential
          </button>
        </div>
      </div>

      {/* New credential group inline form */}
      {showCreateGroup && (
        <div className="bg-white rounded-xl border border-indigo-200 p-4 mb-4 space-y-3">
          <h3 className="text-sm font-semibold text-slate-700">Create Credential Group</h3>
          <div className="flex gap-2 flex-wrap">
            {ICON_OPTIONS.map(icon => (
              <button key={icon} type="button" onClick={() => setNewGroupIcon(icon)}
                className={cn('text-xl w-10 h-10 rounded-lg border-2 flex items-center justify-center transition-all',
                  newGroupIcon === icon ? 'border-indigo-500 bg-indigo-50' : 'border-slate-200 hover:border-slate-300')}>
                {icon}
              </button>
            ))}
          </div>
          <input value={newGroupName} onChange={e => setNewGroupName(e.target.value)} placeholder='e.g. "HDFC Bank"' autoFocus
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
          <PrivateCheckbox checked={newGroupPrivate} onChange={setNewGroupPrivate} />
          <div className="flex gap-2">
            <button onClick={() => { setShowCreateGroup(false); setNewGroupName(''); setNewGroupPrivate(false); }}
              className="flex-1 py-2 border border-slate-200 rounded-lg text-sm text-slate-600 hover:bg-slate-50">Cancel</button>
            <button onClick={createGroup} className="flex-1 py-2 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700">Create</button>
          </div>
        </div>
      )}

      {/* Active filter badge */}
      {isFiltered && contextLabel && (
        <div className="flex items-center gap-2 mb-4">
          <span className="text-xs font-medium text-slate-500">Filtered by:</span>
          <span className="flex items-center gap-1.5 px-2.5 py-1 bg-indigo-50 border border-indigo-200 text-indigo-700 rounded-full text-xs font-medium">
            {contextLabel.icon}
            {folderFilter ? 'Folder:' : 'Tag:'} {contextLabel.name}
            <button onClick={clearContextFilter} className="ml-0.5 hover:text-indigo-900">
              <X className="w-3 h-3" />
            </button>
          </span>
        </div>
      )}

      {/* Search + type filter */}
      <div className="flex flex-wrap gap-3 mb-5">
        <SearchInput value={search} onChange={setSearch} className="flex-1 min-w-[16rem]"
          placeholder="Search name, IP, user, notes, tags… (any words, any order)" />
        <Select className="w-52" ariaLabel="Filter by type" value={filterType} onChange={setFilterType}
          options={[{ value: '', label: 'All Types' }, ...ALL_TYPES.map(t => ({ value: t, label: credentialTypeLabel(t) }))]} />
        <ViewModeToggle viewMode={viewMode} onChange={setViewMode} />
        <ToolbarIconButton icon={ShieldOff} active={noPasswordFilter} onClick={() => setNoPasswordFilter(v => !v)}
          title="Show only credentials missing a password" />
        <ToolbarIconButton icon={AlertTriangle} active={expiredFilter} onClick={() => setExpiredFilter(v => !v)}
          title="Show only expired credentials" />
        <ToolbarIconButton icon={FileSpreadsheet} onClick={handleExportCsv} disabled={filtered.length === 0}
          title="Export filtered list to CSV" />
        <SelectAllButton allSelected={allFilteredSelected} onToggle={toggleSelectAll} disabled={filtered.length === 0} />
        <button onClick={refreshAll} title="Refresh" className="p-2 border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors">
          <RefreshCw className="w-4 h-4 text-slate-500" />
        </button>
      </div>

      <BulkActionBar selectedIds={selectedIds} credentials={credentials} decrypted={decrypted}
        bulk={{ bulkEdit, bulkDelete, bulkShare }} onClear={clearSelection} onShared={shares.reload} />

      {/* Grid view: flat spreadsheet of every credential matching the current search/type filter.
          Otherwise, tree: credential groups (expandable) + ungrouped credentials. */}
      {anyLoading ? (
        <div className="flex justify-center py-16"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600" /></div>
      ) : nothingAtAll ? (
        <div className="text-center py-16 text-slate-400">
          <p className="text-4xl mb-3">🔐</p>
          <p className="font-medium">No credentials yet.</p>
          <button onClick={() => navigate('/credentials/new')} className="mt-4 text-indigo-600 text-sm hover:underline">Add your first credential →</button>
        </div>
      ) : viewMode === 'grid' ? (
        filtered.length === 0 ? (
          <div className="text-center py-16 text-slate-400">
            <p className="text-4xl mb-3">🔐</p>
            <p className="font-medium">
              {isFiltered ? `No credentials in this ${folderFilter ? 'folder' : 'tag'}.` : 'No credentials match your search.'}
            </p>
            {isFiltered && (
              <button onClick={clearContextFilter} className="mt-3 text-indigo-600 text-sm hover:underline">← View all credentials</button>
            )}
          </div>
        ) : (
          <CredentialGridView credentials={filtered} decrypted={decrypted}
            onOpen={id => navigate(`/credentials/${id}`)}
            onDelete={handleDelete}
            onTagClick={tagId => setSearchParams({ tag: tagId })}
            selectedIds={selectedIds} onToggleSelect={toggleSelect} onToggleSelectAll={toggleSelectAll}
            sharedWith={sharedNames} onShowShares={shares.open}
          />
        )
      ) : visibleGroups.length === 0 && ungrouped.length === 0 ? (
        <div className="text-center py-16 text-slate-400">
          <p className="text-4xl mb-3">🔐</p>
          <p className="font-medium">
            {isFiltered ? `No credentials in this ${folderFilter ? 'folder' : 'tag'}.` : 'No credentials match your search.'}
          </p>
          {isFiltered && (
            <button onClick={clearContextFilter} className="mt-3 text-indigo-600 text-sm hover:underline">← View all credentials</button>
          )}
        </div>
      ) : (
        /* pointerWithin, not dnd-kit's default rectIntersection — see FoldersPage's DndContext
           for why: overlap-area detection favors whichever drop zone is bigger, not whichever
           the cursor is actually over, once zones of very different sizes sit close together. */
        <DndContext sensors={sensors} collisionDetection={pointerWithin} onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
          <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100 overflow-hidden">
            {visibleGroups.map(group => {
              const members = byGroup.get(group.id) ?? [];
              const isOpen = expanded.has(group.id) || activeFilter;
              return (
                <div key={group.id}>
                  <DroppableRow id={group.id} onClick={() => toggleExpand(group.id)}
                    className="flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-1 px-3 sm:px-5 py-3.5 hover:bg-slate-50 cursor-pointer transition-colors">
                    {isOpen ? <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" /> : <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />}
                    <span className="text-2xl shrink-0">{group.icon}</span>
                    <div className="flex-1 min-w-[7rem]">
                      <p className="text-sm font-semibold text-slate-800 break-words sm:truncate">{group.name}{group.isPrivate && <> <PrivateBadge /></>}</p>
                      <p className="text-xs text-slate-400">{members.length} credential{members.length !== 1 ? 's' : ''}</p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0 w-full sm:w-auto justify-end">
                      <button onClick={e => { e.stopPropagation(); navigate(`/credentials/new?groupId=${group.id}&returnTo=${encodeURIComponent('/credentials')}`); }}
                        className="p-1.5 rounded hover:bg-indigo-50 text-slate-400 hover:text-indigo-600 transition-colors" title="Add credential to this group">
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                      <button onClick={e => { e.stopPropagation(); shareGroup(group); }} data-testid="share-group"
                        className={cn('p-1.5 rounded hover:bg-indigo-50 hover:text-indigo-600 transition-colors', shareRules.sharedWith(group.id).length > 0 ? 'text-indigo-600' : 'text-slate-400')}
                        title={shareRules.sharedWith(group.id).length > 0 ? `Group shared with ${shareRules.sharedWith(group.id).join(', ')}` : 'Share this group'}>
                        <Share2 className="w-3.5 h-3.5" />
                      </button>
                      <button onClick={e => { e.stopPropagation(); navigate(`/credential-groups/${group.id}`); }}
                        className="p-1.5 rounded hover:bg-slate-100 text-slate-400 hover:text-indigo-600 transition-colors" title="Manage group (rename, add existing credential)">
                        <Settings className="w-3.5 h-3.5" />
                      </button>
                      <PrivacyButton item={group} onToggle={() => togglePrivacy(group)} />
                      {group.canManage && (
                        <button onClick={e => deleteGroup(group.id, e)}
                          className="p-1.5 rounded hover:bg-red-50 text-slate-400 hover:text-red-500 transition-colors" title="Delete group">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </DroppableRow>

                  {isOpen && (
                    members.length === 0 ? (
                      <div className="px-5 py-4 pl-14 text-xs text-slate-400 bg-slate-50/50">
                        No credentials in this group yet. <button onClick={() => navigate(`/credential-groups/${group.id}`)} className="text-indigo-600 hover:underline">Add one</button>.
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-100">
                        {members.map(cred => (
                          <CredentialRow key={cred.id} cred={cred} decrypted={decrypted.get(cred.id)}
                            onOpen={() => navigate(`/credentials/${cred.id}`)}
                            onEdit={() => navigate(`/credentials/${cred.id}/edit`)}
                            onDuplicate={() => handleDuplicate(cred.id)}
                            onCopyPassword={() => handleCopyPassword(cred.id)}
                            onDelete={e => handleDelete(cred.id, e)}
                            onTagClick={tagId => setSearchParams({ tag: tagId })}
                            indent draggable selectable
                            selected={selectedIds.has(cred.id)} selectionActive={selectedIds.size > 0}
                            sharedWith={sharedNames(cred.id)} onShowShares={() => shares.open(cred.id)}
                            folderLabel={cred.folderId ? folderNameById.get(cred.folderId) : undefined}
                            onToggleSelect={() => toggleSelect(cred.id)}
                          />
                        ))}
                      </div>
                    )
                  )}
                </div>
              );
            })}

            {ungrouped.length > 0 && (
              <div>
                {visibleGroups.length > 0 && (
                  <DroppableRow id="unassigned" className="px-5 py-2 bg-slate-50">
                    <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Ungrouped</p>
                  </DroppableRow>
                )}
                <div className="divide-y divide-slate-100">
                  {ungrouped.map(cred => (
                    <CredentialRow key={cred.id} cred={cred} decrypted={decrypted.get(cred.id)}
                      onOpen={() => navigate(`/credentials/${cred.id}`)}
                      onEdit={() => navigate(`/credentials/${cred.id}/edit`)}
                      onDuplicate={() => handleDuplicate(cred.id)}
                      onCopyPassword={() => handleCopyPassword(cred.id)}
                      onDelete={e => handleDelete(cred.id, e)}
                      onTagClick={tagId => setSearchParams({ tag: tagId })}
                      draggable selectable
                      selected={selectedIds.has(cred.id)} selectionActive={selectedIds.size > 0}
                            sharedWith={sharedNames(cred.id)} onShowShares={() => shares.open(cred.id)}
                            folderLabel={cred.folderId ? folderNameById.get(cred.folderId) : undefined}
                      onToggleSelect={() => toggleSelect(cred.id)}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>

          <DragOverlay>
            {active && (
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

function DroppableRow({ id, onClick, className, children }: {
  id: string; onClick?: () => void; className: string; children: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `drop:${id}` });
  return (
    <div ref={setNodeRef} onClick={onClick}
      className={cn(className, isOver && 'ring-2 ring-inset ring-indigo-400 bg-indigo-50/60')}>
      {children}
    </div>
  );
}

interface FolderNode { id: string; name: string; children?: FolderNode[] }

function flattenFolders(folders: Array<{ id: string; name: string; children?: FolderNode[] }>, prefix = ''): FolderInfo[] {
  const result: FolderInfo[] = [];
  for (const f of folders) {
    result.push({ id: f.id, name: prefix + f.name });
    if (f.children?.length) result.push(...flattenFolders(f.children, prefix + f.name + ' / '));
  }
  return result;
}
