using System.Linq.Expressions;
using Microsoft.EntityFrameworkCore;
using XCred.Core.Constants;
using XCred.Core.DTOs.Credentials;
using XCred.Core.Entities;
using XCred.Infrastructure.Data;

namespace XCred.Infrastructure.Services;

/// <summary>
/// The single place that decides who may see, edit or manage a credential or a common
/// folder/group.
///
/// "In sync" matters because of the zero-knowledge design: a recipient holds the credential's AES
/// key wrapped for them. If the owner's client re-keyed the credential after sharing, the
/// recipient's key is stale, and letting them write would store data the owner cannot decrypt.
/// The server can't compare keys, but a share whose IV equals the credential's IV carries the same
/// ciphertext and therefore the same key — so only such shares ever grant write access.
/// </summary>
public class VaultAccessService(AppDbContext db)
{
    /// <summary>Read from the database, not the JWT, so a role change applies immediately.</summary>
    public async Task<string> GetRoleAsync(Guid userId) =>
        Roles.Normalize(await db.Users.Where(u => u.Id == userId).Select(u => u.Role).FirstOrDefaultAsync());

    /// <summary>Live user-to-user shares addressed to this user.</summary>
    public IQueryable<SharedCredential> ActiveSharesFor(Guid userId)
    {
        var now = DateTime.UtcNow;
        return db.SharedCredentials.Where(s => s.SharedWithUserId == userId && !s.IsRevoked
            && (s.ExpiresAt == null || s.ExpiresAt > now));
    }

    /// <summary>Credentials the user owns or that are currently shared with them.</summary>
    public IQueryable<Credential> Visible(Guid userId)
    {
        var shared = ActiveSharesFor(userId).Select(s => s.CredentialId);
        return db.Credentials.Where(c => c.OwnerId == userId || shared.Contains(c.Id));
    }

    /// <summary>Credentials whose content the user may change (own, or shared + Maintainer/Admin).</summary>
    public IQueryable<Credential> Editable(Guid userId, string role) =>
        Roles.CanMaintain(role) ? OwnedOrInSync(userId) : Owned(userId);

    /// <summary>Credentials the user may delete or share onwards (own, or shared + Admin).</summary>
    public IQueryable<Credential> Manageable(Guid userId, string role) =>
        role == Roles.Admin ? OwnedOrInSync(userId) : Owned(userId);

    /// <summary>Folders the user may know about: the common ones plus their own private ones.
    /// Every folder lookup by id must start here, so someone else's private folder is simply
    /// "not found" — for admins too.</summary>
    public IQueryable<Folder> VisibleFolders(Guid userId) =>
        db.Folders.Where(f => !f.IsPrivate || f.OwnerId == userId);

    /// <summary>Same as <see cref="VisibleFolders"/>, for credential groups.</summary>
    public IQueryable<CredentialGroup> VisibleGroups(Guid userId) =>
        db.CredentialGroups.Where(g => !g.IsPrivate || g.OwnerId == userId);

    /// <summary>Among folders/groups the user can see: an admin manages all, a maintainer those they
    /// created. A private one is managed by its creator whatever their role, since after a demotion
    /// nobody else could.</summary>
    public static bool CanManageContainer(string role, Guid? createdById, Guid userId, bool isPrivate) =>
        role == Roles.Admin || (createdById == userId && (isPrivate || role == Roles.Maintainer));

