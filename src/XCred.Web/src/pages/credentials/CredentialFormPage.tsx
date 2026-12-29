import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Save, X, Plus, Trash2, Eye, EyeOff, Wand2, ExternalLink, Mail, Phone, Terminal } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '@/api/client';
import { useAuthStore } from '@/store/authStore';
import { encryptCredentialData, reencryptCredentialData, decryptCredentialData, CREDENTIAL_FIELDS, CREDENTIAL_TYPES } from '@/lib/vault';
import type { FieldDef } from '@/lib/vault';
import { credentialTypeLabel, credentialTypeIcon, isValidUrl } from '@/lib/utils';
import { passwordStrength } from '@/lib/crypto';
import { computeFieldLink, openSmartLink, linkTooltip, listItemLinkResolver } from '@/lib/links';
import { ACCOUNTS_KEY, defaultAccounts, isValidIPv4, parseAccounts, readAccounts } from '@/lib/accounts';
import type { Account } from '@/lib/accounts';
import PasswordGeneratorModal from './components/PasswordGeneratorModal';
import Select from '@/components/Select';
import { QuickCreateFolderModal, QuickCreateGroupModal } from '@/components/QuickCreateModals';
import { cn } from '@/lib/utils';
import { apiErrorMessage } from '@/lib/apiError';

interface Tag { id: string; name: string; color: string }
interface Folder { id: string; name: string; parentFolderId: string | null }
interface CredentialGroup { id: string; name: string; icon: string }
interface CustomField { label: string; value: string; fieldType: 'text' | 'password' | 'url' }

