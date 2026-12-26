using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using XCred.Core.Constants;
using XCred.Core.DTOs.Common;
using XCred.Core.DTOs.Groups;
using XCred.Core.Entities;
using XCred.Core.Interfaces;
using XCred.Infrastructure.Data;
using XCred.Infrastructure.Services;

namespace XCred.Api.Controllers;

[Authorize]
[ApiController]
[Route("api/groups")]
public class GroupsController(AppDbContext db, IAuditService audit, VaultAccessService access, AutoShareService autoShare) : ControllerBase
{
    [HttpGet]
    public async Task<ActionResult<ApiResponse<IEnumerable<GroupDto>>>> GetAll()
    {
        var userId = GetUserId();
        // An Admin decides what teams share, so they see every team, also those they aren't in.
        var isAdmin = await IsAdminAsync(userId);
        var groups = await db.Groups
            .AsNoTracking()
            .Include(g => g.Members).ThenInclude(m => m.User)
            .Where(g => isAdmin || g.Members.Any(m => m.UserId == userId))
            .OrderBy(g => g.Name)
            .ToListAsync();

        var now = DateTime.UtcNow;
        var withRules = await db.ShareRules
            .Where(r => r.TeamId != null && (r.ExpiresAt == null || r.ExpiresAt > now))
            .Select(r => r.TeamId!.Value).Distinct().ToListAsync();
        return Ok(ApiResponse<IEnumerable<GroupDto>>.Ok(groups.Select(g =>
            MapToDto(g, userId, isAdmin, g.SharesEverything || withRules.Contains(g.Id)))));
    }

    [HttpGet("{id:guid}")]
    public async Task<ActionResult<ApiResponse<GroupDto>>> GetById(Guid id)
    {
        var userId = GetUserId();
        var group = await db.Groups
            .AsNoTracking()
            .Include(g => g.Members).ThenInclude(m => m.User)
            .FirstOrDefaultAsync(g => g.Id == id);

        if (group == null) return NotFound(ApiResponse<GroupDto>.Fail("NOT_FOUND", "Group not found."));
        var isAdmin = await IsAdminAsync(userId);
        if (!isAdmin && !group.Members.Any(m => m.UserId == userId))
            return Forbid();

        return Ok(ApiResponse<GroupDto>.Ok(MapToDto(group, userId, isAdmin, await autoShare.TeamSharesAsync(id))));
    }

    [HttpPost]
    public async Task<ActionResult<ApiResponse<GroupDto>>> Create([FromBody] CreateGroupRequest req)
    {
        var userId = GetUserId();
        var group = new Group
        {
            Name = req.Name.Trim(),
            Description = req.Description,
            CreatedById = userId
        };

        group.Members.Add(new GroupMember { UserId = userId, Role = "Admin" });

        foreach (var memberId in req.MemberIds.Where(id => id != userId))
        {
            if (await db.Users.AnyAsync(u => u.Id == memberId && u.IsActive && u.IsApproved))
                group.Members.Add(new GroupMember { UserId = memberId, Role = "Member" });
        }

        db.Groups.Add(group);
        await db.SaveChangesAsync();
        await audit.LogAsync(userId, AuditActions.GroupCreated, "Group", group.Id, req.Name, GetIp());

        var created = await db.Groups
            .Include(g => g.Members).ThenInclude(m => m.User)
            .FirstAsync(g => g.Id == group.Id);

        return CreatedAtAction(nameof(GetById), new { id = group.Id }, ApiResponse<GroupDto>.Ok(MapToDto(created, userId, await IsAdminAsync(userId), false)));
    }

    /// <summary>Turns "members share all non-private credentials" on or off for a team.</summary>
    [HttpPut("{id:guid}/sharing")]
    public async Task<ActionResult<ApiResponse<int>>> SetSharing(Guid id, [FromBody] TeamSharingRequest req)
    {
        var userId = GetUserId();
        if (!await IsAdminAsync(userId))
            return StatusCode(403, ApiResponse<int>.Fail("FORBIDDEN", "Only an Admin can change what a team shares."));
        var group = await db.Groups.FirstOrDefaultAsync(g => g.Id == id);
        if (group == null) return NotFound(ApiResponse<int>.Fail("NOT_FOUND", "Team not found."));

        group.SharesEverything = req.SharesEverything;
        await db.SaveChangesAsync();
        var removed = await autoShare.SyncAsync();
        await audit.LogAsync(userId, AuditActions.TeamSharingChanged, "Group", id,
            $"{group.Name}: members {(req.SharesEverything ? "now share" : "no longer share")} all non-private credentials", GetIp());
        return Ok(ApiResponse<int>.Ok(removed));
    }

