using Microsoft.EntityFrameworkCore;
using XCred.Core.Constants;
using XCred.Core.DTOs.Sharing;
using XCred.Core.Entities;
using XCred.Infrastructure.Data;

namespace XCred.Infrastructure.Services;

/// <summary>
/// Keeps automatic shares in step with what is shared as a whole: folders and credential groups
/// (<see cref="ShareRule"/>) and teams that share everything (<see cref="Group.SharesEverything"/>).
///
/// <see cref="GrantsAsync"/> works out who should have which credential. Taking access away needs no
/// key, so <see cref="SyncAsync"/> does it at once. Giving access needs the credential's key wrapped
/// for the recipient, which only the owner's app can do: it asks for <see cref="PendingAsync"/> and
/// answers with <see cref="CompleteAsync"/>.
///
/// Automatic shares are ordinary <see cref="SharedCredential"/> rows marked IsAutomatic. They sit next
/// to any share made by hand, so either can end without affecting the other.
/// </summary>
public class AutoShareService(AppDbContext db)
{
    public record Grant(Guid OwnerId, DateTime? ExpiresAt, string Via);

    /// <summary>Everyone who should have automatic access, per credential and person.</summary>
    public async Task<Dictionary<(Guid CredentialId, Guid UserId), Grant>> GrantsAsync()
    {
        var grants = new Dictionary<(Guid, Guid), Grant>();
        var now = DateTime.UtcNow;
        var rules = await db.ShareRules.AsNoTracking()
            .Where(r => r.ExpiresAt == null || r.ExpiresAt > now)
            .OrderBy(r => r.CreatedAt)
            .ToListAsync();
        var teams = await db.Groups.AsNoTracking().Select(g => new { g.Id, g.Name, g.SharesEverything }).ToListAsync();
        if (rules.Count == 0 && !teams.Any(t => t.SharesEverything)) return grants;

        var active = (await db.Users.Where(u => u.IsActive && u.IsApproved).Select(u => u.Id).ToListAsync()).ToHashSet();
        var members = (await db.GroupMembers.AsNoTracking().Select(m => new { m.GroupId, m.UserId }).ToListAsync())
            .Where(m => active.Contains(m.UserId))
            .ToLookup(m => m.GroupId, m => m.UserId);
        var folders = await db.Folders.AsNoTracking().ToListAsync();
        var folderById = folders.ToDictionary(f => f.Id);
        var groupById = await db.CredentialGroups.AsNoTracking().ToDictionaryAsync(g => g.Id);
        var teamName = teams.ToDictionary(t => t.Id, t => t.Name);
        var creds = (await db.Credentials.AsNoTracking()
                .Select(c => new { c.Id, c.OwnerId, c.FolderId, c.CredentialGroupId })
                .ToListAsync())
            .Where(c => active.Contains(c.OwnerId))
            .Select(c => new
            {
                c.Id, c.OwnerId, c.FolderId, c.CredentialGroupId,
                FolderPrivate = c.FolderId.HasValue && folderById.TryGetValue(c.FolderId.Value, out var f) && f.IsPrivate,
                GroupPrivate = c.CredentialGroupId.HasValue && groupById.TryGetValue(c.CredentialGroupId.Value, out var g) && g.IsPrivate
            })
            .ToList();

        foreach (var rule in rules)
        {
            // What is kept private stays private, unless that private folder/group itself was shared.
            string scope;
            var inScope = creds;
            if (rule.FolderId.HasValue)
            {
                if (!folderById.TryGetValue(rule.FolderId.Value, out var root)) continue;
                if (root.IsPrivate && rule.TeamId.HasValue) continue;
                var ids = Subtree(root, folders, includePrivate: root.IsPrivate).Select(f => f.Id).ToHashSet();
                inScope = creds.Where(c => c.FolderId.HasValue && ids.Contains(c.FolderId.Value) && !c.GroupPrivate).ToList();
                scope = $"folder {root.Name}";
            }
            else
            {
                if (!rule.CredentialGroupId.HasValue || !groupById.TryGetValue(rule.CredentialGroupId.Value, out var group)) continue;
                if (group.IsPrivate && rule.TeamId.HasValue) continue;
                inScope = creds.Where(c => c.CredentialGroupId == group.Id && !c.FolderPrivate).ToList();
                scope = $"group {group.Name}";
            }

            if (rule.SharedWithUserId is { } userId)
            {
                if (!active.Contains(userId)) continue;
                foreach (var c in inScope.Where(c => c.OwnerId == rule.SharedById))
                    Add(c.Id, c.OwnerId, userId, rule.ExpiresAt, scope);
            }
            else if (rule.TeamId is { } teamId)
            {
                var people = members[teamId].ToHashSet();
                foreach (var c in inScope.Where(c => people.Contains(c.OwnerId)))
                    foreach (var person in people)
                        Add(c.Id, c.OwnerId, person, rule.ExpiresAt, $"{scope}, team {teamName.GetValueOrDefault(teamId)}");
            }
        }

        foreach (var team in teams.Where(t => t.SharesEverything))
        {
            var people = members[team.Id].ToHashSet();
            foreach (var c in creds.Where(c => people.Contains(c.OwnerId) && !c.FolderPrivate && !c.GroupPrivate))
                foreach (var person in people)
                    Add(c.Id, c.OwnerId, person, null, $"team {team.Name}");
        }

        return grants;

        // Several rules can cover the same credential: access lasts as long as the longest of them.
        void Add(Guid credentialId, Guid ownerId, Guid userId, DateTime? expiresAt, string via)
        {
            if (ownerId == userId) return;
            var key = (credentialId, userId);
            if (!grants.TryGetValue(key, out var had)) { grants[key] = new Grant(ownerId, expiresAt, via); return; }
            var longest = had.ExpiresAt == null || expiresAt == null ? null
                : had.ExpiresAt > expiresAt ? had.ExpiresAt : expiresAt;
            grants[key] = new Grant(ownerId, longest, $"{had.Via}; {via}");
        }
    }

