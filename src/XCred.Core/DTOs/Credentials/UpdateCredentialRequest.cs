namespace XCred.Core.DTOs.Credentials;

public class UpdateCredentialRequest
{
    public string EncryptedData { get; set; } = string.Empty;
    public string DataIv { get; set; } = string.Empty;
    public string EncryptedCredentialKey { get; set; } = string.Empty;
    /// <summary>IV of the version being edited. When supplied and no longer current, the update is
    /// refused instead of silently overwriting someone else's edit.</summary>
    public string? ExpectedDataIv { get; set; }
    public DateTime? ExpiryDate { get; set; }
    public Guid? FolderId { get; set; }
    public Guid? CredentialGroupId { get; set; }
    public List<Guid> TagIds { get; set; } = [];
}
