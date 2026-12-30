namespace XCred.Core.DTOs.Auth;

public class ChangeMasterKeyRequest
{
    // New key material after re-encrypting everything client-side
    public string NewEncryptedPrivateKey { get; set; } = string.Empty;
    public string NewPrivateKeyIv { get; set; } = string.Empty;
    public string NewKeyDerivationSalt { get; set; } = string.Empty;
    public string NewPublicKey { get; set; } = string.Empty;

    public List<ReWrappedMatrix> ReWrappedMatrices { get; set; } = [];

    // All re-encrypted credentials
    public List<ReEncryptedCredential> ReEncryptedCredentials { get; set; } = [];
}

/// A matrix key re-wrapped under the new public key. The matrix data itself is unchanged.
public class ReWrappedMatrix
{
    public Guid MatrixId { get; set; }
    public string EncryptedKey { get; set; } = string.Empty;
}

public class ReEncryptedCredential
{
    public Guid CredentialId { get; set; }
    public string EncryptedData { get; set; } = string.Empty;
    public string DataIv { get; set; } = string.Empty;
    public string EncryptedCredentialKey { get; set; } = string.Empty;
}
