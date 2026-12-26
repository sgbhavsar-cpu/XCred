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

[Authorize]
[ApiController]
[Route("api/shares")]
public class SharesController(AppDbContext db, IAuditService audit, IEmailService email, VaultAccessService access, AutoShareService autoShare) : ControllerBase
{
    [HttpGet("shared-with-me")]
    public async Task<ActionResult<ApiResponse<IEnumerable<SharedCredentialDto>>>> GetSharedWithMe()
    {
        var userId = GetUserId();
        var myGroupIds = await db.GroupMembers
            .Where(gm => gm.UserId == userId)
            .Select(gm => gm.GroupId)
            .ToListAsync();

        var shares = await db.SharedCredentials
            .AsNoTracking()
            .Include(s => s.SharedBy)
            .Include(s => s.SharedWithUser)
            .Include(s => s.SharedWithGroup)
            .Include(s => s.Credential)
            .Where(s => !s.IsRevoked
                && (s.ExpiresAt == null || s.ExpiresAt > DateTime.UtcNow)
                && (s.SharedWithUserId == userId || (s.SharedWithGroupId != null && myGroupIds.Contains(s.SharedWithGroupId.Value))))
            .ToListAsync();

        // The same credential can reach someone both by hand and automatically: list it once.
        var once = shares.GroupBy(s => s.CredentialId)
            .Select(g => g.OrderBy(s => s.DataIv != s.Credential.DataIv).ThenBy(s => s.IsAutomatic).First());
        return Ok(ApiResponse<IEnumerable<SharedCredentialDto>>.Ok(once.Select(MapToDto)));
    }

    [HttpGet("shared-by-me")]
    public async Task<ActionResult<ApiResponse<IEnumerable<SharedCredentialDto>>>> GetSharedByMe()
    {
        var userId = GetUserId();
        var shares = await db.SharedCredentials
            .AsNoTracking()
            .Include(s => s.SharedBy)
            .Include(s => s.SharedWithUser)
            .Include(s => s.SharedWithGroup)
            .Include(s => s.Credential)
            // Includes shares an admin made of this user's credentials: the owner must be able to
            // see and stop everyone's access to what they own.
            .Where(s => (s.SharedById == userId || s.Credential.OwnerId == userId) && !s.IsRevoked)
            .ToListAsync();

        var grants = shares.Any(s => s.IsAutomatic) ? await autoShare.GrantsAsync() : [];
        return Ok(ApiResponse<IEnumerable<SharedCredentialDto>>.Ok(shares.Select(s =>
        {
            var dto = MapToDto(s);
            if (s.IsAutomatic) dto.Via = grants.GetValueOrDefault((s.CredentialId, s.SharedWithUserId!.Value))?.Via;
            return dto;
        })));
    }

    /// <summary>The caller's credentials that a shared folder, group or team should give people access
    /// to, but whose keys the caller's app has not wrapped for them yet.</summary>
    [HttpGet("automatic/pending")]
    public async Task<ActionResult<ApiResponse<List<PendingShareDto>>>> GetPending() =>
        Ok(ApiResponse<List<PendingShareDto>>.Ok(await autoShare.PendingAsync(GetUserId())));

    /// <summary>The keys the caller's app wrapped for the people listed by <see cref="GetPending"/>.</summary>
    [HttpPost("automatic")]
    public async Task<ActionResult<ApiResponse<int>>> Complete([FromBody] CompleteSharesRequest req)
    {
        var userId = GetUserId();
        var stored = await autoShare.CompleteAsync(userId, req.Items);
        if (stored.Count > 0)
            await audit.LogAsync(userId, AuditActions.SharedAutomatically, "SharedCredential", null,
                $"{stored.Select(s => s.CredentialId).Distinct().Count()} credential(s) with {stored.Select(s => s.UserId).Distinct().Count()} user(s)", GetIp());
        return Ok(ApiResponse<int>.Ok(stored.Count));
    }

