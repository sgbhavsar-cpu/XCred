namespace XCred.Core.Entities;

/// <summary>
/// A standing share of a folder (with its subfolders) or a credential group: what is in it now and
/// whatever is added later. With a user it covers only the sharer's own credentials; with a team it
/// covers every member's, for every other member. See AutoShareService.
/// </summary>
public class ShareRule
{
    public Guid Id { get; set; } = Guid.NewGuid();

    public Guid SharedById { get; set; }
    public User SharedBy { get; set; } = null!;

    // Exactly one of these is set
    public Guid? FolderId { get; set; }
    public Folder? Folder { get; set; }
    public Guid? CredentialGroupId { get; set; }
    public CredentialGroup? CredentialGroup { get; set; }

    // Exactly one of these is set
    public Guid? SharedWithUserId { get; set; }
    public User? SharedWithUser { get; set; }
    public Guid? TeamId { get; set; }
    public Group? Team { get; set; }

    public DateTime? ExpiresAt { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}
