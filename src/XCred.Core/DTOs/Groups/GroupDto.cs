namespace XCred.Core.DTOs.Groups;

public class GroupDto
{
    public Guid Id { get; set; }
    public string Name { get; set; } = string.Empty;
    public string? Description { get; set; }
    public int MemberCount { get; set; }
    /// <summary>Empty when the caller (an Admin) isn't in the team.</summary>
    public string MyRole { get; set; } = string.Empty;
    /// <summary>Members share all their non-private credentials with each other.</summary>
    public bool SharesEverything { get; set; }
    public bool CanAddMembers { get; set; }
    public DateTime CreatedAt { get; set; }
    public List<GroupMemberDto> Members { get; set; } = [];
}

public class GroupMemberDto
{
    public Guid UserId { get; set; }
    public string Username { get; set; } = string.Empty;
    public string Email { get; set; } = string.Empty;
    public string Role { get; set; } = string.Empty;
    public DateTime JoinedAt { get; set; }
}

public class CreateGroupRequest
{
    public string Name { get; set; } = string.Empty;
    public string? Description { get; set; }
    public List<Guid> MemberIds { get; set; } = [];
}

public class TeamSharingRequest
{
    public bool SharesEverything { get; set; }
}

public class UpdateGroupRequest
{
    public string Name { get; set; } = string.Empty;
    public string? Description { get; set; }
}
