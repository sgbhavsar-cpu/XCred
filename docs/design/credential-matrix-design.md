# Credential Matrix — Design (web, single user)

Status: implemented for the web app.

## Purpose

A table that shows whether every expected credential has been entered. Rows and columns are free
text, so one feature covers both cases:

```
Banks            |          Bank1            |          Bank2            |
                 | Card   Mobile  Netbanking | Card   Mobile  Netbanking |
Family member 1  |  ✔       +         ✔      |  ✔       ✔         ✔      |
Family member 2  | N/A      !         ✔      |  +       +         +      |

Servers          Admin password    SNMP password    Local admin
server-01              ✔                 +               ✔
```

Columns can have an optional second header level, a **column group** (Bank1, Bank2). A matrix can
hold all banks side by side, and a matrix such as Servers can use columns with no group. A user
creates as many matrices as needed.

## Row groups

Rows can have one level of grouping (for example Production and Testing servers), shown as a
tree: a group line that folds its rows away. The line shows `filled/expected` per column, so gaps
stay visible while folded. Groups can be added, duplicated, renamed, moved and deleted like column
groups. Which groups are folded is remembered in the browser. Stored as `rowGroups`, with
`groupId` on a row; matrices saved without them still open.

## Cells

Credentials are assigned to cells by hand. There are no matching rules.

| State | Mark | Meaning |
|---|---|---|
| Missing | `+` | Nothing assigned. Counts against completeness. |
| Filled | ✔ | One or more credentials assigned. |
| Check | `!` | Assigned, but a credential has an empty password or is past its expiry date. |
| Not applicable | N/A | Excluded from completeness. |
| Unavailable | ? | An assigned credential was deleted or is no longer shared with the user. |

"Has a password" uses the same rule as the existing missing-password filter
(`useDecryptedCredentials`), so types without a password field never show `!` for it.

## Screens

**Matrices** (new sidebar item): list with name and progress (`7 of 10 filled`), plus New,
Duplicate and Delete. Duplicate copies rows, column groups and columns but not assignments.

**Matrix:**

- Add, rename, reorder and delete rows and columns in place. Deleting one that has assignments
  asks for confirmation. Credentials themselves are never deleted.
- **Column groups:** add a group, then add columns under it. **Duplicate group** asks for the new
  name and copies the group's columns, without assignments or N/A marks. Renaming, moving or
  deleting a group applies to all its columns. A column name must be unique only within its group.
  Columns cannot be dragged out of their group in the first version.
- Paste a list (one name per line) to add many rows at once, for servers.
- Click an empty cell: **Assign existing** (search), **Create new** (the credential form, assigned
  on save) or **Mark N/A**.
- Click a filled cell: open, copy password, remove from cell, add another.
- "Show missing only" filter.
- The first column and header row stay visible while scrolling.

## Storage

One table. The server never sees matrix, row or column names, or which credential is in which cell.

`Matrices`: `Id`, `OwnerId`, `EncryptedData`, `DataIv`, `EncryptedKey`, `CreatedAt`, `UpdatedAt`

Encryption is the same as for credentials: a random AES key per matrix, wrapped with the owner's
public key. Decrypted `EncryptedData`:

```json
{
  "name": "Banks",
  "rows":    [{ "id": "r1", "label": "Family member 1" }],
  "columnGroups": [{ "id": "g1", "label": "Bank1" }],
  "columns": [{ "id": "c1", "label": "Netbanking", "groupId": "g1" }],
  "cells":   { "r1:c1": { "credentialIds": ["<guid>"] }, "r1:c2": { "na": true } }
}
```

Cells are keyed by row and column id, so renaming and reordering keep assignments. `groupId` is
optional; a group's columns are kept next to each other.

API: `GET`, `POST`, `PUT /{id}`, `DELETE /{id}` on `/api/matrices`, limited to the owner. `PUT`
sends the `DataIv` it loaded and gets `409` if the matrix changed since, so two open tabs
cannot silently overwrite each other.

## Existing features that must change

- **Change master password** (`AuthController.ChangeMasterKey`) replaces the key pair. It must
  re-wrap every matrix key in the same request, or matrices become unreadable.
- **Vault backup/restore** includes matrices. Restored credentials get new ids, and only the
  browser can edit the encrypted cells, so the server returns an old-to-new id map and the web app
  recreates the matrices itself. A matrix whose name already exists is skipped. Restoring from the
  mobile app ignores matrices.
- **System backup/restore** includes matrices; older backups without them still restore.
- **Migrations** are needed for both database contexts.
- **User removal:** matrices are personal and are not moved to an admin with the credentials.

## Later: sharing

Because each matrix has its own key, sharing means wrapping that key for another user, without
changing stored matrices. Each viewer would still see only the credentials they have access to;
the rest show as unavailable, not as missing.

## Out of scope for the first version

Mobile app, sharing, automatic matching, CSV/Excel export.

## Build order

1. Table, migrations, API and tests.
2. Matrix list and grid with column groups (including duplicate), assign, N/A and progress.
3. Master password change and both backup/restore paths.
4. Paste rows, duplicate, missing-only filter.

Steps 1 to 3 should ship together.