    /// <summary>Credentials shared with the user, carrying the ciphertext and wrapped key from
    /// <em>their</em> share. The owner's tags are personal, so they are not included.</summary>
    public async Task<List<CredentialDto>> GetSharedAsync(
        Guid userId, string role, Expression<Func<SharedCredential, bool>>? filter = null)
    {
        var shares = ActiveSharesFor(userId).AsNoTracking()
            .Where(s => s.Credential.OwnerId != userId && !s.Credential.IsDeleted);
        if (filter != null) shares = shares.Where(filter);

        var canMaintain = Roles.CanMaintain(role);
        var isAdmin = role == Roles.Admin;
        var rows = await shares
            .OrderByDescending(s => s.CreatedAt)
            .Select(s => new
            {
                InSync = s.DataIv == s.Credential.DataIv,
                Dto = new CredentialDto
                {
                    Id = s.CredentialId,
                    Type = s.Credential.Type,
                    EncryptedData = s.EncryptedData,
                    DataIv = s.DataIv,
                    EncryptedCredentialKey = s.EncryptedCredentialKey,
                    ExpiryDate = s.Credential.ExpiryDate,
                    // Kept in someone's private folder/group: to everyone else it is simply unfiled.
                    FolderId = s.Credential.Folder != null && (!s.Credential.Folder.IsPrivate || s.Credential.Folder.OwnerId == userId)
                        ? s.Credential.FolderId : null,
                    FolderName = s.Credential.Folder != null && (!s.Credential.Folder.IsPrivate || s.Credential.Folder.OwnerId == userId)
                        ? s.Credential.Folder.Name : null,
                    CredentialGroupId = s.Credential.CredentialGroup != null && (!s.Credential.CredentialGroup.IsPrivate || s.Credential.CredentialGroup.OwnerId == userId)
                        ? s.Credential.CredentialGroupId : null,
                    CredentialGroupName = s.Credential.CredentialGroup != null && (!s.Credential.CredentialGroup.IsPrivate || s.Credential.CredentialGroup.OwnerId == userId)
                        ? s.Credential.CredentialGroup.Name : null,
                    OwnerId = s.Credential.OwnerId,
                    OwnerUsername = s.Credential.Owner.Username,
                    IsShared = true,
                    CreatedAt = s.Credential.CreatedAt,
                    UpdatedAt = s.Credential.UpdatedAt,
                    CanEdit = canMaintain && s.DataIv == s.Credential.DataIv,
                    CanManage = isAdmin && s.DataIv == s.Credential.DataIv,
                    Attachments = s.Credential.Attachments.Select(a => new AttachmentDto
                    {
                        Id = a.Id,
                        EncryptedFileName = a.EncryptedFileName,
                        FileNameIv = a.FileNameIv,
                        EncryptedMimeType = a.EncryptedMimeType,
                        MimeTypeIv = a.MimeTypeIv,
                        FileSizeBytes = a.FileSizeBytes,
                        UploadedAt = a.UploadedAt
                    }).ToList()
                }
            })
            .ToListAsync();

        // Two people can share the same credential with one user: prefer the up-to-date copy.
        return rows.GroupBy(r => r.Dto.Id)
            .Select(g => (g.FirstOrDefault(r => r.InSync) ?? g.First()).Dto)
            .ToList();
    }

    /// <summary>
    /// Call when a credential's payload is replaced, before saving. Revokes "until changed" shares,
    /// and — when the key is unchanged — hands every in-sync share the new ciphertext so recipients
    /// see the new password. The editor's own share is never revoked by their own edit.
    /// </summary>
    public async Task PropagateDataChangeAsync(
        IReadOnlyCollection<(Credential Credential, string PreviousIv, bool KeyUnchanged)> changes, Guid editorId)
    {
        var byId = changes.ToDictionary(c => c.Credential.Id);
        var ids = byId.Keys.ToList();
        var shares = await db.SharedCredentials
            .Where(s => ids.Contains(s.CredentialId) && !s.IsRevoked)
            .ToListAsync();

        foreach (var share in shares)
        {
            var (cred, previousIv, keyUnchanged) = byId[share.CredentialId];
            if (share.UntilChanged && share.SharedWithUserId != editorId)
            {
                share.IsRevoked = true;
                share.RevokedAt = DateTime.UtcNow;
            }
            else if (keyUnchanged && share.DataIv == previousIv)
            {
                share.EncryptedData = cred.EncryptedData;
                share.DataIv = cred.DataIv;
            }
        }
    }

