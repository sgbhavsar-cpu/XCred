namespace XCred.Core.Entities;

// A personal completeness table (rows x columns with credentials assigned to cells). Everything about
// it — names, labels, assignments — is in the encrypted blob, so the server never sees any of it.
public class Matrix
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid OwnerId { get; set; }
    public User Owner { get; set; } = null!;

    public string EncryptedData { get; set; } = string.Empty;
    public string DataIv { get; set; } = string.Empty;

    // Per-matrix AES key wrapped with the owner's public key, so sharing can be added later by
    // wrapping the same key for someone else.
    public string EncryptedKey { get; set; } = string.Empty;

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public DateTime UpdatedAt { get; set; } = DateTime.UtcNow;
}
