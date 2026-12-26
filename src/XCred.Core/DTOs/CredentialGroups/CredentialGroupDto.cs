using XCred.Core.DTOs.Credentials;

namespace XCred.Core.DTOs.CredentialGroups;

public class CredentialGroupDto
{
    public Guid Id { get; set; }
    public string Name { get; set; } = string.Empty;
    public string Icon { get; set; } = string.Empty;
    public Guid? GroupId { get; set; }
    /// <summary>Credentials in this group that the caller can see.</summary>
    public int CredentialCount { get; set; }
    /// <summary>The caller may rename or delete this group.</summary>
    public bool CanManage { get; set; }
    /// <summary>Only its creator can see it.</summary>
    public bool IsPrivate { get; set; }
    /// <summary>The caller created it, so only they may switch it between public and private.</summary>
    public bool IsOwner { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime UpdatedAt { get; set; }
}

public class CredentialGroupDetailDto : CredentialGroupDto
{
    public List<CredentialDto> Credentials { get; set; } = [];
}

public class CreateCredentialGroupRequest
{
    public string Name { get; set; } = string.Empty;
    public string Icon { get; set; } = "🏦";
    public Guid? GroupId { get; set; }
    public bool IsPrivate { get; set; }
}

public class UpdateCredentialGroupRequest
{
    public string Name { get; set; } = string.Empty;
    public string Icon { get; set; } = "🏦";
    /// <summary>Null (or absent, from older clients) leaves it as it is.</summary>
    public bool? IsPrivate { get; set; }
}