    /// <summary>
    /// Call when a user is deactivated, before saving. Everything shared <em>with</em> them stops.
    /// What they own moves to the longest-standing active admin who can already open it: the server
    /// cannot re-wrap a key, but an in-sync share carries the credential's key wrapped for that admin.
    /// Anything no admin holds stays with the deactivated user. Other people's access to these
    /// credentials is untouched either way.
    /// </summary>
    public async Task<OffboardResult> OffboardAsync(Guid userId)
    {
        var now = DateTime.UtcNow;
        var incoming = await db.SharedCredentials
            .Where(s => s.SharedWithUserId == userId && !s.IsRevoked)
            .ToListAsync();
        foreach (var share in incoming) Revoke(share);
        // Otherwise reactivating them would bring shared folders and team access back.
        db.GroupMembers.RemoveRange(await db.GroupMembers.Where(m => m.UserId == userId).ToListAsync());
        db.ShareRules.RemoveRange(await db.ShareRules
            .Where(r => r.SharedWithUserId == userId || (r.SharedById == userId && r.SharedWithUserId != null)).ToListAsync());

        // Colleagues keep what they can open now, but the folder or team that gave it no longer covers
        // these credentials: turn that access into ordinary shares.
        var outgoing = await db.SharedCredentials
            .Where(s => s.Credential.OwnerId == userId && !s.IsRevoked)
            .ToListAsync();
        foreach (var share in outgoing.Where(s => s.IsAutomatic))
        {
            if (outgoing.Any(s => !s.IsAutomatic && s.CredentialId == share.CredentialId
                && s.SharedWithUserId == share.SharedWithUserId && (s.ExpiresAt == null || s.ExpiresAt > now)))
                Revoke(share);
            else share.IsAutomatic = false;
        }

        var admins = await db.Users.AsNoTracking()
            .Where(u => u.Role == Roles.Admin && u.IsActive && u.IsApproved && u.Id != userId)
            .OrderBy(u => u.CreatedAt).ThenBy(u => u.Id)
            .Select(u => u.Id)
            .ToListAsync();
        var owned = await db.Credentials
            .Include(c => c.Folder).Include(c => c.CredentialGroup).Include(c => c.CredentialTags)
            .Where(c => c.OwnerId == userId)
            .AsSplitQuery()
            .ToListAsync();
        var adminShares = (await db.SharedCredentials
                .Where(s => s.Credential.OwnerId == userId && !s.IsRevoked && s.SharedWithUserId != null
                    && admins.Contains(s.SharedWithUserId.Value))
                .ToListAsync())
            .ToLookup(s => s.CredentialId);

        var moved = 0;
        foreach (var cred in owned)
        {
            var held = adminShares[cred.Id]
                .Where(s => s.DataIv == cred.DataIv && (s.ExpiresAt == null || s.ExpiresAt > now))
                .MinBy(s => admins.IndexOf(s.SharedWithUserId!.Value));
            if (held == null) continue;

            cred.OwnerId = held.SharedWithUserId!.Value;
            cred.EncryptedCredentialKey = held.EncryptedCredentialKey;
            // The new owner can't see the old owner's private folders/groups or personal tags.
            if (cred.Folder is { IsPrivate: true }) cred.FolderId = null;
            if (cred.CredentialGroup is { IsPrivate: true }) cred.CredentialGroupId = null;
            cred.CredentialTags.Clear();
            foreach (var own in adminShares[cred.Id].Where(s => s.SharedWithUserId == cred.OwnerId)) Revoke(own);
            moved++;
        }

        return new OffboardResult(
            incoming.Where(s => s.ExpiresAt == null || s.ExpiresAt > now).Select(s => s.CredentialId).Distinct().Count(), moved, owned.Count - moved);

        void Revoke(SharedCredential share)
        {
            share.IsRevoked = true;
            share.RevokedAt = now;
        }
    }

    private IQueryable<Credential> Owned(Guid userId) => db.Credentials.Where(c => c.OwnerId == userId);

    private IQueryable<Credential> OwnedOrInSync(Guid userId)
    {
        var shares = ActiveSharesFor(userId);
        return db.Credentials.Where(c => c.OwnerId == userId
            || shares.Any(s => s.CredentialId == c.Id && s.DataIv == c.DataIv));
    }
}

/// <param name="SharesRemoved">Live shares the user can no longer open.</param>
/// <param name="Moved">Their credentials that now belong to an admin.</param>
/// <param name="Kept">Their credentials no admin can open, so they still belong to them.</param>
public record OffboardResult(int SharesRemoved, int Moved, int Kept);
