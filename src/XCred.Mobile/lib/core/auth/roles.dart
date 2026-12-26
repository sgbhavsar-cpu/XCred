/// Organisation-wide roles — mirrors XCred.Core/Constants/Roles.cs and the web app's
/// lib/roles.ts. The server enforces these; the app only uses them to avoid offering
/// actions that would be refused.
class RoleInfo {
  final String value;
  final String label;
  final String description;

  /// What someone with this role can do with a credential shared with them.
  final String onShared;
  const RoleInfo(this.value, this.label, this.description, this.onShared);
}

const kRoles = [
  RoleInfo('Admin', 'Admin', 'Can do everything', 'can edit, share and delete'),
  RoleInfo('Maintainer', 'Maintainer',
      'Creates folders and groups, edits credentials shared with them', 'can edit'),
  RoleInfo('ReadOnly', 'Read-only', 'Only views credentials shared with them', 'can view'),
];

/// Least privilege: what an approval grants unless the admin picks something else.
const kDefaultRole = 'ReadOnly';

RoleInfo roleInfo(String? role) =>
    kRoles.firstWhere((r) => r.value == role, orElse: () => kRoles.last);

/// Whether this role may create the organisation's common folders and credential groups.
/// Phrased as "not read-only" so that a server older than these roles, where the role was
/// plain "User" and everyone could create folders, keeps working.
bool canMaintain(String? role) => role != null && role != 'ReadOnly';
