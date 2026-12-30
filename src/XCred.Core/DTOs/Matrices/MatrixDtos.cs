using System.ComponentModel.DataAnnotations;

namespace XCred.Core.DTOs.Matrices;

public class MatrixDto
{
    public Guid Id { get; set; }
    public string EncryptedData { get; set; } = string.Empty;
    public string DataIv { get; set; } = string.Empty;
    public string EncryptedKey { get; set; } = string.Empty;
    public DateTime UpdatedAt { get; set; }
}

public class CreateMatrixRequest
{
    [Required] public string EncryptedData { get; set; } = string.Empty;
    [Required] public string DataIv { get; set; } = string.Empty;
    [Required] public string EncryptedKey { get; set; } = string.Empty;
}

public class UpdateMatrixRequest
{
    [Required] public string EncryptedData { get; set; } = string.Empty;
    [Required] public string DataIv { get; set; } = string.Empty;
    /// The IV of the version that was edited; a mismatch means someone else saved in between.
    [Required] public string ExpectedDataIv { get; set; } = string.Empty;
}