    /// <summary>Ends automatic shares that no longer apply. Call after saving anything that can change
    /// who is covered. Returns how many credential-and-person pairs lost all access.</summary>
    public async Task<int> SyncAsync()
    {
        var now = DateTime.UtcNow;
        var rows = await db.SharedCredentials.AsNoTracking()
            .Where(s => s.IsAutomatic && !s.IsRevoked)
            .OrderByDescending(s => s.CreatedAt)
            .Select(s => new { s.Id, s.CredentialId, UserId = s.SharedWithUserId!.Value, s.ExpiresAt })
            .ToListAsync();
        if (rows.Count == 0) return 0;

        var grants = await GrantsAsync();
        var kept = new HashSet<(Guid, Guid)>();
        var ended = new List<Guid>();
        var endedPairs = new HashSet<(Guid, Guid)>();
        foreach (var row in rows)
        {
            var key = (row.CredentialId, row.UserId);
            if (!grants.TryGetValue(key, out var grant))
            {
                ended.Add(row.Id);
                if (row.ExpiresAt == null || row.ExpiresAt > now) endedPairs.Add(key);
            }
            else if (!kept.Add(key)) ended.Add(row.Id); // two tabs wrapped the same key
            else if (row.ExpiresAt != grant.ExpiresAt)
                await db.SharedCredentials.Where(s => s.Id == row.Id)
                    .ExecuteUpdateAsync(s => s.SetProperty(x => x.ExpiresAt, grant.ExpiresAt));
        }

        foreach (var chunk in ended.Chunk(500))
            await db.SharedCredentials.Where(s => chunk.Contains(s.Id))
                .ExecuteUpdateAsync(s => s.SetProperty(x => x.IsRevoked, true).SetProperty(x => x.RevokedAt, now));

        if (endedPairs.Count == 0) return 0;
        var stillDirect = (await db.SharedCredentials.AsNoTracking()
                .Where(s => !s.IsAutomatic && !s.IsRevoked && s.SharedWithUserId != null && (s.ExpiresAt == null || s.ExpiresAt > now))
                .Select(s => new { s.CredentialId, UserId = s.SharedWithUserId!.Value })
                .ToListAsync())
            .Select(s => (s.CredentialId, s.UserId)).ToHashSet();
        return endedPairs.Count(p => !stillDirect.Contains(p));
    }

