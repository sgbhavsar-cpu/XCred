using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using XCred.Core.Constants;
using XCred.Core.DTOs.Common;
using XCred.Core.DTOs.Sharing;
using XCred.Core.Entities;
using XCred.Core.Interfaces;
using XCred.Infrastructure.Data;
using XCred.Infrastructure.Services;

namespace XCred.Api.Controllers;

/// <summary>Sharing a whole folder or credential group. Anyone can share their own credentials in it
/// with a user; only an Admin can share it with a team, because that shows every member's.</summary>
[Authorize]
[ApiController]
[Route("api/share-rules")]
public class ShareRulesController(
    AppDbContext db, IAuditService audit, IEmailService email, VaultAccessService access, AutoShareService autoShare) : ControllerBase
{
    /// <summary>What the caller shares with users, and what is shared with teams they are in (for an
    /// Admin: with any team).</summary>
    [HttpGet]
    public async Task<ActionResult<ApiResponse<List<ShareRuleDto>>>> GetAll()
    {
        var userId = GetUserId();
        var isAdmin = await access.GetRoleAsync(userId) == Roles.Admin;
        var rules = await WithNames()
            .Where(r => (r.TeamId == null && r.SharedById == userId)
                || (r.TeamId != null && (isAdmin || r.Team!.Members.Any(m => m.UserId == userId))))
            .OrderBy(r => r.CreatedAt)
            .ToListAsync();
        return Ok(ApiResponse<List<ShareRuleDto>>.Ok(rules.Select(r => MapToDto(r, isAdmin)).ToList()));
    }

    /// <summary>Folders and groups shared with the caller: with them as a user, or with a team they
    /// are in. The name of a private one stays hidden, as it does everywhere else.</summary>
    [HttpGet("received")]
    public async Task<ActionResult<ApiResponse<List<ShareRuleDto>>>> GetReceived()
    {
        var userId = GetUserId();
        var now = DateTime.UtcNow;
        var rules = await WithNames()
            .Where(r => (r.ExpiresAt == null || r.ExpiresAt > now)
                && (r.SharedWithUserId == userId || (r.TeamId != null && r.Team!.Members.Any(m => m.UserId == userId))))
            .OrderBy(r => r.CreatedAt)
            .ToListAsync();
        return Ok(ApiResponse<List<ShareRuleDto>>.Ok(rules.Select(r =>
        {
            var dto = MapToDto(r, isAdmin: false);
            dto.CanManage = false;
            if (r.Folder?.IsPrivate == true || r.CredentialGroup?.IsPrivate == true) dto.Name = "(private)";
            return dto;
        }).ToList()));
    }

    /// <summary>Shares, or changes the end date when it is already shared with that user or team.</summary>
    [HttpPost]
    public async Task<ActionResult<ApiResponse<ShareRuleDto>>> Create([FromBody] CreateShareRuleRequest req)
    {
        var userId = GetUserId();
        var isAdmin = await access.GetRoleAsync(userId) == Roles.Admin;

        if (req.FolderId.HasValue == req.CredentialGroupId.HasValue || req.UserId.HasValue == req.TeamId.HasValue)
            return BadRequest(ApiResponse<ShareRuleDto>.Fail("INVALID_REQUEST", "Choose one folder or group, and one user or team."));
        if (req.TeamId.HasValue && !isAdmin)
            return StatusCode(403, ApiResponse<ShareRuleDto>.Fail("FORBIDDEN", "Only an Admin can share a folder or group with a team."));
        if (req.UserId == userId)
            return BadRequest(ApiResponse<ShareRuleDto>.Fail("INVALID_REQUEST", "Cannot share with yourself."));

        bool isPrivate;
        string what;
        if (req.FolderId.HasValue)
        {
            var folder = await access.VisibleFolders(userId).AsNoTracking().FirstOrDefaultAsync(f => f.Id == req.FolderId);
            if (folder == null) return NotFound(ApiResponse<ShareRuleDto>.Fail("NOT_FOUND", "Folder not found."));
            (isPrivate, what) = (folder.IsPrivate, "folder");
        }
        else
        {
            var group = await access.VisibleGroups(userId).AsNoTracking().FirstOrDefaultAsync(g => g.Id == req.CredentialGroupId);
            if (group == null) return NotFound(ApiResponse<ShareRuleDto>.Fail("NOT_FOUND", "Credential group not found."));
            (isPrivate, what) = (group.IsPrivate, "credential group");
        }

        if (req.TeamId.HasValue && isPrivate)
            return BadRequest(ApiResponse<ShareRuleDto>.Fail("PRIVATE_SCOPE", $"A private {what} can't be shared with a team. Make it public first."));
        if (req.TeamId.HasValue && !await db.Groups.AnyAsync(g => g.Id == req.TeamId))
            return NotFound(ApiResponse<ShareRuleDto>.Fail("TEAM_NOT_FOUND", "Team not found."));
        var recipient = req.UserId.HasValue
            ? await db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.Id == req.UserId && u.IsActive && u.IsApproved)
            : null;
        if (req.UserId.HasValue && recipient == null)
            return NotFound(ApiResponse<ShareRuleDto>.Fail("USER_NOT_FOUND", "User not found."));

        // A user rule belongs to its sharer; a team rule is the same whoever made it.
        var rule = await db.ShareRules.FirstOrDefaultAsync(r => r.FolderId == req.FolderId && r.CredentialGroupId == req.CredentialGroupId
            && r.SharedWithUserId == req.UserId && r.TeamId == req.TeamId && (r.TeamId != null || r.SharedById == userId));
        var isNew = rule == null;
        if (rule == null)
        {
            rule = new ShareRule
            {
                SharedById = userId, FolderId = req.FolderId, CredentialGroupId = req.CredentialGroupId,
                SharedWithUserId = req.UserId, TeamId = req.TeamId
            };
            db.ShareRules.Add(rule);
        }
        rule.ExpiresAt = req.ExpiresAt;
        await db.SaveChangesAsync();
        await autoShare.SyncAsync(); // a new end date also applies to what is already shared

        var saved = await WithNames().FirstAsync(r => r.Id == rule.Id);
        await audit.LogAsync(userId, AuditActions.FolderShared, "ShareRule", rule.Id, Describe(saved), GetIp());
        if (isNew && recipient != null)
        {
            var sharer = await db.Users.AsNoTracking().FirstAsync(u => u.Id == userId);
            await email.SendShareNotificationAsync(recipient.Email, recipient.Username, sharer.Username, what);
        }
        return Ok(ApiResponse<ShareRuleDto>.Ok(MapToDto(saved, isAdmin)));
    }

    [HttpDelete("{id:guid}")]
    public async Task<ActionResult<ApiResponse<ShareRuleRemovedDto>>> Remove(Guid id)
    {
        var userId = GetUserId();
        var isAdmin = await access.GetRoleAsync(userId) == Roles.Admin;
        var named = await WithNames().FirstOrDefaultAsync(r => r.Id == id);
        // Someone else's share with a user isn't listed for the caller, so it doesn't exist for them.
        if (named == null || (named.TeamId == null && named.SharedById != userId))
            return NotFound(ApiResponse<ShareRuleRemovedDto>.Fail("NOT_FOUND", "This is not shared any more."));
        if (named.TeamId != null && !isAdmin)
            return StatusCode(403, ApiResponse<ShareRuleRemovedDto>.Fail("FORBIDDEN", "Only an Admin can stop sharing with a team."));

        var result = await autoShare.RemoveRuleAsync(await db.ShareRules.FirstAsync(r => r.Id == id));
        await audit.LogAsync(userId, AuditActions.FolderUnshared, "ShareRule", id, Describe(named), GetIp());
        return Ok(ApiResponse<ShareRuleRemovedDto>.Ok(result));
    }

    private IQueryable<ShareRule> WithNames() => db.ShareRules.AsNoTracking()
        .Include(r => r.Folder).Include(r => r.CredentialGroup).Include(r => r.SharedBy)
        .Include(r => r.SharedWithUser).Include(r => r.Team);

    // Admins read the audit log, so it must not reveal the name of a private folder or group.
    private static string Describe(ShareRule r)
    {
        var what = r.Folder != null
            ? $"folder {(r.Folder.IsPrivate ? "(private)" : r.Folder.Name)}"
            : $"group {(r.CredentialGroup!.IsPrivate ? "(private)" : r.CredentialGroup.Name)}";
        return $"{what} with {(r.Team != null ? $"team {r.Team.Name}" : r.SharedWithUser!.Username)}";
    }

    private static ShareRuleDto MapToDto(ShareRule r, bool isAdmin) => new()
    {
        Id = r.Id,
        FolderId = r.FolderId,
        CredentialGroupId = r.CredentialGroupId,
        Name = r.Folder?.Name ?? r.CredentialGroup?.Name ?? string.Empty,
        UserId = r.SharedWithUserId,
        Username = r.SharedWithUser?.Username,
        TeamId = r.TeamId,
        TeamName = r.Team?.Name,
        SharedByUsername = r.SharedBy.Username,
        ExpiresAt = r.ExpiresAt,
        CreatedAt = r.CreatedAt,
        CanManage = r.TeamId == null || isAdmin
    };

    private Guid GetUserId() =>
        Guid.Parse(User.FindFirst(ClaimTypes.NameIdentifier)?.Value
            ?? User.FindFirst("sub")!.Value);

    private string GetIp() => HttpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown";
}
