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
[Route("api/credentials")]
public class CredentialsController(AppDbContext db, IAuditService audit, VaultAccessService access, AutoShareService autoShare) : ControllerBase
{
    /// <summary>Tells the app how many people-and-credential pairs lost access through a move.</summary>
    public const string AccessRemovedHeader = "X-Access-Removed";

    // Shared credentials are opt-in: older clients treat everything in this list as their own.
    [HttpGet]
    public async Task<ActionResult<ApiResponse<IEnumerable<CredentialDto>>>> GetAll([FromQuery] bool includeShared = false)
    {
        var userId = GetUserId();
        var credentials = await ToDtoQuery(
                db.Credentials.AsNoTracking().Where(c => c.OwnerId == userId))
            .OrderByDescending(c => c.UpdatedAt)
            .ToListAsync();

        if (includeShared)
        {
            credentials.AddRange(await access.GetSharedAsync(userId, await access.GetRoleAsync(userId)));
            credentials = [.. credentials.OrderByDescending(c => c.UpdatedAt)];
        }

        return Ok(ApiResponse<IEnumerable<CredentialDto>>.Ok(credentials));
    }

    [HttpGet("{id:guid}")]
    public async Task<ActionResult<ApiResponse<CredentialDto>>> GetById(Guid id)
    {
        var userId = GetUserId();
        var cred = await ToDtoQuery(db.Credentials.AsNoTracking())
            .FirstOrDefaultAsync(c => c.Id == id && c.OwnerId == userId);
        cred ??= (await access.GetSharedAsync(userId, await access.GetRoleAsync(userId), s => s.CredentialId == id)).FirstOrDefault();

        if (cred == null) return NotFound(ApiResponse<CredentialDto>.Fail("NOT_FOUND", "Credential not found."));

        await audit.LogAsync(userId, AuditActions.CredentialViewed, "Credential", id, cred.Type, GetIp());
        return Ok(ApiResponse<CredentialDto>.Ok(cred));
    }

    [HttpPost]
    public async Task<ActionResult<ApiResponse<CredentialDto>>> Create([FromBody] CreateCredentialRequest req)
    {
        var userId = GetUserId();

        if (!CredentialTypes.All.Contains(req.Type))
            return BadRequest(ApiResponse<CredentialDto>.Fail("INVALID_TYPE", "Unknown credential type."));

        if (!await FolderExistsAsync(req.FolderId, userId))
            return BadRequest(ApiResponse<CredentialDto>.Fail("INVALID_FOLDER", "Folder not found."));

        if (!await CredentialGroupExistsAsync(req.CredentialGroupId, userId))
            return BadRequest(ApiResponse<CredentialDto>.Fail("INVALID_CREDENTIAL_GROUP", "Credential group not found."));

        var cred = new Credential
        {
            OwnerId = userId,
            Type = req.Type,
            EncryptedData = req.EncryptedData,
            DataIv = req.DataIv,
            EncryptedCredentialKey = req.EncryptedCredentialKey,
            ExpiryDate = req.ExpiryDate,
            FolderId = req.FolderId,
            CredentialGroupId = req.CredentialGroupId,
            CreatedById = userId,
            UpdatedById = userId
        };

        if (req.TagIds.Count > 0)
        {
            var validTags = await db.Tags
                .Where(t => req.TagIds.Contains(t.Id) && t.OwnerId == userId)
                .Select(t => t.Id)
                .ToListAsync();
            cred.CredentialTags = validTags.Select(tid => new CredentialTag { TagId = tid }).ToList();
        }

        db.Credentials.Add(cred);
        await db.SaveChangesAsync();
        await audit.LogAsync(userId, AuditActions.CredentialCreated, "Credential", cred.Id, req.Type, GetIp());

        var created = await ToDtoQuery(db.Credentials).FirstAsync(c => c.Id == cred.Id);

        return CreatedAtAction(nameof(GetById), new { id = cred.Id }, ApiResponse<CredentialDto>.Ok(created));
    }

