using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace XCred.Infrastructure.Data.Migrations.Sqlite
{
    /// <summary>
    /// Data only: the single "User" role becomes "Maintainer" or "ReadOnly". Existing users get
    /// ReadOnly, because shares made before this were view-only by design; an admin promotes whoever
    /// should be a Maintainer.
    /// </summary>
    public partial class SplitUserRole : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("UPDATE Users SET Role = 'ReadOnly' WHERE Role NOT IN ('Admin', 'Maintainer', 'ReadOnly')");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("UPDATE Users SET Role = 'User' WHERE Role IN ('Maintainer', 'ReadOnly')");
        }
    }
}
