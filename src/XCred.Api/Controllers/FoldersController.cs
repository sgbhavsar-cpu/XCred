using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using XCred.Core.Constants;
using XCred.Core.DTOs.Common;
using XCred.Core.DTOs.Folders;
using XCred.Core.Entities;
using XCred.Infrastructure.Data;
using XCred.Infrastructure.Services;

namespace XCred.Api.Controllers;

/// <summary>Folders form one tree common to the whole organisation: everyone sees all of them (except
/// other people's private ones), but only the credentials they own or that are shared with them. See VaultAccessService for who may
/// create and manage folders.</summary>
[Authorize]
[ApiController]
[Route("api/folders")]
public class FoldersController(AppDbContext db, VaultAccessService access, AutoShareService autoShare) : ControllerBase
{
    [HttpGet]
    public async Task<ActionResult<ApiResponse<IEnumerable<FolderDto>>>> GetAll()
    {
        var userId = GetUserId();
        var role = await access.GetRoleAsync(userId);

        var credCounts = await access.Visible(userId)
            .Where(c => c.FolderId.HasValue)
            .GroupBy(c => c.FolderId!.Value)
            .Select(g => new { FolderId = g.Key, Count = g.Count() })
            .ToDictionaryAsync(x => x.FolderId, x => x.Count);

        var all = await access.VisibleFolders(userId).AsNoTracking().ToListAsync();

        var roots = all
            .Where(f => f.ParentFolderId == null)
            .OrderBy(f => f.SortOrder).ThenBy(f => f.Name)
            .ToList();

        return Ok(ApiResponse<IEnumerable<FolderDto>>.Ok(roots.Select(f => MapToDto(f, all, credCounts, role, userId))));
    }

    [HttpPost]
    public async Task<ActionResult<ApiResponse<FolderDto>>> Create([FromBody] CreateFolderRequest req)
    {
        var userId = GetUserId();
        var role = await access.GetRoleAsync(userId);

        if (!Roles.CanMaintain(role))
            return StatusCode(403, ApiResponse<FolderDto>.Fail("FORBIDDEN", "Only an Admin or Maintainer can create folders."));

        if (string.IsNullOrWhiteSpace(req.Name))
            return BadRequest(ApiResponse<FolderDto>.Fail("INVALID_NAME", "Name is required."));

        var parent = req.ParentFolderId.HasValue
            ? await access.VisibleFolders(userId).FirstOrDefaultAsync(f => f.Id == req.ParentFolderId)
            : null;
        if (req.ParentFolderId.HasValue && parent == null)
            return BadRequest(ApiResponse<FolderDto>.Fail("INVALID_PARENT", "Parent folder not found."));

        var folder = new Folder
        {
            Name = req.Name.Trim(),
            OwnerId = userId,
            ParentFolderId = req.ParentFolderId,
            GroupId = req.GroupId,
            IsPrivate = req.IsPrivate || parent?.IsPrivate == true
        };

        db.Folders.Add(folder);
        await db.SaveChangesAsync();
        return CreatedAtAction(nameof(GetAll), ApiResponse<FolderDto>.Ok(MapToDto(folder, [], [], role, userId)));
    }

    [HttpPut("{id:guid}")]
    public async Task<ActionResult<ApiResponse<FolderDto>>> Update(Guid id, [FromBody] UpdateFolderRequest req)
    {
        var userId = GetUserId();
        var role = await access.GetRoleAsync(userId);
        var folder = await access.VisibleFolders(userId).FirstOrDefaultAsync(f => f.Id == id);
        if (folder == null) return NotFound(ApiResponse<FolderDto>.Fail("NOT_FOUND", "Folder not found."));
        if (!VaultAccessService.CanManageContainer(role, folder.OwnerId, userId, folder.IsPrivate))
            return StatusCode(403, ApiResponse<FolderDto>.Fail("FORBIDDEN", "Only an Admin, or the Maintainer who created this folder, can change it."));

        if (string.IsNullOrWhiteSpace(req.Name))
            return BadRequest(ApiResponse<FolderDto>.Fail("INVALID_NAME", "Name is required."));

        Folder? newParent = null;
        if (req.ParentFolderId.HasValue)
        {
            if (req.ParentFolderId.Value == id)
                return BadRequest(ApiResponse<FolderDto>.Fail("INVALID_PARENT", "A folder cannot be its own parent."));

            newParent = await access.VisibleFolders(userId).FirstOrDefaultAsync(f => f.Id == req.ParentFolderId);
            if (newParent == null)
                return BadRequest(ApiResponse<FolderDto>.Fail("INVALID_PARENT", "Parent folder not found."));

            // Walk up from the proposed parent toward the root; if this folder itself turns up
            // anywhere in that chain, the move would make it its own descendant (a cycle) —
            // e.g. dragging a folder onto one of its own children. The client also guards
            // against this before calling, but the server is the real source of truth.
            var allFolders = await db.Folders.AsNoTracking().ToListAsync();
            var byId = allFolders.ToDictionary(f => f.Id);
            var visited = new HashSet<Guid>();
            var cursor = (Folder?)newParent;
            while (cursor != null)
            {
                if (cursor.Id == id)
                    return BadRequest(ApiResponse<FolderDto>.Fail("INVALID_PARENT", "Cannot move a folder into its own subtree."));
                if (!visited.Add(cursor.Id)) break; // defensive: bail out if data already had a cycle
                cursor = cursor.ParentFolderId.HasValue && byId.TryGetValue(cursor.ParentFolderId.Value, out var p) ? p : null;
            }
        }

        // Anything inside a private folder is private; otherwise it is whatever was asked for.
        var parentIsPrivate = newParent?.IsPrivate == true;
        if (parentIsPrivate && req.IsPrivate == false)
            return BadRequest(ApiResponse<FolderDto>.Fail("PARENT_IS_PRIVATE",
                "This folder is inside a private folder, so it is private too. Move it out to make it public."));

        var makePrivate = parentIsPrivate || (req.IsPrivate ?? folder.IsPrivate);
        if (makePrivate)
        {
            if (folder.OwnerId != userId)
                return StatusCode(403, ApiResponse<FolderDto>.Fail("FORBIDDEN", "Only the person who created this folder can make it private."));

            // Hiding a folder hides its whole subtree, so nothing in there may belong to anyone else.
            var subtree = AutoShareService.Subtree(folder, await db.Folders.ToListAsync());
            var subtreeIds = subtree.Select(f => f.Id).ToList();
            if (subtree.Any(f => f.OwnerId != userId)
                || await db.Credentials.AnyAsync(c => c.FolderId.HasValue && subtreeIds.Contains(c.FolderId.Value) && c.OwnerId != userId))
                return Conflict(ApiResponse<FolderDto>.Fail("FOLDER_IN_USE",
                    "This folder can't be private because it holds folders or credentials that belong to other users."));

            // Going private also stops sharing the folder; its owner can share it again on purpose.
            var nowPrivate = subtree.Where(f => !f.IsPrivate).Select(f => f.Id).ToList();
            db.ShareRules.RemoveRange(await db.ShareRules
                .Where(r => r.FolderId.HasValue && nowPrivate.Contains(r.FolderId.Value)).ToListAsync());

            foreach (var f in subtree) f.IsPrivate = true;
        }
        else if (folder.IsPrivate)
        {
            if (!Roles.CanMaintain(role))
                return StatusCode(403, ApiResponse<FolderDto>.Fail("FORBIDDEN", "Only an Admin or Maintainer can make a folder public."));
            // Its subfolders stay private until their owner publishes them too.
            folder.IsPrivate = false;
        }

        folder.Name = req.Name.Trim();
        folder.ParentFolderId = req.ParentFolderId;
        folder.SortOrder = req.SortOrder;
        if (await autoShare.SaveMoveAsync(userId, role) is not { } accessRemoved)
            return Conflict(ApiResponse<FolderDto>.Fail("EXPOSES_OTHERS", AutoShareService.ExposesOthersMessage));
        Response.Headers[CredentialsController.AccessRemovedHeader] = accessRemoved.ToString();

        return Ok(ApiResponse<FolderDto>.Ok(MapToDto(folder, [], [], role, userId)));
    }

