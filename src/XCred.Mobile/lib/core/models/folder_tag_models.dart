// Mirrors XCred.Core.DTOs.Folders.FolderDto / Credentials.TagDto.
class FolderNode {
  final String id;
  final String name;
  final String? parentFolderId;
  final int credentialCount;

  /// Whether we may rename/delete this common folder: we created it, or we're an admin.
  final bool canManage;
  final int sortOrder;

  /// Only its creator can see it.
  final bool isPrivate;

  /// We created it, so we may switch it between public and private.
  final bool isOwner;
  final List<FolderNode> children;

  const FolderNode({
    required this.id,
    required this.name,
    this.parentFolderId,
    required this.credentialCount,
    this.canManage = true,
    this.sortOrder = 0,
    this.isPrivate = false,
    this.isOwner = false,
    required this.children,
  });

  factory FolderNode.fromJson(Map<String, dynamic> json) => FolderNode(
        id: json['id'] as String,
        name: json['name'] as String,
        parentFolderId: json['parentFolderId'] as String?,
        credentialCount: json['credentialCount'] as int? ?? 0,
        canManage: json['canManage'] as bool? ?? true,
        sortOrder: json['sortOrder'] as int? ?? 0,
        isPrivate: json['isPrivate'] as bool? ?? false,
        isOwner: json['isOwner'] as bool? ?? false,
        children: ((json['children'] as List<dynamic>?) ?? [])
            .map((c) => FolderNode.fromJson(c as Map<String, dynamic>))
            .toList(),
      );
}

class FlatFolder {
  final String id;
  final String indentedName;
  const FlatFolder({required this.id, required this.indentedName});
}

/// Flattens the folder tree into an indented pick-list, matching the web app's
/// `flattenFolders` (e.g. "Parent / Child").
List<FlatFolder> flattenFolders(List<FolderNode> nodes, [String prefix = '']) {
  final result = <FlatFolder>[];
  for (final f in nodes) {
    result.add(FlatFolder(id: f.id, indentedName: '$prefix${f.name}'));
    if (f.children.isNotEmpty) {
      result.addAll(flattenFolders(f.children, '$prefix${f.name} / '));
    }
  }
  return result;
}

class TagSummary {
  final String id;
  final String name;
  final String color;
  final int credentialCount;
  const TagSummary({
    required this.id,
    required this.name,
    required this.color,
    required this.credentialCount,
  });

  factory TagSummary.fromJson(Map<String, dynamic> json) => TagSummary(
        id: json['id'] as String,
        name: json['name'] as String,
        color: json['color'] as String,
        credentialCount: json['credentialCount'] as int? ?? 0,
      );
}
