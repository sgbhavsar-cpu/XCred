using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using XCred.Core.Constants;
using XCred.Core.DTOs.Common;
using XCred.Core.DTOs.CredentialGroups;
using XCred.Core.DTOs.Credentials;
using XCred.Core.Entities;
using XCred.Core.Interfaces;
using XCred.Infrastructure.Data;
using XCred.Infrastructure.Services;

namespace XCred.Api.Controllers;

/// <summary>Like folders, credential groups are common to the whole organisation: everyone sees all
/// of them (except other people's private ones), but only the credentials they own or that are shared with them.</summary>
[Authorize]
[ApiController]
[Route("api/credential-groups")]
public class CredentialGroupsController(AppDbContext db, IAuditService audit, VaultAccessService access, AutoShareService autoShare) : ControllerBase
{
    [HttpGet]
    public async Task<ActionResult<ApiResponse<IEnumerable<CredentialGroupDto>>>> GetAll()
    {
        var userId = GetUserId();
        var role = await access.GetRoleAsync(userId);

        var counts = await access.Visible(userId)
            .Where(c => c.CredentialGroupId.HasValue)
            .GroupBy(c => c.CredentialGroupId!.Value)
            .Select(g => new { GroupId = g.Key, Count = g.Count() })
            .ToDictionaryAsync(x => x.GroupId, x => x.Count);

        var groups = await access.VisibleGroups(userId).AsNoTracking().OrderBy(cg => cg.Name).ToListAsync();

        return Ok(ApiResponse<IEnumerable<CredentialGroupDto>>.Ok(
            groups.Select(cg => MapToDto(cg, counts.GetValueOrDefault(cg.Id), role, userId))));
    }

    [HttpGet("{id:guid}")]
    public async Task<ActionResult<ApiResponse<CredentialGroupDetailDto>>> GetById(Guid id)
    {
        var userId = GetUserId();
        var group = await access.VisibleGroups(userId).AsNoTracking().FirstOrDefaultAsync(cg => cg.Id == id);

        if (group == null) return NotFound(ApiResponse<CredentialGroupDetailDto>.Fail("NOT_FOUND", "Credential group not found."));
        var role = await access.GetRoleAsync(userId);

        // Projected instead of .Include()-d: see CredentialsController.ToDtoQuery for why —
        // attachments carry their full file content alongside metadata, and this view never
        // uses it.
        var credentials = await db.Credentials.AsNoTracking()
            .Where(c => c.CredentialGroupId == id && c.OwnerId == userId)
            .Select(c => new CredentialDto
            {
                Id = c.Id,
                Type = c.Type,
                EncryptedData = c.EncryptedData,
                DataIv = c.DataIv,
                EncryptedCredentialKey = c.EncryptedCredentialKey,
                ExpiryDate = c.ExpiryDate,
                FolderId = c.Folder != null && (!c.Folder.IsPrivate || c.Folder.OwnerId == c.OwnerId) ? c.FolderId : null,
                FolderName = c.Folder != null && (!c.Folder.IsPrivate || c.Folder.OwnerId == c.OwnerId) ? c.Folder.Name : null,
                OwnerId = c.OwnerId,
                OwnerUsername = c.Owner != null ? c.Owner.Username : string.Empty,
                IsShared = c.Shares.Any(s => !s.IsRevoked),
                CanEdit = true,
                CanManage = true,
                CreatedAt = c.CreatedAt,
                UpdatedAt = c.UpdatedAt,
                Tags = c.CredentialTags.Select(ct => new TagDto { Id = ct.Tag.Id, Name = ct.Tag.Name, Color = ct.Tag.Color }).ToList(),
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
            })
            .ToListAsync();
        credentials.AddRange(await access.GetSharedAsync(userId, role, s => s.Credential.CredentialGroupId == id));
        credentials = [.. credentials.OrderBy(c => c.Type)];

        var dto = new CredentialGroupDetailDto
        {
            Id = group.Id,
            Name = group.Name,
            Icon = group.Icon,
            GroupId = group.GroupId,
            CredentialCount = credentials.Count,
            CanManage = VaultAccessService.CanManageContainer(role, group.OwnerId, userId, group.IsPrivate),
            IsPrivate = group.IsPrivate,
            IsOwner = group.OwnerId == userId,
            CreatedAt = group.CreatedAt,
            UpdatedAt = group.UpdatedAt,
            Credentials = credentials
        };

        return Ok(ApiResponse<CredentialGroupDetailDto>.Ok(dto));
    }

