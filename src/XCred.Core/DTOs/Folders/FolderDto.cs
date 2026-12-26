namespace XCred.Core.DTOs.Folders;

public class FolderDto
{
    public Guid Id { get; set; }
    public string Name { get; set; } = string.Empty;
    public Guid? ParentFolderId { get; set; }
    public Guid? GroupId { get; set; }
    public int SortOrder { get; set; }
    public DateTime CreatedAt { get; set; }
    /// <summary>Credentials in this folder that the caller can see.</summary>
    public int CredentialCount { get; set; }
    /// <summary>The caller may rename, move or delete this folder.</summary>
    public bool CanManage { get; set; }
    /// <summary>Only its creator can see it.</summary>
    public bool IsPrivate { get; set; }
    /// <summary>The caller created it, so only they may switch it between public and private.</summary>
    public bool IsOwner { get; set; }
    public List<FolderDto> Children { get; set; } = [];
}

public class CreateFolderRequest
{
    public string Name { get; set; } = string.Empty;
    public Guid? ParentFolderId { get; set; }
    public Guid? GroupId { get; set; }
    public bool IsPrivate { get; set; }
}

public class UpdateFolderRequest
{
    public string Name { get; set; } = string.Empty;
    public Guid? ParentFolderId { get; set; }
    public int SortOrder { get; set; }
    /// <summary>Null (or absent, from older clients) leaves it as it is.</summary>
    public bool? IsPrivate { get; set; }
}
