using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using XCred.Core.Entities;

namespace XCred.Infrastructure.Data.Configurations;

public class MatrixConfiguration : IEntityTypeConfiguration<Matrix>
{
    public void Configure(EntityTypeBuilder<Matrix> builder)
    {
        builder.HasKey(m => m.Id);
        builder.HasOne(m => m.Owner).WithMany().HasForeignKey(m => m.OwnerId).OnDelete(DeleteBehavior.Cascade);
    }
}