    [HttpPut("{id:guid}")]
    public async Task<ActionResult<ApiResponse<CredentialDto>>> Update(Guid id, [FromBody] UpdateCredentialRequest req)
    {
        var userId = GetUserId();
        var role = await access.GetRoleAsync(userId);
        var cred = await access.Visible(userId)
            .Include(c => c.CredentialTags)
            .FirstOrDefaultAsync(c => c.Id == id);

        if (cred == null) return NotFound(ApiResponse<CredentialDto>.Fail("NOT_FOUND", "Credential not found."));

        var isOwner = cred.OwnerId == userId;
        if (!isOwner)
        {
            if (!Roles.CanMaintain(role))
                return StatusCode(403, ApiResponse<CredentialDto>.Fail("READ_ONLY", "You can only view this credential."));

            // The recipient's key must be the one the owner holds, and they must have re-encrypted
            // with it — otherwise the owner could no longer open their own credential.
            var ownShareKeys = await access.ActiveSharesFor(userId)
                .Where(s => s.CredentialId == id && s.DataIv == cred.DataIv)
                .Select(s => s.EncryptedCredentialKey)
                .ToListAsync();
            if (ownShareKeys.Count == 0)
                return Conflict(ApiResponse<CredentialDto>.Fail("SHARE_OUTDATED",
                    "Your copy of this credential is out of date. Ask its owner to share it with you again."));
            if (!ownShareKeys.Contains(req.EncryptedCredentialKey))
                return BadRequest(ApiResponse<CredentialDto>.Fail("KEY_MISMATCH",
                    "A shared credential must be saved with its existing key. Please update your app."));
        }

        if (req.ExpectedDataIv != null && req.ExpectedDataIv != cred.DataIv)
            return Conflict(ApiResponse<CredentialDto>.Fail("CREDENTIAL_CHANGED",
                "Someone else changed this credential after you opened it. Reload it and make your change again."));

        if (!await FolderExistsAsync(req.FolderId, userId))
            return BadRequest(ApiResponse<CredentialDto>.Fail("INVALID_FOLDER", "Folder not found."));

        if (!await CredentialGroupExistsAsync(req.CredentialGroupId, userId))
            return BadRequest(ApiResponse<CredentialDto>.Fail("INVALID_CREDENTIAL_GROUP", "Credential group not found."));

        var folderId = req.FolderId;
        var credentialGroupId = req.CredentialGroupId;
        if (!isOwner)
        {
            // Where the owner keeps it privately is shown to this user as "none", so "none" coming
            // back means "unchanged" and must not pull it out of there.
            var (folderHidden, groupHidden) = await HiddenPlacementAsync(id, userId);
            if ((folderHidden && folderId.HasValue) || (groupHidden && credentialGroupId.HasValue)
                || await IsPrivateTargetAsync(folderId, credentialGroupId))
                return Conflict(ApiResponse<CredentialDto>.Fail("PRIVATE_PLACEMENT", PrivatePlacementMessage));
            if (folderHidden) folderId = cred.FolderId;
            if (groupHidden) credentialGroupId = cred.CredentialGroupId;
        }

        var previousIv = cred.DataIv;
        var keyUnchanged = !isOwner || req.EncryptedCredentialKey == cred.EncryptedCredentialKey;
        cred.EncryptedData = req.EncryptedData;
        cred.DataIv = req.DataIv;
        // A recipient's wrapped key is wrapped for them — it must never replace the owner's.
        if (isOwner) cred.EncryptedCredentialKey = req.EncryptedCredentialKey;
        cred.ExpiryDate = req.ExpiryDate;
        cred.FolderId = folderId;
        cred.CredentialGroupId = credentialGroupId;
        cred.UpdatedAt = DateTime.UtcNow;
        cred.UpdatedById = userId;

        // Tags are personal to the owner, so someone else's edit leaves them alone.
        if (isOwner)
        {
            cred.CredentialTags.Clear();
            if (req.TagIds.Count > 0)
            {
                var validTags = await db.Tags
                    .Where(t => req.TagIds.Contains(t.Id) && t.OwnerId == userId)
                    .Select(t => t.Id)
                    .ToListAsync();
                foreach (var tid in validTags)
                    cred.CredentialTags.Add(new CredentialTag { CredentialId = id, TagId = tid });
            }
        }

        await access.PropagateDataChangeAsync([(cred, previousIv, keyUnchanged)], userId);

        if (await autoShare.SaveMoveAsync(userId, role) is not { } accessRemoved)
            return Conflict(ApiResponse<CredentialDto>.Fail("EXPOSES_OTHERS", AutoShareService.ExposesOthersMessage));
        Response.Headers[AccessRemovedHeader] = accessRemoved.ToString();
        await audit.LogAsync(userId, AuditActions.CredentialUpdated, "Credential", id, cred.Type, GetIp());

        var updated = isOwner
            ? await ToDtoQuery(db.Credentials).FirstAsync(c => c.Id == id)
            : (await access.GetSharedAsync(userId, role, s => s.CredentialId == id)).First();

        return Ok(ApiResponse<CredentialDto>.Ok(updated));
    }

