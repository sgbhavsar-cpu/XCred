using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using XCred.Core.Entities;

namespace XCred.Infrastructure.Data.Configurations;

// Restrict everywhere: SQL Server refuses the multiple cascade paths, so whoever deletes a folder,
// group or team removes its rules first.
public class ShareRuleConfiguration : IEntityTypeConfiguration<ShareRule>
{
    public void Configure(EntityTypeBuilder<ShareRule> builder)
    {
        builder.HasKey(r => r.Id);
        builder.HasOne(r => r.SharedBy).WithMany().HasForeignKey(r => r.SharedById).OnDelete(DeleteBehavior.Restrict);
        builder.HasOne(r => r.Folder).WithMany().HasForeignKey(r => r.FolderId).OnDelete(DeleteBehavior.Restrict);
        builder.HasOne(r => r.CredentialGroup).WithMany().HasForeignKey(r => r.CredentialGroupId).OnDelete(DeleteBehavior.Restrict);
        builder.HasOne(r => r.SharedWithUser).WithMany().HasForeignKey(r => r.SharedWithUserId).OnDelete(DeleteBehavior.Restrict);
        builder.HasOne(r => r.Team).WithMany().HasForeignKey(r => r.TeamId).OnDelete(DeleteBehavior.Restrict);
    }
}