    [HttpPost("{id:guid}/members/{memberId:guid}")]
    public async Task<ActionResult<ApiResponse<string>>> AddMember(Guid id, Guid memberId)
    {
        var userId = GetUserId();
        var myMembership = await db.GroupMembers.FirstOrDefaultAsync(gm => gm.GroupId == id && gm.UserId == userId);
        if (myMembership?.Role != "Admin" && !User.IsInRole(Roles.Admin))
            return Forbid();

        if (!await IsAdminAsync(userId) && await autoShare.TeamSharesAsync(id))
            return StatusCode(403, ApiResponse<string>.Fail("TEAM_SHARES",
                "This team shares credentials, so only an Admin can add members."));

        if (await db.GroupMembers.AnyAsync(gm => gm.GroupId == id && gm.UserId == memberId))
            return Conflict(ApiResponse<string>.Fail("ALREADY_MEMBER", "User is already a member."));

        if (!await db.Users.AnyAsync(u => u.Id == memberId && u.IsActive && u.IsApproved))
            return NotFound(ApiResponse<string>.Fail("USER_NOT_FOUND", "User not found."));

        db.GroupMembers.Add(new GroupMember { GroupId = id, UserId = memberId, Role = "Member" });
        await db.SaveChangesAsync();
        await audit.LogAsync(userId, AuditActions.GroupMemberAdded, "Group", id, memberId.ToString(), GetIp());

        return Ok(ApiResponse<string>.Ok("Member added."));
    }

    [HttpDelete("{id:guid}/members/{memberId:guid}")]
    public async Task<ActionResult<ApiResponse<string>>> RemoveMember(Guid id, Guid memberId)
    {
        var userId = GetUserId();
        var myMembership = await db.GroupMembers.FirstOrDefaultAsync(gm => gm.GroupId == id && gm.UserId == userId);
        if (myMembership?.Role != "Admin" && !User.IsInRole(Roles.Admin) && memberId != userId)
            return Forbid();

        var member = await db.GroupMembers.FirstOrDefaultAsync(gm => gm.GroupId == id && gm.UserId == memberId);
        if (member == null) return NotFound();

        db.GroupMembers.Remove(member);
        await db.SaveChangesAsync();
        await autoShare.SyncAsync();
        await audit.LogAsync(userId, AuditActions.GroupMemberRemoved, "Group", id, memberId.ToString(), GetIp());

        return Ok(ApiResponse<string>.Ok("Member removed."));
    }

    [HttpDelete("{id:guid}")]
    [Authorize(Roles = Roles.Admin)]
    public async Task<ActionResult<ApiResponse<string>>> Delete(Guid id)
    {
        var userId = GetUserId();
        var group = await db.Groups.FirstOrDefaultAsync(g => g.Id == id);
        if (group == null) return NotFound();

        db.ShareRules.RemoveRange(await db.ShareRules.Where(r => r.TeamId == id).ToListAsync());
        db.Groups.Remove(group);
        await db.SaveChangesAsync();
        await autoShare.SyncAsync();
        await audit.LogAsync(userId, AuditActions.GroupDeleted, "Group", id, group.Name, GetIp());
        return Ok(ApiResponse<string>.Ok("Group deleted."));
    }

    private async Task<bool> IsAdminAsync(Guid userId) => await access.GetRoleAsync(userId) == Roles.Admin;

    private static GroupDto MapToDto(Group g, Guid currentUserId, bool isAdmin, bool sharesAnything) => new()
    {
        Id = g.Id,
        Name = g.Name,
        Description = g.Description,
        MemberCount = g.Members.Count,
        MyRole = g.Members.FirstOrDefault(m => m.UserId == currentUserId)?.Role ?? string.Empty,
        SharesEverything = g.SharesEverything,
        CanAddMembers = isAdmin
            || (!sharesAnything && g.Members.Any(m => m.UserId == currentUserId && m.Role == "Admin")),
        CreatedAt = g.CreatedAt,
        Members = g.Members.Select(m => new GroupMemberDto
        {
            UserId = m.UserId,
            Username = m.User.Username,
            Email = m.User.Email,
            Role = m.Role,
            JoinedAt = m.JoinedAt
        }).ToList()
    };

    private Guid GetUserId() =>
        Guid.Parse(User.FindFirst(ClaimTypes.NameIdentifier)?.Value
            ?? User.FindFirst("sub")!.Value);

    private string GetIp() => HttpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown";
}