    // Metadata-only reassignment (folder/group) for drag-and-drop and multi-select bulk edit.
    // Deliberately separate from Update(): it never touches EncryptedData/DataIv/
    // EncryptedCredentialKey, so — unlike Update() — it does NOT revoke "until changed"
    // shares. That revocation exists because Update() can rotate the actual secret; moving a
    // credential to a different folder isn't a secret change and shouldn't invalidate shares.
    [HttpPatch("bulk-assign")]
    public async Task<ActionResult<ApiResponse<BulkAssignResultDto>>> BulkAssign([FromBody] BulkAssignRequest req)
    {
        var userId = GetUserId();

        if (req.CredentialIds.Count == 0)
            return BadRequest(ApiResponse<BulkAssignResultDto>.Fail("NO_CREDENTIALS", "No credentials selected."));

        if (!req.UpdateFolder && !req.UpdateCredentialGroup && !req.UpdateExpiry)
            return BadRequest(ApiResponse<BulkAssignResultDto>.Fail("NO_CHANGE", "Nothing to update."));

        if (req.UpdateFolder && !await FolderExistsAsync(req.FolderId, userId))
            return BadRequest(ApiResponse<BulkAssignResultDto>.Fail("INVALID_FOLDER", "Folder not found."));

        if (req.UpdateCredentialGroup && !await CredentialGroupExistsAsync(req.CredentialGroupId, userId))
            return BadRequest(ApiResponse<BulkAssignResultDto>.Fail("INVALID_CREDENTIAL_GROUP", "Credential group not found."));

        var role = await access.GetRoleAsync(userId);
        var creds = await access.Editable(userId, role)
            .Where(c => req.CredentialIds.Contains(c.Id))
            .ToListAsync();

        // Someone else's credential can't go into this user's private folder/group (its owner would
        // lose sight of it), nor be taken out of one its owner keeps private. Those are skipped.
        var toPrivate = await IsPrivateTargetAsync(
            req.UpdateFolder ? req.FolderId : null, req.UpdateCredentialGroup ? req.CredentialGroupId : null);
        var blocked = new HashSet<Guid>();
        foreach (var cred in creds.Where(c => c.OwnerId != userId))
        {
            var (folderHidden, groupHidden) = await HiddenPlacementAsync(cred.Id, userId);
            if (toPrivate || (req.UpdateFolder && folderHidden) || (req.UpdateCredentialGroup && groupHidden))
                blocked.Add(cred.Id);
        }
        if (blocked.Count > 0 && blocked.Count == creds.Count)
            return Conflict(ApiResponse<BulkAssignResultDto>.Fail("PRIVATE_PLACEMENT", PrivatePlacementMessage));
        creds.RemoveAll(c => blocked.Contains(c.Id));

        foreach (var cred in creds)
        {
            if (req.UpdateFolder) cred.FolderId = req.FolderId;
            if (req.UpdateCredentialGroup) cred.CredentialGroupId = req.CredentialGroupId;
            if (req.UpdateExpiry) cred.ExpiryDate = req.ExpiryDate;
            cred.UpdatedAt = DateTime.UtcNow;
            cred.UpdatedById = userId;
        }

        if (await autoShare.SaveMoveAsync(userId, role) is not { } accessRemoved)
            return Conflict(ApiResponse<BulkAssignResultDto>.Fail("EXPOSES_OTHERS", AutoShareService.ExposesOthersMessage));
        Response.Headers[AccessRemovedHeader] = accessRemoved.ToString();

        var what = string.Join(" and ", new[]
        {
            req.UpdateFolder ? "folder" : null,
            req.UpdateCredentialGroup ? "credential group" : null,
            req.UpdateExpiry ? "expiry date" : null,
        }.Where(x => x != null));
        await audit.LogAsync(userId, AuditActions.CredentialsBulkAssigned, "Credential", null,
            $"Reassigned {what} for {creds.Count} credential(s)", GetIp());

        return Ok(ApiResponse<BulkAssignResultDto>.Ok(new BulkAssignResultDto
        {
            Updated = creds.Count,
            Skipped = req.CredentialIds.Count - creds.Count
        }));
    }

