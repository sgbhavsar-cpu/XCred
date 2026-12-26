using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace XCred.Infrastructure.Data.Migrations
{
    /// <inheritdoc />
    public partial class AddFolderSharing : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "IsAutomatic",
                table: "SharedCredentials",
                type: "bit",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<bool>(
                name: "SharesEverything",
                table: "Groups",
                type: "bit",
                nullable: false,
                defaultValue: false);

            migrationBuilder.CreateTable(
                name: "ShareRules",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    SharedById = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    FolderId = table.Column<Guid>(type: "uniqueidentifier", nullable: true),
                    CredentialGroupId = table.Column<Guid>(type: "uniqueidentifier", nullable: true),
                    SharedWithUserId = table.Column<Guid>(type: "uniqueidentifier", nullable: true),
                    TeamId = table.Column<Guid>(type: "uniqueidentifier", nullable: true),
                    ExpiresAt = table.Column<DateTime>(type: "datetime2", nullable: true),
                    CreatedAt = table.Column<DateTime>(type: "datetime2", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ShareRules", x => x.Id);
                    table.ForeignKey(
                        name: "FK_ShareRules_CredentialGroups_CredentialGroupId",
                        column: x => x.CredentialGroupId,
                        principalTable: "CredentialGroups",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ShareRules_Folders_FolderId",
                        column: x => x.FolderId,
                        principalTable: "Folders",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ShareRules_Groups_TeamId",
                        column: x => x.TeamId,
                        principalTable: "Groups",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ShareRules_Users_SharedById",
                        column: x => x.SharedById,
                        principalTable: "Users",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ShareRules_Users_SharedWithUserId",
                        column: x => x.SharedWithUserId,
                        principalTable: "Users",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_ShareRules_CredentialGroupId",
                table: "ShareRules",
                column: "CredentialGroupId");

            migrationBuilder.CreateIndex(
                name: "IX_ShareRules_FolderId",
                table: "ShareRules",
                column: "FolderId");

            migrationBuilder.CreateIndex(
                name: "IX_ShareRules_SharedById",
                table: "ShareRules",
                column: "SharedById");

            migrationBuilder.CreateIndex(
                name: "IX_ShareRules_SharedWithUserId",
                table: "ShareRules",
                column: "SharedWithUserId");

            migrationBuilder.CreateIndex(
                name: "IX_ShareRules_TeamId",
                table: "ShareRules",
                column: "TeamId");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "ShareRules");

            migrationBuilder.DropColumn(
                name: "IsAutomatic",
                table: "SharedCredentials");

            migrationBuilder.DropColumn(
                name: "SharesEverything",
                table: "Groups");
        }
    }
}