    [HttpPost]
    public async Task<ActionResult<ApiResponse<CredentialGroupDto>>> Create([FromBody] CreateCredentialGroupRequest req)
    {
        var userId = GetUserId();
        var role = await access.GetRoleAsync(userId);

        if (!Roles.CanMaintain(role))
            return StatusCode(403, ApiResponse<CredentialGroupDto>.Fail("FORBIDDEN", "Only an Admin or Maintainer can create credential groups."));

        if (string.IsNullOrWhiteSpace(req.Name))
            return BadRequest(ApiResponse<CredentialGroupDto>.Fail("INVALID_NAME", "Name is required."));

        if (req.GroupId.HasValue && !await db.GroupMembers.AnyAsync(gm => gm.GroupId == req.GroupId && gm.UserId == userId))
            return BadRequest(ApiResponse<CredentialGroupDto>.Fail("INVALID_TEAM", "Team not found or not accessible."));

        var group = new CredentialGroup
        {
            Name = req.Name.Trim(),
            Icon = string.IsNullOrWhiteSpace(req.Icon) ? "🏦" : req.Icon,
            OwnerId = userId,
            GroupId = req.GroupId,
            IsPrivate = req.IsPrivate
        };

        db.CredentialGroups.Add(group);
        await db.SaveChangesAsync();
        await audit.LogAsync(userId, AuditActions.CredentialGroupCreated, "CredentialGroup", group.Id, AuditName(group), GetIp());

        return CreatedAtAction(nameof(GetById), new { id = group.Id }, ApiResponse<CredentialGroupDto>.Ok(MapToDto(group, 0, role, userId)));
    }

    [HttpPut("{id:guid}")]
    public async Task<ActionResult<ApiResponse<CredentialGroupDto>>> Update(Guid id, [FromBody] UpdateCredentialGroupRequest req)
    {
        var userId = GetUserId();
        var role = await access.GetRoleAsync(userId);
        var group = await access.VisibleGroups(userId).FirstOrDefaultAsync(cg => cg.Id == id);
        if (group == null) return NotFound(ApiResponse<CredentialGroupDto>.Fail("NOT_FOUND", "Credential group not found."));
        if (!VaultAccessService.CanManageContainer(role, group.OwnerId, userId, group.IsPrivate))
            return StatusCode(403, ApiResponse<CredentialGroupDto>.Fail("FORBIDDEN", "Only an Admin, or the Maintainer who created this group, can change it."));

        if (string.IsNullOrWhiteSpace(req.Name))
            return BadRequest(ApiResponse<CredentialGroupDto>.Fail("INVALID_NAME", "Name is required."));

        if (req.IsPrivate == true && !group.IsPrivate)
        {
            if (group.OwnerId != userId)
                return StatusCode(403, ApiResponse<CredentialGroupDto>.Fail("FORBIDDEN", "Only the person who created this group can make it private."));
            if (await db.Credentials.AnyAsync(c => c.CredentialGroupId == id && c.OwnerId != userId))
                return Conflict(ApiResponse<CredentialGroupDto>.Fail("GROUP_IN_USE",
                    "This group can't be private because it holds credentials that belong to other users."));
            // Going private also stops sharing the group; its owner can share it again on purpose.
            db.ShareRules.RemoveRange(await db.ShareRules.Where(r => r.CredentialGroupId == id).ToListAsync());
        }
        else if (req.IsPrivate == false && group.IsPrivate && !Roles.CanMaintain(role))
            return StatusCode(403, ApiResponse<CredentialGroupDto>.Fail("FORBIDDEN", "Only an Admin or Maintainer can make a group public."));

        group.IsPrivate = req.IsPrivate ?? group.IsPrivate;
        group.Name = req.Name.Trim();
        group.Icon = string.IsNullOrWhiteSpace(req.Icon) ? group.Icon : req.Icon;
        group.UpdatedAt = DateTime.UtcNow;
        await db.SaveChangesAsync();
        Response.Headers[CredentialsController.AccessRemovedHeader] = (await autoShare.SyncAsync()).ToString();
        await audit.LogAsync(userId, AuditActions.CredentialGroupUpdated, "CredentialGroup", id, AuditName(group), GetIp());

        var count = await access.Visible(userId).CountAsync(c => c.CredentialGroupId == id);
        return Ok(ApiResponse<CredentialGroupDto>.Ok(MapToDto(group, count, role, userId)));
    }