    // Tags are multi-valued per credential (unlike folder/group), so a bulk edit here is an
    // add/remove delta rather than BulkAssign's "set to this value" — a credential keeps
    // whatever tags it already had that aren't being removed.
    [HttpPatch("bulk-tags")]
    public async Task<ActionResult<ApiResponse<BulkTagsResultDto>>> BulkTags([FromBody] BulkTagsRequest req)
    {
        var userId = GetUserId();

        if (req.CredentialIds.Count == 0)
            return BadRequest(ApiResponse<BulkTagsResultDto>.Fail("NO_CREDENTIALS", "No credentials selected."));

        if (req.AddTagIds.Count == 0 && req.RemoveTagIds.Count == 0)
            return BadRequest(ApiResponse<BulkTagsResultDto>.Fail("NO_CHANGE", "Nothing to update."));

        var ownedTagIds = await db.Tags
            .Where(t => t.OwnerId == userId && (req.AddTagIds.Contains(t.Id) || req.RemoveTagIds.Contains(t.Id)))
            .Select(t => t.Id)
            .ToListAsync();
        var addIds = req.AddTagIds.Where(ownedTagIds.Contains).ToHashSet();
        var removeIds = req.RemoveTagIds.Where(ownedTagIds.Contains).ToHashSet();

        var creds = await db.Credentials
            .Where(c => req.CredentialIds.Contains(c.Id) && c.OwnerId == userId)
            .Include(c => c.CredentialTags)
            .ToListAsync();

        foreach (var cred in creds)
        {
            if (removeIds.Count > 0)
                foreach (var ct in cred.CredentialTags.Where(ct => removeIds.Contains(ct.TagId)).ToList())
                    cred.CredentialTags.Remove(ct);

            foreach (var tagId in addIds)
            {
                if (!cred.CredentialTags.Any(ct => ct.TagId == tagId))
                    cred.CredentialTags.Add(new CredentialTag { CredentialId = cred.Id, TagId = tagId });
            }

            cred.UpdatedAt = DateTime.UtcNow;
            cred.UpdatedById = userId;
        }

        await db.SaveChangesAsync();

        var what = (addIds.Count > 0, removeIds.Count > 0) switch
        {
            (true, true) => "added and removed tags",
            (true, false) => "added tags",
            _ => "removed tags"
        };
        await audit.LogAsync(userId, AuditActions.CredentialsBulkAssigned, "Credential", null,
            $"Bulk {what} for {creds.Count} credential(s)", GetIp());

        return Ok(ApiResponse<BulkTagsResultDto>.Ok(new BulkTagsResultDto
        {
            Updated = creds.Count,
            Skipped = req.CredentialIds.Count - creds.Count
        }));
    }

