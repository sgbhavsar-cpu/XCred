/** Credential matrices: a rows x columns completeness table with credentials assigned to cells by hand.
 *  See docs/design/credential-matrix-design.md. Everything here is stored encrypted as one blob. */
import api from '@/api/client';
import {
  decrypt, decryptKeyWithPrivateKey, encrypt, encryptKeyWithPublicKey, generateCredentialKey,
} from '@/lib/crypto';
import { isExpired } from '@/lib/utils';

export interface MatrixRow { id: string; label: string; groupId?: string }
export interface MatrixRowGroup { id: string; label: string }
export interface MatrixColumnGroup { id: string; label: string }
export interface MatrixColumn { id: string; label: string; groupId?: string }
export interface MatrixCell { credentialIds?: string[]; na?: boolean }

export interface MatrixData {
  name: string;
  /** Absent in matrices saved before row groups. */
  rowGroups?: MatrixRowGroup[];
  /** Rows of one group are always next to each other. */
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
  ({ name, rowGroups: [], rows: [], columnGroups: [], columns: [], cells: {} });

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

/** Adds rows at the end, or at the end of `groupId`. Names need only be unique within a group. */
export function addRows(data: MatrixData, labels: string[], groupId?: string): MatrixData {
  const added = labels
    .filter(l => !data.rows.some(r => r.groupId === groupId && sameLabel(r.label, l)))
    .map(label => ({ id: newId(), label, ...(groupId ? { groupId } : {}) }));
  return { ...data, rows: insertInGroup(data.rows, added, groupId) };
}

function insertInGroup<T extends { groupId?: string }>(items: T[], added: T[], groupId?: string): T[] {
  const next = [...items];
  const last = groupId ? next.map(i => i.groupId).lastIndexOf(groupId) : -1;
  next.splice(last < 0 ? next.length : last + 1, 0, ...added);
  return next;
}

export function hasRowGroup(data: MatrixData, label: string, exceptId?: string): boolean {
  return (data.rowGroups ?? []).some(g => g.id !== exceptId && sameLabel(g.label, label));
}

/** Like a column group, a row group is created with its rows and removed with the last one. */
export function addRowGroup(data: MatrixData, label: string, rowLabels: string[]): MatrixData {
  const id = newId();
  return addRows({ ...data, rowGroups: [...(data.rowGroups ?? []), { id, label }] }, rowLabels, id);
}

export function duplicateRowGroup(data: MatrixData, groupId: string, label: string): MatrixData {
  return addRowGroup(data, label, data.rows.filter(r => r.groupId === groupId).map(r => r.label));
}

/** Adds columns at the end, or at the end of `groupId`. Names need only be unique within a group. */
export function addColumns(data: MatrixData, labels: string[], groupId?: string): MatrixData {
  const added = labels
    .filter(l => !data.columns.some(c => c.groupId === groupId && sameLabel(c.label, l)))
    .map(label => ({ id: newId(), label, ...(groupId ? { groupId } : {}) }));
  return { ...data, columns: insertInGroup(data.columns, added, groupId) };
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
  const rowGroups = (data.rowGroups ?? []).filter(g => data.rows.some(r => r.groupId === g.id));
  return { ...data, rowGroups, columnGroups, cells };
}

export const removeRow = (data: MatrixData, id: string) =>
  prune({ ...data, rows: data.rows.filter(r => r.id !== id) });
export const removeColumn = (data: MatrixData, id: string) =>
  prune({ ...data, columns: data.columns.filter(c => c.id !== id) });
export const removeGroup = (data: MatrixData, id: string) =>
  prune({ ...data, columns: data.columns.filter(c => c.groupId !== id) });

export const renameRow = (data: MatrixData, id: string, label: string): MatrixData =>
  ({ ...data, rows: data.rows.map(r => r.id === id ? { ...r, label } : r) });
export const removeRowGroup = (data: MatrixData, id: string) =>
  prune({ ...data, rows: data.rows.filter(r => r.groupId !== id) });
export const renameRowGroup = (data: MatrixData, id: string, label: string): MatrixData =>
  ({ ...data, rowGroups: (data.rowGroups ?? []).map(g => g.id === id ? { ...g, label } : g) });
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

interface Segment<T, G> { group?: G; items: T[] }

/** Runs of neighbouring items: one per group, and one per ungrouped item. */
function segmentsOf<T extends { groupId?: string }, G extends { id: string }>(items: T[], groups: G[]): Segment<T, G>[] {
  const segments: Segment<T, G>[] = [];
  for (const item of items) {
    const last = segments[segments.length - 1];
    if (item.groupId && last?.group?.id === item.groupId) last.items.push(item);
    else segments.push({ group: groups.find(g => g.id === item.groupId), items: [item] });
  }
  return segments;
}

/** Moves an item within its group; an ungrouped item moves past whole groups. */
function moveItem<T extends { id: string; groupId?: string }, G extends { id: string }>(
  items: T[], groups: G[], id: string, step: -1 | 1,
): T[] {
  const item = items.find(i => i.id === id);
  if (!item) return items;
  const segments = segmentsOf(items, groups);
  const s = segments.findIndex(seg => seg.items.some(i => i.id === id));
  if (!item.groupId) return swap(segments, s, s + step).flatMap(seg => seg.items);
  const i = segments[s].items.findIndex(x => x.id === id);
  segments[s] = { ...segments[s], items: swap(segments[s].items, i, i + step) };
  return segments.flatMap(seg => seg.items);
}

function moveWholeGroup<T extends { groupId?: string }, G extends { id: string }>(
  items: T[], groups: G[], id: string, step: -1 | 1,
): T[] {
  const segments = segmentsOf(items, groups);
  const s = segments.findIndex(seg => seg.group?.id === id);
  return swap(segments, s, s + step).flatMap(seg => seg.items);
}

export const rowSegments = (data: MatrixData) => segmentsOf(data.rows, data.rowGroups ?? []);
export const columnSegments = (data: MatrixData) => segmentsOf(data.columns, data.columnGroups);

export const moveRow = (data: MatrixData, id: string, step: -1 | 1): MatrixData =>
  ({ ...data, rows: moveItem(data.rows, data.rowGroups ?? [], id, step) });
export const moveRowGroup = (data: MatrixData, id: string, step: -1 | 1): MatrixData =>
  ({ ...data, rows: moveWholeGroup(data.rows, data.rowGroups ?? [], id, step) });
export const moveColumn = (data: MatrixData, id: string, step: -1 | 1): MatrixData =>
  ({ ...data, columns: moveItem(data.columns, data.columnGroups, id, step) });
export const moveGroup = (data: MatrixData, id: string, step: -1 | 1): MatrixData =>
  ({ ...data, columns: moveWholeGroup(data.columns, data.columnGroups, id, step) });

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
export function progress(
  data: MatrixData,
  facts: (id: string) => CredentialFacts | undefined,
  // Narrow to part of the matrix, for a row group's per-column summary.
  rows: MatrixRow[] = data.rows,
  columns: MatrixColumn[] = data.columns,
) {
  let filled = 0, total = 0;
  for (const row of rows) {
    for (const column of columns) {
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
