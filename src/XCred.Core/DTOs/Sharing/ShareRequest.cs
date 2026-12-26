namespace XCred.Core.DTOs.Sharing;

public class ShareCredentialRequest
{
    public Guid? SharedWithUserId { get; set; }
    public Guid? SharedWithGroupId { get; set; }
    public DateTime? ExpiresAt { get; set; }
    public bool UntilChanged { get; set; } = false;

    // Re-encrypted credential data for the recipient
    public string EncryptedData { get; set; } = string.Empty;
    public string DataIv { get; set; } = string.Empty;
    // Credential key encrypted with recipient's public key
    public string EncryptedCredentialKey { get; set; } = string.Empty;
}

/// <summary>Edits an existing share's lifetime: new expiry (null = no expiry) and the revoke-on-change flag.</summary>
public class UpdateShareRequest
{
    public DateTime? ExpiresAt { get; set; }
    public bool UntilChanged { get; set; }
}

public class SharedCredentialDto
{
    public Guid Id { get; set; }
    public Guid CredentialId { get; set; }
    public string EncryptedData { get; set; } = string.Empty;
    public string DataIv { get; set; } = string.Empty;
    public string EncryptedCredentialKey { get; set; } = string.Empty;
    public string CredentialType { get; set; } = string.Empty;
    public string SharedByUsername { get; set; } = string.Empty;
    public Guid? SharedWithUserId { get; set; }
    public string? SharedWithUsername { get; set; }
    public Guid? SharedWithGroupId { get; set; }
    public string? SharedWithGroupName { get; set; }
    public DateTime? ExpiresAt { get; set; }
    public bool UntilChanged { get; set; }
    public DateTime CreatedAt { get; set; }
    public bool IsRevoked { get; set; }
    /// <summary>Comes from a shared folder, group or team, so it can't be changed on its own.</summary>
    public bool IsAutomatic { get; set; }
    /// <summary>For the owner's view of an automatic share: what it comes from.</summary>
    public string? Via { get; set; }
}
