/** Credential matrices: a rows x columns completeness table with credentials assigned to cells by hand.
 *  See docs/design/credential-matrix-design.md. Everything here is stored encrypted as one blob. */
import api from '@/api/client';
import {
  decrypt, decryptKeyWithPrivateKey, encrypt, encryptKeyWithPublicKey, generateCredentialKey,
} from '@/lib/crypto';
import { isExpired } from '@/lib/utils';

export interface MatrixRow { id: string; label: string }
export interface MatrixColumnGroup { id: string; label: string }
export interface MatrixColumn { id: string; label: string; groupId?: string }
export interface MatrixCell { credentialIds?: string[]; na?: boolean }

export interface MatrixData {
  name: string;
  rows: MatrixRow[];
  columnGroups: MatrixColumnGroup[];
  /** Columns of one group are always next to each other. */
  columns: MatrixColumn[];
  cells: Record<string, MatrixCell>;
}

export interface Matrix {
  id: string;
  data: MatrixData;
  dataIv: string;
  key: CryptoKey;
}

const newId = () => crypto.randomUUID();
export const cellKey = (rowId: string, columnId: string) => `${rowId}:${columnId}`;

export const emptyMatrix = (name: string): MatrixData =>
  ({ name, rows: [], columnGroups: [], columns: [], cells: {} });

/** Same rows and columns under a new name, with nothing assigned. */
export const copyLayout = (data: MatrixData, name: string): MatrixData =>
  ({ ...data, name, cells: {} });

/** One label per line or comma, blanks and repeats dropped. */
export function parseLabels(text: string): string[] {
  const seen = new Set<string>();
  return text.split(/[\n,]/).map(s => s.trim()).filter(s => {
    if (!s || seen.has(s.toLowerCase())) return false;
    seen.add(s.toLowerCase());
    return true;
  });
}

const sameLabel = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function addRows(data: MatrixData, labels: string[]): MatrixData {
  const added = labels.filter(l => !data.rows.some(r => sameLabel(r.label, l)));
  return { ...data, rows: [...data.rows, ...added.map(label => ({ id: newId(), label }))] };
}

/** Adds columns at the end, or at the end of `groupId`. Names need only be unique within a group. */
export function addColumns(data: MatrixData, labels: string[], groupId?: string): MatrixData {
  const added = labels
    .filter(l => !data.columns.some(c => c.groupId === groupId && sameLabel(c.label, l)))
    .map(label => ({ id: newId(), label, ...(groupId ? { groupId } : {}) }));
  const columns = [...data.columns];
  const last = groupId ? columns.map(c => c.groupId).lastIndexOf(groupId) : -1;
  columns.splice(last < 0 ? columns.length : last + 1, 0, ...added);
  return { ...data, columns };
}

export function hasGroup(data: MatrixData, label: string, exceptId?: string): boolean {
  return data.columnGroups.some(g => g.id !== exceptId && sameLabel(g.label, label));
}

/** A group always has at least one column: it is created with them and removed with the last one. */
export function addGroup(data: MatrixData, label: string, columnLabels: string[]): MatrixData {
  const id = newId();
  return addColumns({ ...data, columnGroups: [...data.columnGroups, { id, label }] }, columnLabels, id);
}

export function duplicateGroup(data: MatrixData, groupId: string, label: string): MatrixData {
  return addGroup(data, label, data.columns.filter(c => c.groupId === groupId).map(c => c.label));
}

function prune(data: MatrixData): MatrixData {
  const rows = new Set(data.rows.map(r => r.id));
  const columns = new Set(data.columns.map(c => c.id));
  const cells = Object.fromEntries(Object.entries(data.cells).filter(([key]) => {
    const [rowId, columnId] = key.split(':');
    return rows.has(rowId) && columns.has(columnId);
  }));
  const columnGroups = data.columnGroups.filter(g => data.columns.some(c => c.groupId === g.id));
  return { ...data, columnGroups, cells };
}

export const removeRow = (data: MatrixData, id: string) =>
  prune({ ...data, rows: data.rows.filter(r => r.id !== id) });
