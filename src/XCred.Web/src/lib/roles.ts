/** Organisation-wide roles; mirrors XCred.Core/Constants/Roles.cs. The server enforces these —
 *  the UI only uses them to avoid offering actions that would be refused. */
export type Role = 'Admin' | 'Maintainer' | 'ReadOnly';

export const ROLES: Array<{ value: Role; label: string; description: string; onShared: string }> = [
  { value: 'Admin', label: 'Admin', description: 'Can do everything', onShared: 'can edit, share and delete' },
  { value: 'Maintainer', label: 'Maintainer', description: 'Creates folders and groups, edits credentials shared with them', onShared: 'can edit' },
  { value: 'ReadOnly', label: 'Read-only', description: 'Only views credentials shared with them', onShared: 'can view' },
];

const find = (role?: string | null) => ROLES.find(r => r.value === role) ?? ROLES[2];

export const roleLabel = (role?: string | null) => find(role).label;

/** What someone with this role can do with a credential shared with them. */
export const roleOnShared = (role?: string | null) => find(role).onShared;

/** Admins and maintainers may create the organisation's common folders and credential groups. */
export const canMaintain = (role?: string | null) => role === 'Admin' || role === 'Maintainer';