    // Rewrites the encrypted payload of many credentials (bulk notes / custom-field edits). Unlike
    // BulkAssign this DOES change the secret blob, so — exactly like Update() — it revokes
    // "until changed" shares. The per-credential key is untouched (see BulkUpdateDataRequest).
    [HttpPatch("bulk-update-data")]
    public async Task<ActionResult<ApiResponse<BulkAssignResultDto>>> BulkUpdateData([FromBody] BulkUpdateDataRequest req)
    {
        var userId = GetUserId();

        if (req.Items.Count == 0)
            return BadRequest(ApiResponse<BulkAssignResultDto>.Fail("NO_CREDENTIALS", "No credentials selected."));
        if (req.Items.Any(i => string.IsNullOrWhiteSpace(i.EncryptedData) || string.IsNullOrWhiteSpace(i.DataIv)))
            return BadRequest(ApiResponse<BulkAssignResultDto>.Fail("INVALID_DATA", "Encrypted data and IV are required."));

        var ids = req.Items.Select(i => i.Id).ToList();
        var byId = req.Items.GroupBy(i => i.Id).ToDictionary(g => g.Key, g => g.Last());
        var creds = (await access.Editable(userId, await access.GetRoleAsync(userId))
                .Where(c => ids.Contains(c.Id))
                .ToListAsync())
            .Where(c => byId[c.Id].ExpectedDataIv == null || byId[c.Id].ExpectedDataIv == c.DataIv)
            .ToList();

        var changes = new List<(Credential, string, bool)>();
        foreach (var cred in creds)
        {
            var item = byId[cred.Id];
            changes.Add((cred, cred.DataIv, true));
            cred.EncryptedData = item.EncryptedData;
            cred.DataIv = item.DataIv;
            cred.UpdatedAt = DateTime.UtcNow;
            cred.UpdatedById = userId;
        }

        await access.PropagateDataChangeAsync(changes, userId);

        await db.SaveChangesAsync();
        await audit.LogAsync(userId, AuditActions.CredentialsBulkUpdated, "Credential", null,
            $"Bulk edited notes/custom fields for {creds.Count} credential(s)", GetIp());

        return Ok(ApiResponse<BulkAssignResultDto>.Ok(new BulkAssignResultDto
        {
            Updated = creds.Count,
            Skipped = byId.Count - creds.Count
        }));
    }

    // Soft-deletes many credentials in one call (same semantics as Delete()).
    [HttpPost("bulk-delete")]
    public async Task<ActionResult<ApiResponse<BulkAssignResultDto>>> BulkDelete([FromBody] BulkDeleteRequest req)
    {
        var userId = GetUserId();

        if (req.CredentialIds.Count == 0)
            return BadRequest(ApiResponse<BulkAssignResultDto>.Fail("NO_CREDENTIALS", "No credentials selected."));

        var creds = await access.Manageable(userId, await access.GetRoleAsync(userId))
            .Where(c => req.CredentialIds.Contains(c.Id))
            .ToListAsync();

        foreach (var cred in creds)
        {
            cred.IsDeleted = true;
            cred.UpdatedAt = DateTime.UtcNow;
        }

        await db.SaveChangesAsync();
        await audit.LogAsync(userId, AuditActions.CredentialsBulkDeleted, "Credential", null,
            $"Deleted {creds.Count} credential(s)", GetIp());

        return Ok(ApiResponse<BulkAssignResultDto>.Ok(new BulkAssignResultDto
        {
            Updated = creds.Count,
            Skipped = req.CredentialIds.Distinct().Count() - creds.Count
        }));
    }

    [HttpDelete("{id:guid}")]
    public async Task<ActionResult<ApiResponse<string>>> Delete(Guid id)
    {
        var userId = GetUserId();
        var cred = await access.Manageable(userId, await access.GetRoleAsync(userId)).FirstOrDefaultAsync(c => c.Id == id);
        if (cred == null) return NotFound(ApiResponse<string>.Fail("NOT_FOUND", "Credential not found, or you may not delete it."));

        cred.IsDeleted = true;
        cred.UpdatedAt = DateTime.UtcNow;
        await db.SaveChangesAsync();
        await audit.LogAsync(userId, AuditActions.CredentialDeleted, "Credential", id, cred.Type, GetIp());

        return Ok(ApiResponse<string>.Ok("Credential deleted."));
    }

    [HttpPost("{id:guid}/copy")]
    public async Task<ActionResult<ApiResponse<string>>> LogCopy(Guid id, [FromQuery] string field = "password")
    {
        var userId = GetUserId();
        var cred = await access.Visible(userId).AsNoTracking().FirstOrDefaultAsync(c => c.Id == id);
        if (cred == null) return NotFound();

        await audit.LogAsync(userId, AuditActions.CredentialCopied, "Credential", id, $"{cred.Type}:{field}", GetIp());
        return Ok(ApiResponse<string>.Ok("Logged."));
    }