    [HttpPost("credential/{credentialId:guid}")]
    public async Task<ActionResult<ApiResponse<SharedCredentialDto>>> Share(Guid credentialId, [FromBody] ShareCredentialRequest req)
    {
        var userId = GetUserId();
        var cred = await access.Manageable(userId, await access.GetRoleAsync(userId))
            .FirstOrDefaultAsync(c => c.Id == credentialId);
        if (cred == null) return NotFound(ApiResponse<SharedCredentialDto>.Fail("NOT_FOUND", "Credential not found."));

        if (req.SharedWithUserId == null && req.SharedWithGroupId == null)
            return BadRequest(ApiResponse<SharedCredentialDto>.Fail("INVALID_REQUEST", "Must specify a user or group to share with."));

        if (req.SharedWithUserId == userId)
            return BadRequest(ApiResponse<SharedCredentialDto>.Fail("INVALID_REQUEST", "Cannot share with yourself."));

        if (req.SharedWithUserId == cred.OwnerId)
            return BadRequest(ApiResponse<SharedCredentialDto>.Fail("INVALID_REQUEST", "That user already owns this credential."));

        if (req.SharedWithUserId.HasValue && !await db.Users.AnyAsync(u => u.Id == req.SharedWithUserId && u.IsActive))
            return NotFound(ApiResponse<SharedCredentialDto>.Fail("USER_NOT_FOUND", "User not found."));

        if (req.SharedWithGroupId.HasValue && !await db.Groups.AnyAsync(g => g.Id == req.SharedWithGroupId))
            return NotFound(ApiResponse<SharedCredentialDto>.Fail("GROUP_NOT_FOUND", "Group not found."));

        // Re-sharing with someone who already has a live share of this credential refreshes that share
        // (new key wrap/data, expiry, flag) instead of stacking a duplicate row — which also makes
        // folder/group-wide shares safe to repeat.
        if (req.SharedWithUserId.HasValue)
        {
            var existing = await db.SharedCredentials
                .Include(s => s.SharedBy).Include(s => s.SharedWithUser).Include(s => s.SharedWithGroup).Include(s => s.Credential)
                .FirstOrDefaultAsync(s => s.CredentialId == credentialId
                    && s.SharedWithUserId == req.SharedWithUserId && !s.IsRevoked && !s.IsAutomatic);
            if (existing != null)
            {
                existing.EncryptedData = req.EncryptedData;
                existing.DataIv = req.DataIv;
                existing.EncryptedCredentialKey = req.EncryptedCredentialKey;
                existing.ExpiresAt = req.ExpiresAt;
                existing.UntilChanged = req.UntilChanged;
                await db.SaveChangesAsync();
                await audit.LogAsync(userId, AuditActions.ShareUpdated, "SharedCredential", existing.Id, $"{credentialId}", GetIp());
                return Ok(ApiResponse<SharedCredentialDto>.Ok(MapToDto(existing)));
            }
        }

        var share = new SharedCredential
        {
            CredentialId = credentialId,
            SharedById = userId,
            SharedWithUserId = req.SharedWithUserId,
            SharedWithGroupId = req.SharedWithGroupId,
            Permission = "Read",
            EncryptedData = req.EncryptedData,
            DataIv = req.DataIv,
            EncryptedCredentialKey = req.EncryptedCredentialKey,
            ExpiresAt = req.ExpiresAt,
            UntilChanged = req.UntilChanged
        };

        db.SharedCredentials.Add(share);
        await db.SaveChangesAsync();
        await audit.LogAsync(userId, AuditActions.ShareCreated, "SharedCredential", share.Id, $"{credentialId}", GetIp());

        // Email notification to recipient
        if (req.SharedWithUserId.HasValue)
        {
            var recipient = await db.Users.FindAsync(req.SharedWithUserId.Value);
            var sharer = await db.Users.FindAsync(userId);
            if (recipient != null && sharer != null)
                await email.SendShareNotificationAsync(recipient.Email, recipient.Username, sharer.Username, cred.Type);
        }

        var created = await db.SharedCredentials
            .Include(s => s.SharedBy).Include(s => s.SharedWithUser).Include(s => s.SharedWithGroup).Include(s => s.Credential)
            .FirstAsync(s => s.Id == share.Id);

        return CreatedAtAction(nameof(GetSharedByMe), ApiResponse<SharedCredentialDto>.Ok(MapToDto(created)));
    }