export const removeColumn = (data: MatrixData, id: string) =>
  prune({ ...data, columns: data.columns.filter(c => c.id !== id) });
export const removeGroup = (data: MatrixData, id: string) =>
  prune({ ...data, columns: data.columns.filter(c => c.groupId !== id) });

export const renameRow = (data: MatrixData, id: string, label: string): MatrixData =>
  ({ ...data, rows: data.rows.map(r => r.id === id ? { ...r, label } : r) });
export const renameColumn = (data: MatrixData, id: string, label: string): MatrixData =>
  ({ ...data, columns: data.columns.map(c => c.id === id ? { ...c, label } : c) });
export const renameGroup = (data: MatrixData, id: string, label: string): MatrixData =>
  ({ ...data, columnGroups: data.columnGroups.map(g => g.id === id ? { ...g, label } : g) });

function swap<T>(list: T[], i: number, j: number): T[] {
  if (i < 0 || j < 0 || i >= list.length || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

export function moveRow(data: MatrixData, id: string, step: -1 | 1): MatrixData {
  const i = data.rows.findIndex(r => r.id === id);
  return { ...data, rows: swap(data.rows, i, i + step) };
}

/** Runs of neighbouring columns: one per group, and one per ungrouped column. */
export function columnSegments(data: MatrixData): Array<{ group?: MatrixColumnGroup; columns: MatrixColumn[] }> {
  const segments: Array<{ group?: MatrixColumnGroup; columns: MatrixColumn[] }> = [];
  for (const column of data.columns) {
    const last = segments[segments.length - 1];
    if (column.groupId && last?.group?.id === column.groupId) last.columns.push(column);
    else segments.push({ group: data.columnGroups.find(g => g.id === column.groupId), columns: [column] });
  }
  return segments;
}

/** Moves a column within its group; an ungrouped column moves past whole groups. */
export function moveColumn(data: MatrixData, id: string, step: -1 | 1): MatrixData {
  const column = data.columns.find(c => c.id === id);
  if (!column) return data;
  const segments = columnSegments(data);
  const s = segments.findIndex(seg => seg.columns.some(c => c.id === id));
  if (column.groupId) {
    const i = segments[s].columns.findIndex(c => c.id === id);
    segments[s] = { ...segments[s], columns: swap(segments[s].columns, i, i + step) };
    return { ...data, columns: segments.flatMap(seg => seg.columns) };
  }
  return { ...data, columns: swap(segments, s, s + step).flatMap(seg => seg.columns) };
}

export function moveGroup(data: MatrixData, id: string, step: -1 | 1): MatrixData {
  const segments = columnSegments(data);
  const s = segments.findIndex(seg => seg.group?.id === id);
  return { ...data, columns: swap(segments, s, s + step).flatMap(seg => seg.columns) };
}

function setCell(data: MatrixData, key: string, cell: MatrixCell | null): MatrixData {
  const cells = { ...data.cells };
  if (cell) cells[key] = cell; else delete cells[key];
  return { ...data, cells };
}

export function assign(data: MatrixData, key: string, credentialId: string): MatrixData {
  const ids = data.cells[key]?.credentialIds ?? [];
  return ids.includes(credentialId) ? data : setCell(data, key, { credentialIds: [...ids, credentialId] });
}

export function unassign(data: MatrixData, key: string, credentialId: string): MatrixData {
  const ids = (data.cells[key]?.credentialIds ?? []).filter(id => id !== credentialId);
  return setCell(data, key, ids.length ? { credentialIds: ids } : null);
}

export const setNotApplicable = (data: MatrixData, key: string, na: boolean) =>
  setCell(data, key, na ? { na: true } : null);

/** Re-points cells after a restore gave credentials new ids. */
export function remapCredentialIds(data: MatrixData, map: Record<string, string>): MatrixData {
  const cells = Object.fromEntries(Object.entries(data.cells).map(([key, cell]) =>
    [key, cell.credentialIds ? { credentialIds: cell.credentialIds.map(id => map[id] ?? id) } : cell]));
  return { ...data, cells };
}

export type CellState = 'missing' | 'filled' | 'check' | 'na' | 'unavailable';

/** What the matrix needs to know about a credential the viewer can see. */
export interface CredentialFacts { hasPassword: boolean; expiryDate: string | null }

export function cellState(cell: MatrixCell | undefined, facts: (id: string) => CredentialFacts | undefined): CellState {
  if (cell?.na) return 'na';
  const ids = cell?.credentialIds ?? [];
  if (ids.length === 0) return 'missing';
  const found = ids.map(facts);
  if (found.some(f => !f)) return 'unavailable';
  return found.some(f => !f!.hasPassword || isExpired(f!.expiryDate)) ? 'check' : 'filled';
}

/** Filled counts every assigned cell the viewer can actually see; N/A cells are not expected. */
export function progress(data: MatrixData, facts: (id: string) => CredentialFacts | undefined) {
  let filled = 0, total = 0;
  for (const row of data.rows) {
    for (const column of data.columns) {
      const state = cellState(data.cells[cellKey(row.id, column.id)], facts);
      if (state === 'na') continue;
      total++;
      if (state === 'filled' || state === 'check') filled++;
    }
  }
  return { filled, total };
}

/* ─── Storage ─────────────────────────────────────────────────────────── */

export interface EncryptedMatrix { encryptedData: string; dataIv: string; encryptedKey: string }
type StoredMatrix = EncryptedMatrix & { id: string };

export async function openMatrix(stored: StoredMatrix, privateKey: CryptoKey): Promise<Matrix> {
  const key = await decryptKeyWithPrivateKey(privateKey, stored.encryptedKey);
  const data = JSON.parse(await decrypt(key, stored.encryptedData, stored.dataIv)) as MatrixData;
  return { id: stored.id, data, dataIv: stored.dataIv, key };
}

export async function createMatrix(data: MatrixData, publicKey: string): Promise<string> {
  const key = await generateCredentialKey();
  const { ciphertext, iv } = await encrypt(key, JSON.stringify(data));
  const res = await api.post('/matrices', {
    encryptedData: ciphertext, dataIv: iv, encryptedKey: await encryptKeyWithPublicKey(publicKey, key),
  });
  return res.data.data.id as string;
}

/** Saves over the version identified by `expectedDataIv`; returns the new one. Fails with 409 if stale. */
export async function saveMatrix(id: string, data: MatrixData, key: CryptoKey, expectedDataIv: string): Promise<string> {
  const { ciphertext, iv } = await encrypt(key, JSON.stringify(data));
  await api.put(`/matrices/${id}`, { encryptedData: ciphertext, dataIv: iv, expectedDataIv });
  return iv;
}

/** Every matrix key re-wrapped for a new key pair, for /auth/change-master-key. */
export async function rewrapMatrixKeys(privateKey: CryptoKey, newPublicKey: string) {
  const res = await api.get('/matrices');
  return Promise.all((res.data.data as StoredMatrix[]).map(async m => {
    try {
      const key = await decryptKeyWithPrivateKey(privateKey, m.encryptedKey);
      return { matrixId: m.id, encryptedKey: await encryptKeyWithPublicKey(newPublicKey, key) };
    } catch {
      // Already unreadable; send it unchanged rather than blocking the whole key change.
      return { matrixId: m.id, encryptedKey: m.encryptedKey };
    }
  }));
}

/** Recreates a backup's matrices, skipping names that already exist. Returns how many were added. */
export async function restoreMatrices(
  backup: EncryptedMatrix[], idMap: Record<string, string>, privateKey: CryptoKey, publicKey: string,
): Promise<number> {
  const res = await api.get('/matrices');
  const existing = new Set<string>();
  for (const stored of res.data.data as StoredMatrix[]) {
    try { existing.add((await openMatrix(stored, privateKey)).data.name); } catch { /* unreadable */ }
  }
  let restored = 0;
  for (const item of backup) {
    const { data } = await openMatrix({ ...item, id: '' }, privateKey);
    if (existing.has(data.name)) continue;
    await createMatrix(remapCredentialIds(data, idMap), publicKey);
    restored++;
  }
  return restored;
}
