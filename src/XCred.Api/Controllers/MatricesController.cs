using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using XCred.Core.DTOs.Common;
using XCred.Core.DTOs.Matrices;
using XCred.Core.Entities;
using XCred.Infrastructure.Data;

namespace XCred.Api.Controllers;

/// Matrices are strictly personal: every query is scoped to the caller, admins included.
[Authorize]
[ApiController]
[Route("api/matrices")]
public class MatricesController(AppDbContext db) : ControllerBase
{
    [HttpGet]
    public async Task<ActionResult<ApiResponse<IEnumerable<MatrixDto>>>> GetAll()
    {
        var userId = GetUserId();
        var matrices = await db.Matrices.AsNoTracking()
            .Where(m => m.OwnerId == userId)
            .OrderBy(m => m.CreatedAt)
            .ToListAsync();
        return Ok(ApiResponse<IEnumerable<MatrixDto>>.Ok(matrices.Select(ToDto)));
    }

    [HttpGet("{id:guid}")]
    public async Task<ActionResult<ApiResponse<MatrixDto>>> Get(Guid id)
    {
        var userId = GetUserId();
        var matrix = await db.Matrices.AsNoTracking().FirstOrDefaultAsync(m => m.Id == id && m.OwnerId == userId);
        return matrix == null ? Missing() : Ok(ApiResponse<MatrixDto>.Ok(ToDto(matrix)));
    }

    [HttpPost]
    public async Task<ActionResult<ApiResponse<MatrixDto>>> Create([FromBody] CreateMatrixRequest req)
    {
        var matrix = new Matrix
        {
            OwnerId = GetUserId(),
            EncryptedData = req.EncryptedData,
            DataIv = req.DataIv,
            EncryptedKey = req.EncryptedKey,
        };
        db.Matrices.Add(matrix);
        await db.SaveChangesAsync();
        return Ok(ApiResponse<MatrixDto>.Ok(ToDto(matrix)));
    }

    [HttpPut("{id:guid}")]
    public async Task<ActionResult<ApiResponse<MatrixDto>>> Update(Guid id, [FromBody] UpdateMatrixRequest req)
    {
        var userId = GetUserId();
        var now = DateTime.UtcNow;
        // One conditional UPDATE, so two saves of the same version cannot both succeed.
        var updated = await db.Matrices
            .Where(m => m.Id == id && m.OwnerId == userId && m.DataIv == req.ExpectedDataIv)
            .ExecuteUpdateAsync(s => s
                .SetProperty(m => m.EncryptedData, req.EncryptedData)
                .SetProperty(m => m.DataIv, req.DataIv)
                .SetProperty(m => m.UpdatedAt, now));
        if (updated == 0)
        {
            return await db.Matrices.AnyAsync(m => m.Id == id && m.OwnerId == userId)
                ? Conflict(ApiResponse<MatrixDto>.Fail("STALE_MATRIX", "This matrix was changed somewhere else."))
                : Missing();
        }
        var matrix = await db.Matrices.AsNoTracking().FirstAsync(m => m.Id == id);
        return Ok(ApiResponse<MatrixDto>.Ok(ToDto(matrix)));
    }

    [HttpDelete("{id:guid}")]
    public async Task<ActionResult<ApiResponse<string>>> Delete(Guid id)
    {
        var userId = GetUserId();
        var deleted = await db.Matrices.Where(m => m.Id == id && m.OwnerId == userId).ExecuteDeleteAsync();
        return deleted == 0
            ? NotFound(ApiResponse<string>.Fail("NOT_FOUND", "Matrix not found."))
            : Ok(ApiResponse<string>.Ok("Matrix deleted."));
    }

    private ActionResult<ApiResponse<MatrixDto>> Missing() =>
        NotFound(ApiResponse<MatrixDto>.Fail("NOT_FOUND", "Matrix not found."));

    private static MatrixDto ToDto(Matrix m) => new()
    {
        Id = m.Id, EncryptedData = m.EncryptedData, DataIv = m.DataIv,
        EncryptedKey = m.EncryptedKey, UpdatedAt = m.UpdatedAt,
    };

    private Guid GetUserId() =>
        Guid.Parse(User.FindFirst(ClaimTypes.NameIdentifier)?.Value
            ?? User.FindFirst("sub")!.Value);
}
