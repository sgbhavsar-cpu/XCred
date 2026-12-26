namespace XCred.Core.Constants;

/// <summary>
/// Organisation-wide role, chosen by an admin when approving a registration.
/// <list type="bullet">
/// <item><b>Admin</b> — everything: users, settings, all common folders/groups, and full control
/// of any credential shared with them.</item>
/// <item><b>Maintainer</b> — creates common folders/groups and edits credentials shared with them.</item>
/// <item><b>ReadOnly</b> — can only view credentials shared with them.</item>
/// </list>
/// Every role keeps full control of the credentials it owns.
/// </summary>
public static class Roles
{
    public const string Admin = "Admin";
    public const string Maintainer = "Maintainer";
    public const string ReadOnly = "ReadOnly";

    public static readonly string[] All = [Admin, Maintainer, ReadOnly];

    public static bool IsValid(string? role) => All.Contains(role);

    /// <summary>Anything unrecognised (e.g. the pre-1.4 "User" role in an old system backup) gets
    /// the least privilege.</summary>
    public static string Normalize(string? role) => IsValid(role) ? role! : ReadOnly;

    /// <summary>May create common folders/groups and edit credentials shared with them.</summary>
    public static bool CanMaintain(string? role) => role is Admin or Maintainer;
}