    [HttpPatch("{id:guid}")]
    public async Task<ActionResult<ApiResponse<SharedCredentialDto>>> Update(Guid id, [FromBody] UpdateShareRequest req)
    {
        var userId = GetUserId();
        var share = await db.SharedCredentials
            .Include(s => s.SharedBy).Include(s => s.SharedWithUser).Include(s => s.SharedWithGroup).Include(s => s.Credential)
            .FirstOrDefaultAsync(s => s.Id == id);

        if (share == null) return NotFound(ApiResponse<SharedCredentialDto>.Fail("NOT_FOUND", "Share not found."));
        if (share.Credential.OwnerId != userId && !User.IsInRole(Roles.Admin)) return Forbid();
        if (share.IsAutomatic) return Conflict(ApiResponse<SharedCredentialDto>.Fail("AUTOMATIC_SHARE", AutomaticMessage));
        if (share.IsRevoked) return BadRequest(ApiResponse<SharedCredentialDto>.Fail("REVOKED", "This share has already been stopped."));

        share.ExpiresAt = req.ExpiresAt;
        share.UntilChanged = req.UntilChanged;
        await db.SaveChangesAsync();
        await audit.LogAsync(userId, AuditActions.ShareUpdated, "SharedCredential", id, null, GetIp());

        return Ok(ApiResponse<SharedCredentialDto>.Ok(MapToDto(share)));
    }

    [HttpDelete("{id:guid}")]
    public async Task<ActionResult<ApiResponse<string>>> Revoke(Guid id)
    {
        var userId = GetUserId();
        var share = await db.SharedCredentials
            .Include(s => s.Credential)
            .Include(s => s.SharedWithUser)
            .FirstOrDefaultAsync(s => s.Id == id);

        if (share == null) return NotFound();

        // Only the credential owner or an admin can revoke
        if (share.Credential.OwnerId != userId && !User.IsInRole(Roles.Admin))
            return Forbid();
        if (share.IsAutomatic) return Conflict(ApiResponse<string>.Fail("AUTOMATIC_SHARE", AutomaticMessage));

        share.IsRevoked = true;
        share.RevokedAt = DateTime.UtcNow;
        await db.SaveChangesAsync();
        await audit.LogAsync(userId, AuditActions.ShareRevoked, "SharedCredential", id, null, GetIp());

        if (share.SharedWithUser != null)
            await email.SendShareRevokedAsync(share.SharedWithUser.Email, share.SharedWithUser.Username, share.Credential.Type);

        return Ok(ApiResponse<string>.Ok("Share revoked."));
    }

    private const string AutomaticMessage =
        "This access comes from a shared folder, group or team. Stop sharing that, or move the credential out of it.";

    private static SharedCredentialDto MapToDto(SharedCredential s) => new()
    {
        Id = s.Id,
        CredentialId = s.CredentialId,
        EncryptedData = s.EncryptedData,
        DataIv = s.DataIv,
        EncryptedCredentialKey = s.EncryptedCredentialKey,
        CredentialType = s.Credential?.Type ?? string.Empty,
        SharedByUsername = s.SharedBy?.Username ?? string.Empty,
        SharedWithUserId = s.SharedWithUserId,
        SharedWithUsername = s.SharedWithUser?.Username,
        SharedWithGroupId = s.SharedWithGroupId,
        SharedWithGroupName = s.SharedWithGroup?.Name,
        ExpiresAt = s.ExpiresAt,
        UntilChanged = s.UntilChanged,
        CreatedAt = s.CreatedAt,
        IsRevoked = s.IsRevoked,
        IsAutomatic = s.IsAutomatic
    };

    private Guid GetUserId() =>
        Guid.Parse(User.FindFirst(ClaimTypes.NameIdentifier)?.Value
            ?? User.FindFirst("sub")!.Value);

    private string GetIp() => HttpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown";
}