    /// <summary>
    /// Saves a move of credentials or folders and syncs. Only an Admin decides to show other people's
    /// credentials to someone new, so for anyone else a move that would do that is undone and null is
    /// returned. Otherwise the result is that of <see cref="SyncAsync"/>.
    /// </summary>
    public async Task<int?> SaveMoveAsync(Guid userId, string role)
    {
        if (role != Roles.Admin)
        {
            await using var transaction = await db.Database.BeginTransactionAsync();
            var before = await GrantsAsync();
            await db.SaveChangesAsync();
            var after = await GrantsAsync();
            if (after.Any(g => g.Value.OwnerId != userId && !before.ContainsKey(g.Key)))
            {
                await transaction.RollbackAsync();
                return null;
            }
            await transaction.CommitAsync();
        }
        else await db.SaveChangesAsync();
        return await SyncAsync();
    }

    public const string ExposesOthersMessage =
        "This would show credentials that belong to other people to someone new, because of how the destination is shared. Ask an Admin to do it.";

    /// <summary>What this user's app still has to share.</summary>
    public async Task<List<PendingShareDto>> PendingAsync(Guid ownerId)
    {
        var wanted = (await GrantsAsync()).Where(g => g.Value.OwnerId == ownerId).ToList();
        if (wanted.Count == 0) return [];

        var now = DateTime.UtcNow;
        var done = (await db.SharedCredentials.AsNoTracking()
                .Where(s => s.IsAutomatic && !s.IsRevoked && s.Credential.OwnerId == ownerId
                    && s.DataIv == s.Credential.DataIv && (s.ExpiresAt == null || s.ExpiresAt > now))
                .Select(s => new { s.CredentialId, UserId = s.SharedWithUserId!.Value })
                .ToListAsync())
            .Select(s => (s.CredentialId, s.UserId)).ToHashSet();
        var missing = wanted.Where(g => !done.Contains(g.Key)).ToLookup(g => g.Key.CredentialId);
        if (missing.Count == 0) return [];

        var people = await db.Users.AsNoTracking()
            .Where(u => u.IsActive && u.IsApproved)
            .Select(u => new { u.Id, u.Username, u.PublicKey })
            .ToDictionaryAsync(u => u.Id);
        var keys = await db.Credentials.AsNoTracking().Where(c => c.OwnerId == ownerId)
            .Select(c => new { c.Id, c.DataIv, c.EncryptedCredentialKey })
            .ToListAsync();
        return keys.Where(k => missing.Contains(k.Id)).Select(k => new PendingShareDto
        {
            CredentialId = k.Id,
            DataIv = k.DataIv,
            EncryptedCredentialKey = k.EncryptedCredentialKey,
            Recipients = missing[k.Id].Where(g => people.ContainsKey(g.Key.UserId)).Select(g => new PendingRecipientDto
            {
                UserId = g.Key.UserId,
                Username = people[g.Key.UserId].Username,
                PublicKey = people[g.Key.UserId].PublicKey,
                Via = g.Value.Via
            }).ToList()
        }).ToList();
    }

    /// <summary>Stores the wrapped keys the owner's app produced. Anything no longer wanted, or wrapped
    /// for a version that has since changed, is ignored. Returns what was stored.</summary>
    public async Task<List<(Guid CredentialId, Guid UserId)>> CompleteAsync(Guid ownerId, IReadOnlyCollection<CompletedShare> items)
    {
        var grants = await GrantsAsync();
        var ids = items.Select(i => i.CredentialId).Distinct().ToList();
        var creds = await db.Credentials.AsNoTracking()
            .Where(c => c.OwnerId == ownerId && ids.Contains(c.Id))
            .Select(c => new { c.Id, c.EncryptedData, c.DataIv })
            .ToDictionaryAsync(c => c.Id);
        var existing = (await db.SharedCredentials
                .Where(s => s.IsAutomatic && !s.IsRevoked && ids.Contains(s.CredentialId))
                .ToListAsync())
            .ToLookup(s => (s.CredentialId, s.SharedWithUserId!.Value));

        var stored = new List<(Guid, Guid)>();
        foreach (var item in items.DistinctBy(i => (i.CredentialId, i.UserId)))
        {
            var key = (item.CredentialId, item.UserId);
            if (string.IsNullOrWhiteSpace(item.EncryptedCredentialKey)
                || !creds.TryGetValue(item.CredentialId, out var cred) || cred.DataIv != item.DataIv
                || !grants.TryGetValue(key, out var grant)) continue;

            var row = existing[key].FirstOrDefault();
            if (row == null)
            {
                row = new SharedCredential
                {
                    CredentialId = item.CredentialId, SharedById = ownerId, SharedWithUserId = item.UserId, IsAutomatic = true
                };
                db.SharedCredentials.Add(row);
            }
            row.EncryptedData = cred.EncryptedData;
            row.DataIv = cred.DataIv;
            row.EncryptedCredentialKey = item.EncryptedCredentialKey;
            row.ExpiresAt = grant.ExpiresAt;
            stored.Add(key);
        }
        await db.SaveChangesAsync();
        await SyncAsync(); // the sharing may have been stopped while we were writing
        return stored;
    }