    [HttpDelete("{id:guid}")]
    public async Task<ActionResult<ApiResponse<string>>> Delete(Guid id)
    {
        var userId = GetUserId();
        var group = await access.VisibleGroups(userId).FirstOrDefaultAsync(cg => cg.Id == id);
        if (group == null) return NotFound(ApiResponse<string>.Fail("NOT_FOUND", "Credential group not found."));
        var role = await access.GetRoleAsync(userId);
        if (!VaultAccessService.CanManageContainer(role, group.OwnerId, userId, group.IsPrivate))
            return StatusCode(403, ApiResponse<string>.Fail("FORBIDDEN", "Only an Admin, or the Maintainer who created this group, can delete it."));

        // Same rule as folders: a maintainer may not un-group other people's credentials.
        if (role != Roles.Admin && await db.Credentials.AnyAsync(c => c.CredentialGroupId == id && c.OwnerId != userId))
            return Conflict(ApiResponse<string>.Fail("GROUP_IN_USE",
                "This group holds credentials that belong to other users. Ask an Admin to delete it."));

        await using var transaction = await db.Database.BeginTransactionAsync();

        // Unlink member credentials rather than deleting them (soft-deleted ones too: their foreign
        // key would otherwise block the delete)
        await db.Credentials.IgnoreQueryFilters()
            .Where(c => c.CredentialGroupId == id)
            .ExecuteUpdateAsync(s => s.SetProperty(c => c.CredentialGroupId, (Guid?)null));
        await db.ShareRules.Where(r => r.CredentialGroupId == id).ExecuteDeleteAsync();

        db.CredentialGroups.Remove(group);
        await db.SaveChangesAsync();
        await transaction.CommitAsync();
        Response.Headers[CredentialsController.AccessRemovedHeader] = (await autoShare.SyncAsync()).ToString();
        await audit.LogAsync(userId, AuditActions.CredentialGroupDeleted, "CredentialGroup", id, AuditName(group), GetIp());

        return Ok(ApiResponse<string>.Ok("Credential group deleted."));
    }

    // Admins read the audit log, so it must not reveal the name of a private group.
    private static string AuditName(CredentialGroup group) => group.IsPrivate ? "(private group)" : group.Name;

    private static CredentialGroupDto MapToDto(CredentialGroup cg, int credentialCount, string role, Guid userId) => new()
    {
        Id = cg.Id,
        Name = cg.Name,
        Icon = cg.Icon,
        GroupId = cg.GroupId,
        CredentialCount = credentialCount,
        CanManage = VaultAccessService.CanManageContainer(role, cg.OwnerId, userId, cg.IsPrivate),
        IsPrivate = cg.IsPrivate,
        IsOwner = cg.OwnerId == userId,
        CreatedAt = cg.CreatedAt,
        UpdatedAt = cg.UpdatedAt
    };

    private Guid GetUserId() =>
        Guid.Parse(User.FindFirst(ClaimTypes.NameIdentifier)?.Value
            ?? User.FindFirst("sub")!.Value);

    private string GetIp() => HttpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown";
}