export default function CredentialFormPage() {
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const isEdit = Boolean(id);

  const { publicKey, privateKey, user, canMaintain } = useAuthStore();
  const canCreateContainers = canMaintain();
  // The version being edited: its key is reused, and its IV detects someone else's concurrent edit.
  const [original, setOriginal] = useState<{ encryptedCredentialKey: string; dataIv: string; isOwner: boolean } | null>(null);

  const [type, setType] = useState('WebsiteLogin');
  const [name, setName] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [folderId, setFolderId] = useState('');
  const [credentialGroupId, setCredentialGroupId] = useState('');
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [customFields, setCustomFields] = useState<CustomField[]>([]);
  const [showGenerator, setShowGenerator] = useState(false);
  const [generatorTarget, setGeneratorTarget] = useState<string | null>(null);
  const [hidden, setHidden] = useState<Record<string, boolean>>({});
  const [allTags, setAllTags] = useState<Tag[]>([]);
  const [allFolders, setAllFolders] = useState<Folder[]>([]);
  const [allCredentialGroups, setAllCredentialGroups] = useState<CredentialGroup[]>([]);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(isEdit);
  const [creating, setCreating] = useState<null | 'folder' | 'group'>(null);

  const loadMeta = async () => {
    const [tagsRes, foldersRes, groupsRes] = await Promise.all([
      api.get('/tags').catch(() => ({ data: { data: [] } })),
      api.get('/folders').catch(() => ({ data: { data: [] } })),
      api.get('/credential-groups').catch(() => ({ data: { data: [] } })),
    ]);
    setAllTags(tagsRes.data.data);
    setAllFolders(flattenFolders(foldersRes.data.data));
    setAllCredentialGroups(groupsRes.data.data);
  };

  useEffect(() => { loadMeta(); }, []);

  useEffect(() => {
    if (!isEdit || !privateKey) return;
    const load = async () => {
      try {
        const res = await api.get(`/credentials/${id}`);
        const cred = res.data.data;
        if (!cred.canEdit) {
          toast.error('You can only view this credential.');
          navigate(`/credentials/${id}`, { replace: true });
          return;
        }
        setOriginal({ encryptedCredentialKey: cred.encryptedCredentialKey, dataIv: cred.dataIv, isOwner: cred.ownerId === user?.id });
        setType(cred.type);
        setExpiryDate(cred.expiryDate ? cred.expiryDate.split('T')[0] : '');
        setFolderId(cred.folderId ?? '');
        setCredentialGroupId(cred.credentialGroupId ?? '');
        setSelectedTagIds(cred.tags.map((t: Tag) => t.id));

        const decrypted = await decryptCredentialData(cred.encryptedData, cred.dataIv, cred.encryptedCredentialKey, privateKey);
        setName(decrypted.name ?? '');
        setNotes(decrypted.notes ?? '');
        setCustomFields(decrypted.customFields ? JSON.parse(decrypted.customFields as string) : []);
        const typeFields = CREDENTIAL_FIELDS[cred.type] ?? [];
        const fieldData: Record<string, string> = {};
        typeFields.forEach(f => {
          fieldData[f.key] = f.type === 'accounts'
            ? JSON.stringify(readAccounts(decrypted))
            : (decrypted[f.key] as string) ?? (f.type === 'list' ? '[]' : '');
        });
        setFields(fieldData);
      } catch {
        toast.error('Failed to load credential for editing.');
        navigate('/credentials');
      } finally {
        setLoading(false);
      }
    };
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, isEdit, privateKey]);

  // Reset fields when type changes (only on create)
  useEffect(() => {
    if (isEdit) return;
    const defaults: Record<string, string> = {};
    (CREDENTIAL_FIELDS[type] ?? []).forEach(f => {
      if (f.type === 'list') defaults[f.key] = '[]';
      if (f.type === 'accounts') defaults[f.key] = JSON.stringify(defaultAccounts(type));
    });
    setFields(defaults);
  }, [type, isEdit]);

  // Pre-select folder/credential-group/tag when arriving via "Add Credential" from that
  // folder/group/tag's own page (e.g. /credentials/new?groupId=...)
  useEffect(() => {
    if (isEdit) return;
    const groupId = searchParams.get('groupId');
    const folderIdParam = searchParams.get('folderId');
    const tagId = searchParams.get('tagId');
    const presetName = searchParams.get('name');
    if (presetName) setName(presetName);
    if (groupId) setCredentialGroupId(groupId);
    if (folderIdParam) setFolderId(folderIdParam);
    if (tagId) setSelectedTagIds(prev => prev.includes(tagId) ? prev : [...prev, tagId]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEdit]);

  const setField = (key: string, value: string) => setFields(prev => ({ ...prev, [key]: value }));

  const toggleHidden = (key: string) => setHidden(prev => ({ ...prev, [key]: !prev[key] }));

  const openGenerator = (key: string) => { setGeneratorTarget(key); setShowGenerator(true); };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) { toast.error('Name is required.'); return; }
    if (!publicKey) { toast.error('Public key not found. Please log out and log back in.'); return; }

    const invalidUrlField = typeFields.find(f => f.type === 'url' && fields[f.key]?.trim() && !isValidUrl(fields[f.key]));
    if (invalidUrlField) { toast.error(`"${invalidUrlField.label}" is not a valid URL.`); return; }

    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        notes,
        customFields: JSON.stringify(customFields),
        ...fields,
      };

      if (isEdit && (!original || !privateKey)) throw new Error('Credential is not loaded.');
      const { encryptedData, dataIv, encryptedCredentialKey } = isEdit
        ? await reencryptCredentialData(payload, original!.encryptedCredentialKey, privateKey!)
        : await encryptCredentialData(payload, publicKey);

      const body = {
        type,
        encryptedData,
        dataIv,
        encryptedCredentialKey,
        expiryDate: expiryDate || null,
        folderId: folderId || null,
        credentialGroupId: credentialGroupId || null,
        tagIds: selectedTagIds,
      };

      if (isEdit) {
        await api.put(`/credentials/${id}`, { ...body, expectedDataIv: original!.dataIv });
        toast.success('Credential updated.');
      } else {
        const created = await api.post('/credentials', body);
        toast.success('Credential saved securely.');
        // Created from a matrix cell: go back and tell it what to put there.
        const assign = searchParams.get('assign');
        if (assign) {
          const query = new URLSearchParams({ assign, credential: created.data.data.id });
          navigate(`${searchParams.get('returnTo')}?${query}`, { replace: true });
          return;
        }
      }
      // Return to wherever the user came from (e.g. the folder/tag/group they clicked
      // "Add Credential" from) rather than always dropping them on the main Credentials list.
      navigate(searchParams.get('returnTo') || '/credentials');
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Failed to save credential.'));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <div className="flex justify-center items-center h-full"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600" /></div>;
  }

  const typeFields = CREDENTIAL_FIELDS[type] ?? [];

  return (
    <div className="p-4 sm:p-6 max-w-2xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold text-slate-900">{isEdit ? 'Edit Credential' : 'Add Credential'}</h1>
        <button onClick={() => navigate(-1)} className="text-slate-400 hover:text-slate-600">
          <X className="w-5 h-5" />
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Type selector */}
        {!isEdit && (
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-2">Credential Type</label>
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
              {CREDENTIAL_TYPES.map(t => (
                <button key={t} type="button" onClick={() => setType(t)} data-type={t}
                  className={cn(
                    'flex flex-col items-center gap-1 p-2.5 rounded-xl border text-xs font-medium transition-all',
                    type === t
                      ? 'border-indigo-500 bg-indigo-50 text-indigo-700 ring-2 ring-indigo-200'
                      : 'border-slate-200 text-slate-600 hover:border-slate-300 hover:bg-slate-50'
                  )}>
                  <span className="text-xl">{credentialTypeIcon(t)}</span>
                  <span className="text-center leading-tight">{credentialTypeLabel(t)}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
          {/* Name */}
          <div data-field="name">
            <label className="block text-sm font-medium text-slate-700 mb-1">Name <span className="text-red-500">*</span></label>
            <input name="name" value={name} onChange={e => setName(e.target.value)} placeholder={`e.g. Company ${credentialTypeLabel(type)}`}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
          </div>

          {/* Type-specific fields */}
          {typeFields.map(field => (
            <FormField key={field.key} field={field} value={fields[field.key] ?? ''} allValues={fields}
              onChange={v => setField(field.key, v)}
              hidden={field.type === 'password' ? (hidden[field.key] ?? true) : false}
              onToggleHidden={() => toggleHidden(field.key)}
              onGeneratePassword={() => openGenerator(field.key)}
            />
          ))}

          {/* Notes */}
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Notes <span className="text-slate-400 font-normal text-xs">(optional)</span></label>
            <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={3} placeholder="Additional notes…"
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-none" />
          </div>
        </div>

        {/* Custom fields */}
        <div className="bg-white rounded-xl border border-slate-200 p-5">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-medium text-slate-800 text-sm">Custom Fields</h3>
            <button type="button" onClick={() => setCustomFields(prev => [...prev, { label: '', value: '', fieldType: 'text' }])}
              className="flex items-center gap-1 text-xs text-indigo-600 hover:text-indigo-700 font-medium">
              <Plus className="w-3.5 h-3.5" /> Add Field
            </button>
          </div>
          {customFields.length === 0 && <p className="text-xs text-slate-400">No custom fields. Click "Add Field" to add one.</p>}
          <div className="space-y-2">
            {customFields.map((cf, i) => (
              <div key={i} className="flex gap-2 items-start">
                <input value={cf.label} onChange={e => setCustomFields(prev => prev.map((f, j) => j === i ? { ...f, label: e.target.value } : f))}
                  placeholder="Label" className="w-1/3 px-2.5 py-1.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                <div className="flex-1 relative">
                  <input value={cf.value} type={cf.fieldType === 'password' && hidden[`custom_${i}`] !== false ? 'password' : 'text'}
                    onChange={e => setCustomFields(prev => prev.map((f, j) => j === i ? { ...f, value: e.target.value } : f))}
                    placeholder="Value"
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 pr-8" />
                  {cf.fieldType === 'password' && (
                    <button type="button" onClick={() => toggleHidden(`custom_${i}`)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400">
                      {hidden[`custom_${i}`] !== false ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                    </button>
                  )}
                </div>
                <Select size="sm" className="w-24 shrink-0" ariaLabel="Custom field type" value={cf.fieldType}
                  onChange={v => setCustomFields(prev => prev.map((f, j) => j === i ? { ...f, fieldType: v as 'text' | 'password' | 'url' } : f))}
                  options={[{ value: 'text', label: 'Text' }, { value: 'password', label: 'Hidden' }, { value: 'url', label: 'URL' }]} />
                <button type="button" onClick={() => setCustomFields(prev => prev.filter((_, j) => j !== i))}
                  className="p-1.5 text-slate-400 hover:text-red-500 transition-colors">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Metadata */}
        <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
          <h3 className="font-medium text-slate-800 text-sm">Organisation</h3>

          {/* Tags are personal to the owner */}
          {(!isEdit || original?.isOwner) && <div>
            <label className="block text-sm font-medium text-slate-700 mb-2">Tags</label>
            {allTags.length === 0
              ? <p className="text-xs text-slate-400">No tags yet. <Link to="/tags" className="text-indigo-600 hover:underline">Create tags</Link> first.</p>
              : (
                <div className="flex flex-wrap gap-2">
                  {allTags.map(tag => (
                    <button key={tag.id} type="button"
                      onClick={() => setSelectedTagIds(prev => prev.includes(tag.id) ? prev.filter(id => id !== tag.id) : [...prev, tag.id])}
                      className={cn('px-3 py-1 rounded-full text-xs font-medium border-2 transition-all',
                        selectedTagIds.includes(tag.id) ? 'border-transparent text-white' : 'bg-transparent border-slate-200 text-slate-600')}
                      style={selectedTagIds.includes(tag.id) ? { backgroundColor: tag.color, borderColor: tag.color } : {}}>
                      {tag.name}
                    </button>
                  ))}
                </div>
              )}
          </div>}

          {/* Folder */}
          <div data-field="folderId">
            <label className="block text-sm font-medium text-slate-700 mb-1">Folder</label>
            <Select name="folderId" ariaLabel="Folder" value={folderId} onChange={setFolderId}
              options={[{ value: '', label: 'No Folder' }, ...allFolders.map(f => ({ value: f.id, label: f.name }))]}
              onCreate={canCreateContainers ? () => setCreating('folder') : undefined} createTitle="Create a new folder" />
          </div>

          {/* Credential Group */}
          <div data-field="credentialGroupId">
            <label className="block text-sm font-medium text-slate-700 mb-1">
              Credential Group <span className="text-slate-400 font-normal text-xs">(optional — e.g. group by bank, service)</span>
            </label>
            <Select name="credentialGroupId" ariaLabel="Credential Group" value={credentialGroupId} onChange={setCredentialGroupId}
              options={[{ value: '', label: 'No Credential Group' }, ...allCredentialGroups.map(g => ({ value: g.id, label: g.name, icon: g.icon }))]}
              onCreate={canCreateContainers ? () => setCreating('group') : undefined} createTitle="Create a new credential group" />
            {allCredentialGroups.length === 0 && canCreateContainers && (
              <p className="text-xs text-slate-400 mt-1">No credential groups yet. Use the <strong>+</strong> button to create one and bundle related credentials (e.g. a bank's cards and logins).</p>
            )}
          </div>

          {/* Expiry */}
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">{type === 'LegalCertificate' ? 'Certification Expiry Date' : 'Expiry Date'} <span className="text-slate-400 font-normal text-xs">(optional)</span></label>
            <input type="date" value={expiryDate} onChange={e => setExpiryDate(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
          </div>
        </div>

        {/* Actions */}
        <div className="flex gap-3">
          <button type="button" onClick={() => navigate(-1)}
            className="flex-1 py-2.5 border border-slate-300 rounded-lg text-sm font-medium text-slate-600 hover:bg-slate-50 transition-colors">
            Cancel
          </button>
          <button type="submit" disabled={saving}
            className="flex-1 flex items-center justify-center gap-2 bg-indigo-600 text-white py-2.5 rounded-lg text-sm font-medium hover:bg-indigo-700 disabled:opacity-60 transition-colors">
            <Save className="w-4 h-4" />
            {saving ? 'Encrypting & Saving…' : isEdit ? 'Update Credential' : 'Save Credential'}
          </button>
        </div>
      </form>

      {creating === 'folder' && (
        <QuickCreateFolderModal parentOptions={allFolders.map(f => ({ value: f.id, label: f.name }))}
          onClose={() => setCreating(null)}
          onCreated={async f => { await loadMeta(); setFolderId(f.id); setCreating(null); }} />
      )}
      {creating === 'group' && (
        <QuickCreateGroupModal onClose={() => setCreating(null)}
          onCreated={async g => { await loadMeta(); setCredentialGroupId(g.id); setCreating(null); }} />
      )}

      {showGenerator && (
        <PasswordGeneratorModal
          onSelect={pw => { if (generatorTarget) setField(generatorTarget, pw); }}
          onClose={() => { setShowGenerator(false); setGeneratorTarget(null); }}
        />
      )}
    </div>
  );
}

function LinkIcon({ field }: { field: FieldDef }) {
  if (field.type === 'url') return <ExternalLink className="w-4 h-4" />;
  switch (field.linkType) {
    case 'email': return <Mail className="w-4 h-4" />;
    case 'tel': return <Phone className="w-4 h-4" />;
    case 'ssh': return <Terminal className="w-4 h-4" />;
    default: return <ExternalLink className="w-4 h-4" />;
  }
}

function FormField({ field, value, allValues, onChange, hidden, onToggleHidden, onGeneratePassword }: {
  field: FieldDef; value: string; allValues: Record<string, string>; onChange: (v: string) => void;
  hidden: boolean; onToggleHidden: () => void; onGeneratePassword: () => void;
}) {
  const strength = field.type === 'password' && value ? passwordStrength(value) : null;
  const linkHref = computeFieldLink(field, value, allValues);
  const hasLinkableType = field.type === 'url' || !!field.linkType;

  return (
    <div data-field={field.key}>
      <label className="block text-sm font-medium text-slate-700 mb-1">
        {field.label}
        {field.optional && <span className="text-slate-400 font-normal text-xs ml-1">(optional)</span>}
      </label>

      {field.type === 'select' ? (
        <Select name={field.key} ariaLabel={field.label} value={value} onChange={onChange}
          options={[{ value: '', label: 'Select…' }, ...(field.options ?? []).map(o => ({ value: o, label: o }))]} />
      ) : field.type === 'textarea' ? (
        <textarea name={field.key} value={value} onChange={e => onChange(e.target.value)} rows={field.rows ?? 4}
          placeholder={field.placeholder}
          className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-none font-mono" />
      ) : field.type === 'list' ? (
        <ListField value={value} onChange={onChange} placeholder={field.placeholder}
          linkResolver={listItemLinkResolver(field, allValues)}
          validate={field.validate}
        />
      ) : field.type === 'accounts' ? (
        <AccountsField value={value} onChange={onChange} />
      ) : (
        <div className="relative">
          <input name={field.key} value={value} onChange={e => onChange(e.target.value)}
            type={field.type === 'password' ? (hidden ? 'password' : 'text') : field.type === 'url' ? 'text' : field.type}
            placeholder={field.placeholder}
            className={cn('w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500',
              field.type === 'password' ? 'pr-20 font-mono' : hasLinkableType ? 'pr-9' : '')} />
          {field.type === 'password' && (
            <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
              <button type="button" onClick={onToggleHidden} className="p-1 text-slate-400 hover:text-slate-600">
                {hidden ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
              </button>
              <button type="button" onClick={onGeneratePassword} className="p-1 text-slate-400 hover:text-indigo-600" title="Generate password">
                <Wand2 className="w-4 h-4" />
              </button>
            </div>
          )}
          {hasLinkableType && value.trim() && (
            <button type="button"
              onClick={() => { if (linkHref) openSmartLink(linkHref); }}
              disabled={!linkHref}
              title={linkHref ? linkTooltip(field) : field.type === 'url' ? 'Enter a valid http(s) URL' : 'Enter a value first'}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-indigo-600 disabled:opacity-30 disabled:hover:text-slate-400">
              <LinkIcon field={field} />
            </button>
          )}
        </div>
      )}
      {field.type === 'url' && value.trim() && !isValidUrl(value) && (
        <p className="text-xs text-red-500 mt-1">Enter a valid URL starting with http:// or https://</p>
      )}

      {strength && (
        <div className="mt-1.5 flex items-center gap-2">
          <div className="flex-1 h-1 bg-slate-200 rounded-full overflow-hidden">
            <div className={cn('h-full rounded-full transition-all', strength.color)} style={{ width: `${(strength.score + 1) * 20}%` }} />
          </div>
          <span className="text-xs text-slate-500">{strength.label}</span>
        </div>
      )}
    </div>
  );
}

function ListField({ value, onChange, placeholder, linkResolver, validate }: {
  value: string; onChange: (v: string) => void; placeholder?: string;
  linkResolver?: (item: string) => string | null;
  validate?: 'ipv4';
}) {
  let items: string[] = [];
  try { items = JSON.parse(value || '[]'); } catch { items = []; }

  const update = (next: string[]) => onChange(JSON.stringify(next));

  return (
    <div className="space-y-2">
      {items.map((item, i) => {
        const href = linkResolver?.(item);
        const trimmed = item.trim();
        const warning = validate === 'ipv4' && trimmed
          ? (!isValidIPv4(trimmed) ? 'Not a valid IPv4 address (e.g. 192.168.1.10) — you can still save.'
            : items.findIndex(v => v.trim() === trimmed) !== i ? 'Duplicate address.' : null)
          : null;
        return (
          <div key={i}>
          <div className="flex gap-2">
            <div className="relative flex-1">
              <input value={item} placeholder={placeholder}
                onChange={e => update(items.map((v, j) => j === i ? e.target.value : v))}
                className={cn('w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500',
                  linkResolver && item.trim() ? 'pr-9' : '')} />
              {linkResolver && item.trim() && (
                <button type="button" onClick={() => { if (href) openSmartLink(href); }}
                  disabled={!href}
                  title={href ? 'Open — Telnet/SSH need a registered handler app to work' : 'Select a protocol first'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-indigo-600 disabled:opacity-30">
                  <ExternalLink className="w-4 h-4" />
                </button>
              )}
            </div>
            <button type="button" onClick={() => update(items.filter((_, j) => j !== i))}
              className="p-2 text-slate-400 hover:text-red-500 transition-colors">
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
          {warning && <p className="text-xs text-amber-600 mt-1">{warning}</p>}
          </div>
        );
      })}
      <button type="button" onClick={() => update([...items, ''])}
        className="flex items-center gap-1 text-xs text-indigo-600 hover:text-indigo-700 font-medium">
        <Plus className="w-3.5 h-3.5" /> Add {items.length > 0 ? 'another' : 'value'}
      </button>
    </div>
  );
}

/** Repeating Label / Username / Password rows for server credentials (Windows Server, Linux Server). */
function AccountsField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const accounts = parseAccounts(value);
  const [shown, setShown] = useState<Record<number, boolean>>({});
  const [generatorFor, setGeneratorFor] = useState<number | null>(null);
  const update = (next: Account[]) => onChange(JSON.stringify(next));
  const patch = (i: number, p: Partial<Account>) => update(accounts.map((a, j) => j === i ? { ...a, ...p } : a));
  const input = 'w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500';

  return (
    <div className="space-y-2" data-field={ACCOUNTS_KEY}>
      {accounts.map((a, i) => (
        <div key={i} className="flex gap-2 items-start" data-account-row>
          <input value={a.label} onChange={e => patch(i, { label: e.target.value })} placeholder="Label (RDP, Root, SSH…)"
            className={cn(input, 'w-1/4')} aria-label="Account label" />
          <input value={a.username} onChange={e => patch(i, { username: e.target.value })} placeholder="Username"
            className={cn(input, 'w-1/3')} aria-label="Account username" />
          <div className="flex-1 relative">
            <input value={a.password} type={shown[i] ? 'text' : 'password'} onChange={e => patch(i, { password: e.target.value })}
              placeholder="Password" className={cn(input, 'pr-16 font-mono')} aria-label="Account password" />
            <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center">
              <button type="button" onClick={() => setShown(prev => ({ ...prev, [i]: !prev[i] }))} className="p-1 text-slate-400 hover:text-slate-600">
                {shown[i] ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
              <button type="button" onClick={() => setGeneratorFor(i)} className="p-1 text-slate-400 hover:text-indigo-600" title="Generate password">
                <Wand2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          <button type="button" onClick={() => update(accounts.filter((_, j) => j !== i))}
            className="p-1.5 text-slate-400 hover:text-red-500 transition-colors" title="Remove account">
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      ))}
      <button type="button" onClick={() => update([...accounts, { label: '', username: '', password: '' }])}
        className="flex items-center gap-1 text-xs text-indigo-600 hover:text-indigo-700 font-medium">
        <Plus className="w-3.5 h-3.5" /> Add {accounts.length > 0 ? 'another user' : 'user'}
      </button>
      {generatorFor !== null && (
        <PasswordGeneratorModal onSelect={pw => patch(generatorFor, { password: pw })} onClose={() => setGeneratorFor(null)} />
      )}
    </div>
  );
}

function flattenFolders(folders: Array<Folder & { children?: Folder[] }>, prefix = ''): Folder[] {
  const result: Folder[] = [];
  for (const f of folders) {
    result.push({ ...f, name: prefix + f.name });
    if (f.children?.length) result.push(...flattenFolders(f.children, prefix + f.name + ' / '));
  }
  return result;
}