    [HttpDelete("{id:guid}")]
    public async Task<ActionResult<ApiResponse<string>>> Delete(Guid id)
    {
        var userId = GetUserId();
        var role = await access.GetRoleAsync(userId);
        var folder = await access.VisibleFolders(userId).FirstOrDefaultAsync(f => f.Id == id);
        if (folder == null) return NotFound(ApiResponse<string>.Fail("NOT_FOUND", "Folder not found."));
        if (!VaultAccessService.CanManageContainer(role, folder.OwnerId, userId, folder.IsPrivate))
            return StatusCode(403, ApiResponse<string>.Fail("FORBIDDEN", "Only an Admin, or the Maintainer who created this folder, can delete it."));

        // Deleting un-files whatever is inside, so a maintainer may not do that to other people's
        // credentials (which they might not even be able to see).
        if (role != Roles.Admin && await db.Credentials.AnyAsync(c => c.FolderId == id && c.OwnerId != userId))
            return Conflict(ApiResponse<string>.Fail("FOLDER_IN_USE",
                "This folder holds credentials that belong to other users. Ask an Admin to delete it."));

        await using var transaction = await db.Database.BeginTransactionAsync();

        // Move credentials out of the deleted folder — including soft-deleted ones, whose foreign key
        // would otherwise block the delete — and hand its subfolders to its parent.
        await db.Credentials.IgnoreQueryFilters()
            .Where(c => c.FolderId == id)
            .ExecuteUpdateAsync(s => s.SetProperty(c => c.FolderId, (Guid?)null));
        await db.Folders
            .Where(f => f.ParentFolderId == id)
            .ExecuteUpdateAsync(s => s.SetProperty(f => f.ParentFolderId, folder.ParentFolderId));
        await db.ShareRules.Where(r => r.FolderId == id).ExecuteDeleteAsync();

        db.Folders.Remove(folder);
        await db.SaveChangesAsync();
        await transaction.CommitAsync();
        Response.Headers[CredentialsController.AccessRemovedHeader] = (await autoShare.SyncAsync()).ToString();
        return Ok(ApiResponse<string>.Ok("Folder deleted."));
    }

    private static FolderDto MapToDto(Folder f, List<Folder> all, Dictionary<Guid, int> credCounts, string role, Guid userId) => new()
    {
        Id = f.Id,
        Name = f.Name,
        ParentFolderId = f.ParentFolderId,
        GroupId = f.GroupId,
        SortOrder = f.SortOrder,
        CreatedAt = f.CreatedAt,
        CredentialCount = credCounts.GetValueOrDefault(f.Id),
        CanManage = VaultAccessService.CanManageContainer(role, f.OwnerId, userId, f.IsPrivate),
        IsPrivate = f.IsPrivate,
        IsOwner = f.OwnerId == userId,
        Children = all.Where(c => c.ParentFolderId == f.Id)
            .OrderBy(c => c.SortOrder).ThenBy(c => c.Name)
            .Select(c => MapToDto(c, all, credCounts, role, userId)).ToList()
    };

    private Guid GetUserId() =>
        Guid.Parse(User.FindFirst(ClaimTypes.NameIdentifier)?.Value
            ?? User.FindFirst("sub")!.Value);
}