    // Projects straight to the DTO shape instead of .Include()-ing full entities: attachments
    // carry their whole file content in EncryptedData/DataIv (base64 text, right alongside the
    // metadata in the same table — see CredentialAttachment), and MapToDto never used those
    // columns for a list/detail view. .Include(c => c.Attachments) was loading and discarding
    // that blob on every request — confirmed via SQL to be ~65MB across just 14 attachments on
    // one real account, and the actual cause of that account's multi-second GetAll() responses.
    // A Select() projection makes EF Core generate SQL that only fetches the columns below.
    private static IQueryable<CredentialDto> ToDtoQuery(IQueryable<Credential> query) =>
        query.Select(c => new CredentialDto
        {
            Id = c.Id,
            Type = c.Type,
            EncryptedData = c.EncryptedData,
            DataIv = c.DataIv,
            EncryptedCredentialKey = c.EncryptedCredentialKey,
            ExpiryDate = c.ExpiryDate,
            FolderId = c.Folder != null && (!c.Folder.IsPrivate || c.Folder.OwnerId == c.OwnerId) ? c.FolderId : null,
            FolderName = c.Folder != null && (!c.Folder.IsPrivate || c.Folder.OwnerId == c.OwnerId) ? c.Folder.Name : null,
            CredentialGroupId = c.CredentialGroup != null && (!c.CredentialGroup.IsPrivate || c.CredentialGroup.OwnerId == c.OwnerId) ? c.CredentialGroupId : null,
            CredentialGroupName = c.CredentialGroup != null && (!c.CredentialGroup.IsPrivate || c.CredentialGroup.OwnerId == c.OwnerId) ? c.CredentialGroup.Name : null,
            OwnerId = c.OwnerId,
            OwnerUsername = c.Owner != null ? c.Owner.Username : string.Empty,
            IsShared = c.Shares.Any(s => !s.IsRevoked),
            CanEdit = true, // only ever applied to the caller's own credentials
            CanManage = true,
            CreatedAt = c.CreatedAt,
            UpdatedAt = c.UpdatedAt,
            Tags = c.CredentialTags.Select(ct => new TagDto
            {
                Id = ct.Tag.Id,
                Name = ct.Tag.Name,
                Color = ct.Tag.Color
            }).ToList(),
            Attachments = c.Attachments.Select(a => new AttachmentDto
            {
                Id = a.Id,
                EncryptedFileName = a.EncryptedFileName,
                FileNameIv = a.FileNameIv,
                EncryptedMimeType = a.EncryptedMimeType,
                MimeTypeIv = a.MimeTypeIv,
                FileSizeBytes = a.FileSizeBytes,
                UploadedAt = a.UploadedAt
            }).ToList()
        });

    private const string PrivatePlacementMessage =
        "A private folder or group can only hold its owner's own credentials, so this shared credential can't be moved.";

    /// <summary>Whether the credential sits in a private folder/group that this user can't see.</summary>
    private async Task<(bool Folder, bool Group)> HiddenPlacementAsync(Guid credentialId, Guid userId)
    {
        var hidden = await db.Credentials.Where(c => c.Id == credentialId).Select(c => new
        {
            Folder = c.Folder != null && c.Folder.IsPrivate && c.Folder.OwnerId != userId,
            Group = c.CredentialGroup != null && c.CredentialGroup.IsPrivate && c.CredentialGroup.OwnerId != userId
        }).FirstAsync();
        return (hidden.Folder, hidden.Group);
    }

    private async Task<bool> IsPrivateTargetAsync(Guid? folderId, Guid? credentialGroupId) =>
        (folderId.HasValue && await db.Folders.AnyAsync(f => f.Id == folderId && f.IsPrivate))
        || (credentialGroupId.HasValue && await db.CredentialGroups.AnyAsync(g => g.Id == credentialGroupId && g.IsPrivate));

    private async Task<bool> FolderExistsAsync(Guid? folderId, Guid userId) =>
        !folderId.HasValue || await access.VisibleFolders(userId).AnyAsync(f => f.Id == folderId);

    private async Task<bool> CredentialGroupExistsAsync(Guid? credentialGroupId, Guid userId) =>
        !credentialGroupId.HasValue || await access.VisibleGroups(userId).AnyAsync(cg => cg.Id == credentialGroupId);

    private Guid GetUserId() =>
        Guid.Parse(User.FindFirst(ClaimTypes.NameIdentifier)?.Value
            ?? User.FindFirst("sub")!.Value);

    private string GetIp() => HttpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown";
}