    /// <summary>Whether being in this team gives access to anything.</summary>
    public async Task<bool> TeamSharesAsync(Guid teamId)
    {
        var now = DateTime.UtcNow;
        return await db.Groups.AnyAsync(g => g.Id == teamId && g.SharesEverything)
            || await db.ShareRules.AnyAsync(r => r.TeamId == teamId && (r.ExpiresAt == null || r.ExpiresAt > now));
    }

    /// <summary>
    /// Stops sharing a folder or group. With a user, everything the sharer owns in there is taken back,
    /// including credentials shared one by one and subfolders shared separately; only access that comes
    /// from a team, or from something else that is still shared, remains.
    /// </summary>
    public async Task<ShareRuleRemovedDto> RemoveRuleAsync(ShareRule rule)
    {
        if (rule.SharedWithUserId is not { } userId)
        {
            db.ShareRules.Remove(rule);
            await db.SaveChangesAsync();
            return new ShareRuleRemovedDto { AccessRemoved = await SyncAsync() };
        }

        var mine = db.Credentials.Where(c => c.OwnerId == rule.SharedById);
        if (rule.FolderId is { } folderId)
        {
            var folders = await db.Folders.AsNoTracking().ToListAsync();
            var ids = Subtree(folders.First(f => f.Id == folderId), folders).Select(f => f.Id).ToList();
            mine = mine.Where(c => c.FolderId.HasValue && ids.Contains(c.FolderId.Value));
            db.ShareRules.RemoveRange(await db.ShareRules.Where(r => r.Id != rule.Id && r.SharedById == rule.SharedById
                && r.SharedWithUserId == userId && r.FolderId.HasValue && ids.Contains(r.FolderId.Value)).ToListAsync());
        }
        else mine = mine.Where(c => c.CredentialGroupId == rule.CredentialGroupId);
        var covered = await mine.Select(c => c.Id).ToListAsync();

        var had = await OpenableAsync();
        foreach (var share in await db.SharedCredentials
            .Where(s => !s.IsAutomatic && !s.IsRevoked && s.SharedWithUserId == userId && covered.Contains(s.CredentialId))
            .ToListAsync())
        {
            share.IsRevoked = true;
            share.RevokedAt = DateTime.UtcNow;
        }
        db.ShareRules.Remove(rule);
        await db.SaveChangesAsync();
        await SyncAsync();
        var has = await OpenableAsync();
        return new ShareRuleRemovedDto { AccessRemoved = had - has, StillShared = has };

        Task<int> OpenableAsync()
        {
            var now = DateTime.UtcNow;
            return db.SharedCredentials
                .Where(s => !s.IsRevoked && (s.ExpiresAt == null || s.ExpiresAt > now)
                    && s.SharedWithUserId == userId && covered.Contains(s.CredentialId))
                .Select(s => s.CredentialId).Distinct().CountAsync();
        }
    }

    /// <summary>The folder and everything below it, optionally leaving out private branches.</summary>
    public static List<Folder> Subtree(Folder root, IEnumerable<Folder> all, bool includePrivate = true)
    {
        var childrenOf = all.ToLookup(f => f.ParentFolderId);
        var result = new List<Folder> { root };
        var seen = new HashSet<Guid> { root.Id }; // defensive: survives a cycle in old data
        for (var i = 0; i < result.Count; i++)
            result.AddRange(childrenOf[result[i].Id].Where(c => (includePrivate || !c.IsPrivate) && seen.Add(c.Id)));
        return result;
    }
}
