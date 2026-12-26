using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using XCred.Core.Constants;
using XCred.Core.DTOs.Common;
using XCred.Core.DTOs.Credentials;
using XCred.Core.Entities;
using XCred.Core.Interfaces;
using XCred.Infrastructure.Data;
using XCred.Infrastructure.Services;

namespace XCred.Api.Controllers;

[Authorize]
[ApiController]
[Route("api/credentials/{credentialId:guid}/attachments")]
public class AttachmentsController(AppDbContext db, IAuditService audit, IAppSettingService settings, VaultAccessService access) : ControllerBase
{
    // The global Kestrel MaxRequestBodySize (Program.cs) is 15MB, sized for ordinary JSON
    // requests. An attachment's base64-encoded ciphertext runs ~33% larger than the raw file,
    // so the admin-configurable MaxAttachmentSizeMb setting below (no upper bound enforced on
    // it) could exceed the global cap and get rejected by Kestrel before this action's own,
    // clearer FILE_TOO_LARGE check ever runs. Override it here so the app's own size check —
    // not an unrelated transport-level default — is what actually governs this endpoint.
    [RequestSizeLimit(209_715_200)]
    [HttpPost]
    public async Task<ActionResult<ApiResponse<AttachmentDto>>> Upload(Guid credentialId, [FromBody] UploadAttachmentRequest req)
    {
        var userId = GetUserId();
        if (!await access.Editable(userId, await access.GetRoleAsync(userId)).AnyAsync(c => c.Id == credentialId))
            return NotFound(ApiResponse<AttachmentDto>.Fail("NOT_FOUND", "Credential not found, or you may only view it."));

        var maxMb = await settings.GetAsync(AppSettingKeys.MaxAttachmentSizeMb, 10);
        if (req.FileSizeBytes > maxMb * 1024 * 1024)
            return BadRequest(ApiResponse<AttachmentDto>.Fail("FILE_TOO_LARGE", $"Maximum attachment size is {maxMb} MB."));

        var attachment = new CredentialAttachment
        {
            CredentialId = credentialId,
            EncryptedFileName = req.EncryptedFileName,
            FileNameIv = req.FileNameIv,
            EncryptedMimeType = req.EncryptedMimeType,
            MimeTypeIv = req.MimeTypeIv,
            EncryptedData = req.EncryptedData,
            DataIv = req.DataIv,
            FileSizeBytes = req.FileSizeBytes,
            UploadedById = userId
        };

        db.CredentialAttachments.Add(attachment);
        await db.SaveChangesAsync();
        await audit.LogAsync(userId, AuditActions.AttachmentUploaded, "Attachment", attachment.Id, credentialId.ToString(), GetIp());

        return Ok(ApiResponse<AttachmentDto>.Ok(new AttachmentDto
        {
            Id = attachment.Id,
            EncryptedFileName = attachment.EncryptedFileName,
            EncryptedMimeType = attachment.EncryptedMimeType,
            FileSizeBytes = attachment.FileSizeBytes,
            UploadedAt = attachment.UploadedAt
        }));
    }

    [HttpGet("{attachmentId:guid}")]
    public async Task<ActionResult<ApiResponse<AttachmentDataDto>>> Download(Guid credentialId, Guid attachmentId)
    {
        var userId = GetUserId();
        if (!await access.Visible(userId).AnyAsync(c => c.Id == credentialId)) return NotFound();

        var attachment = await db.CredentialAttachments.AsNoTracking()
            .FirstOrDefaultAsync(a => a.Id == attachmentId && a.CredentialId == credentialId);
        if (attachment == null) return NotFound();

        await audit.LogAsync(userId, AuditActions.AttachmentDownloaded, "Attachment", attachmentId, credentialId.ToString(), GetIp());

        return Ok(ApiResponse<AttachmentDataDto>.Ok(new AttachmentDataDto
        {
            Id = attachment.Id,
            EncryptedFileName = attachment.EncryptedFileName,
            FileNameIv = attachment.FileNameIv,
            EncryptedMimeType = attachment.EncryptedMimeType,
            MimeTypeIv = attachment.MimeTypeIv,
            EncryptedData = attachment.EncryptedData,
            DataIv = attachment.DataIv,
            FileSizeBytes = attachment.FileSizeBytes
        }));
    }

    [HttpDelete("{attachmentId:guid}")]
    public async Task<ActionResult<ApiResponse<string>>> Delete(Guid credentialId, Guid attachmentId)
    {
        var userId = GetUserId();
        if (!await access.Editable(userId, await access.GetRoleAsync(userId)).AnyAsync(c => c.Id == credentialId))
            return NotFound(ApiResponse<string>.Fail("NOT_FOUND", "Credential not found, or you may only view it."));

        var attachment = await db.CredentialAttachments
            .FirstOrDefaultAsync(a => a.Id == attachmentId && a.CredentialId == credentialId);
        if (attachment == null) return NotFound();

        db.CredentialAttachments.Remove(attachment);
        await db.SaveChangesAsync();
        await audit.LogAsync(userId, AuditActions.AttachmentDeleted, "Attachment", attachmentId, credentialId.ToString(), GetIp());

        return Ok(ApiResponse<string>.Ok("Attachment deleted."));
    }

    private Guid GetUserId() =>
        Guid.Parse(User.FindFirst(ClaimTypes.NameIdentifier)?.Value
            ?? User.FindFirst("sub")!.Value);

    private string GetIp() => HttpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown";
}

public class UploadAttachmentRequest
{
    public string EncryptedFileName { get; set; } = string.Empty;
    public string FileNameIv { get; set; } = string.Empty;
    public string EncryptedMimeType { get; set; } = string.Empty;
    public string MimeTypeIv { get; set; } = string.Empty;
    public string EncryptedData { get; set; } = string.Empty;
    public string DataIv { get; set; } = string.Empty;
    public long FileSizeBytes { get; set; }
}

public class AttachmentDataDto
{
    public Guid Id { get; set; }
    public string EncryptedFileName { get; set; } = string.Empty;
    public string FileNameIv { get; set; } = string.Empty;
    public string EncryptedMimeType { get; set; } = string.Empty;
    public string MimeTypeIv { get; set; } = string.Empty;
    public string EncryptedData { get; set; } = string.Empty;
    public string DataIv { get; set; } = string.Empty;
    public long FileSizeBytes { get; set; }
}
