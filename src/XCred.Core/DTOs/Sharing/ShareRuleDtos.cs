namespace XCred.Core.DTOs.Sharing;

/// <summary>Share a folder or credential group with a user or a team (one of each pair).</summary>
public class CreateShareRuleRequest
{
    public Guid? FolderId { get; set; }
    public Guid? CredentialGroupId { get; set; }
    public Guid? UserId { get; set; }
    public Guid? TeamId { get; set; }
    public DateTime? ExpiresAt { get; set; }
}

public class ShareRuleDto
{
    public Guid Id { get; set; }
    public Guid? FolderId { get; set; }
    public Guid? CredentialGroupId { get; set; }
    /// <summary>Name of the folder or credential group.</summary>
    public string Name { get; set; } = string.Empty;
    public Guid? UserId { get; set; }
    public string? Username { get; set; }
    public Guid? TeamId { get; set; }
    public string? TeamName { get; set; }
    public string SharedByUsername { get; set; } = string.Empty;
    public DateTime? ExpiresAt { get; set; }
    public DateTime CreatedAt { get; set; }
    public bool CanManage { get; set; }
}

public class ShareRuleRemovedDto
{
    /// <summary>Credentials the user lost; for a team, counted once per person who lost each.</summary>
    public int AccessRemoved { get; set; }
    /// <summary>Credentials the user can still open, because a team or another shared folder/group gives access.</summary>
    public int StillShared { get; set; }
}

/// <summary>One of the caller's credentials that should be shared but isn't yet: only the caller's
/// app can wrap its key for these people.</summary>
public class PendingShareDto
{
    public Guid CredentialId { get; set; }
    public string DataIv { get; set; } = string.Empty;
    /// <summary>The credential's key, wrapped for the caller.</summary>
    public string EncryptedCredentialKey { get; set; } = string.Empty;
    public List<PendingRecipientDto> Recipients { get; set; } = [];
}

public class PendingRecipientDto
{
    public Guid UserId { get; set; }
    public string Username { get; set; } = string.Empty;
    public string PublicKey { get; set; } = string.Empty;
    /// <summary>What gives this person access, e.g. "folder VMS" or "team DevOps".</summary>
    public string Via { get; set; } = string.Empty;
}

public class CompleteSharesRequest
{
    public List<CompletedShare> Items { get; set; } = [];
}

public class CompletedShare
{
    public Guid CredentialId { get; set; }
    public Guid UserId { get; set; }
    public string DataIv { get; set; } = string.Empty;
    public string EncryptedCredentialKey { get; set; } = string.Empty;
}
