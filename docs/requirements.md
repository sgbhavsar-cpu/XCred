# XCred — Credential Vault Application
## Requirements Document
**Version:** 1.1  
**Date:** 2026-07-12  
**Status:** Draft — Pending Review

---

## 1. Executive Summary

XCred is a web-based, zero-knowledge credential vault for organizations. It allows teams of up to ~15 users to securely store, organize, and share all types of credentials — from website logins and API keys to SSH keys, certificates, and secure notes. All encryption is performed client-side, meaning the server never has access to plaintext credential data. The application is built on ASP.NET Core and React, backed by SQL Server LocalDB (with a migration path to full SQL Server / Azure SQL), and deployed on IIS with HTTPS enforced in production.

---

## 2. System Overview

| Attribute         | Value                                      |
|-------------------|--------------------------------------------|
| Type              | Organizational credential vault            |
| Users             | ~10–15 internal users                      |
| Deployment        | IIS on Windows Server (hosted, centralized), or a self-contained portable build (SQLite, no IIS/SQL Server) — see §17/§18 |
| Encryption Model  | Zero-knowledge / client-side               |
| Access Model      | Self-registered users + admin role         |
| Protocol          | HTTPS (production); HTTP permitted in dev  |

---

## 3. User Management & Authentication

### 3.1 Registration
- Users self-register with: **username, email address, a login password, and a separate master
  password** (confirmed twice each in the registration form).
- The **first user ever registered** automatically becomes an **Admin** and is auto-approved
  (organization bootstrap). Every subsequent registration is **pending approval by an admin**
  before first access.
- The admin picks the new user's **role** while approving (default: Read-only) and can change it later.
- Admin can deactivate or delete accounts.
- Deactivating a user removes everything shared with them (reactivating does not restore it). Each
  credential they own moves to the longest-standing active admin it is already shared with. Because
  of the zero-knowledge encryption, one that no admin can open stays with the deactivated user.
  Other people's access to those credentials does not change: what they had through a team or a
  shared folder becomes an ordinary share. The user also leaves all teams.

### 3.2 Roles
| Role  | Common folders & credential groups | Credentials shared with them | Other |
|-------|------------------------------------|------------------------------|-------|
| **Admin** | Create; rename, move and delete any | View, edit, share, delete | Manage users, approve registrations, view audit logs, manage organization-wide settings and teams |
| **Maintainer** | Create; rename, move and delete those they created | View, edit | — |
| **Read-only** | View | View | — |

- Whatever their role, everyone can add credentials and has full control over (edit, share,
  delete) the ones they own.
- A role never reveals a credential: because of the zero-knowledge model (§6.1) even an admin can
  open only their own credentials and those shared with them.
- The server checks the role stored in the database on every write, so a change applies at once.
- Accounts with the earlier `User` role become **Read-only** on upgrade; an admin promotes the
  ones who should be maintainers.

### 3.3 Login
- Credentials: **username + login password + master password** (three fields on the login form).
- **Login password** is sent to the server and checked against a **BCrypt** hash — this is how
  the app authenticates the user. It never touches encryption.
- **Master password** is never transmitted. The browser independently runs it through
  **PBKDF2-SHA256** (client-side only, see §6.2) to derive the AES key that decrypts the
  user's private key and, in turn, their credential vault.
- Because these are two independent secrets derived/verified through entirely separate paths,
  the server cannot derive the encryption key even if it were fully compromised (it never
  receives the master password at all) — a stronger guarantee than schemes that reuse one
  password for both roles.
- Failed login attempts are rate-limited (e.g., 5 attempts → 15-minute lockout).
- Unsuccessful login attempts are logged in the audit trail.

### 3.4 Session Management
- Sessions auto-expire after a configurable inactivity period (default: **15 minutes**; admin-configurable).
- Absolute maximum session duration: **8 hours** regardless of activity.
- Session tokens are HTTP-only, Secure, SameSite=Strict cookies (or short-lived JWTs with refresh token rotation).
- On logout or session expiry, the in-memory derived encryption key is cleared from the browser.

### 3.5 Master Password
- The master password is used client-side to derive an **encryption key** via PBKDF2-SHA256 (see §6.2).
- The derived key and the private key it protects are never sent to the server in plaintext or stored anywhere outside browser memory.
- Users are warned: **if the master password is lost, vault data cannot be recovered** (by design — zero-knowledge).
- A master password change triggers a full re-encryption of the user's vault.

---

## 4. Credential Types & Data Model

### 4.1 Supported Credential Types

| Type              | Key Fields |
|-------------------|------------|
| Website Login     | URL, username, password, TOTP secret (optional), recovery email (optional), recovery phone (optional) |
| Database          | Host, port, database name, username, password, connection type |
| API Key / Token   | Service name, key/token value, key ID, environment (prod/staging/dev) |
| SSH Key Pair      | Name, private key, public key, passphrase, host |
| Payment Card (Credit/Debit) | Cardholder name, card number, card network, expiry, CVV, ATM PIN (optional), billing address |
| Secure Note       | Title, free-form encrypted text body |
| Wi-Fi             | SSID, password, security type |
| Software License  | Product name, license key, license holder, seats, vendor |
| Certificate       | Name, certificate file (PEM/PFX), private key, expiry date, issuer |
| Environment Variables | Name, `.env` content block (multi-line key=value) |
| Bank Account      | Bank name, account holder, account number, IFSC/SWIFT, branch, account type, customer ID (CIF) |
| Mobile Banking / App PIN | App or bank name, mobile number, customer ID, login PIN, transaction/MPIN |
| Network Device    | Device name, IP address(es) — multi-value, protocol (Web/Telnet/SSH/Other), port, username, password |
| Remote Desktop (RDP) | Host/server, port (optional), domain (optional), username, password |
| Windows Server    | Server/domain name, username, password, notes (optional) |
| Email Account     | Email address, password, recovery email, recovery phone, IMAP/SMTP host (optional) |
| Identity Document | Document type (Passport/Aadhaar/PAN/Driving License/Other), number, full name, issue date, expiry date |
| Insurance Policy  | Provider, policy number, policy type, sum insured, premium due date, nominee |
| Recovery Codes    | Service name, backup/recovery codes (multi-line) |
| Other / Generic   | Name, username, password, notes — catch-all type |

See `docs/credential-types.md` for the complete field-by-field reference (field names, input
types, and which fields are optional) for every credential type.

Every credential type also supports **Custom Fields** (§4.3) for anything not covered by its
built-in schema, so the type list above is a floor, not a ceiling.

### 4.2 Common Fields (All Types)
- **Name** (required) — display label
- **Type** (required) — from the list above
- **Folder** — optional organizational folder
- **Tags** — zero or more free-text tags
- **Notes** — encrypted additional notes
- **Expiry Date** — optional; triggers alert when reached/approaching
- **Custom Fields** — user-defined key/value pairs (text, hidden/password, URL, boolean)
- **File Attachments** — zero or more encrypted files
- **Created At / Updated At** timestamps
- **Created By / Last Modified By** user reference

### 4.3 Custom Fields
- Each credential can have user-defined fields: **Label**, **Value**, **Field Type** (text, password/hidden, URL).
- Custom fields are encrypted along with the credential body.

### 4.4 File Attachments
- Attachments are encrypted client-side before upload.
- Supported: any file type; size limit per attachment (suggested: **10 MB**; admin-configurable).
- Attachment metadata (filename, size, MIME type) is also encrypted.

---

## 5. Organization & Folder Structure

### 5.1 Folders
- There is one tree of **nested folders**, common to the whole organisation. Everyone sees every
  folder's name; inside it, each user sees only their own credentials and those shared with them.
- Admins and maintainers create folders; see §3.2 for who may change them.
- Deleting a folder unfiles its credentials and moves its subfolders up one level. A maintainer
  can't delete a folder that still holds other people's credentials.
- Drag-and-drop reordering and moving of credentials between folders.
- A folder is **public** by default. Its creator can make it **private** (and public again): only
  they see it then, not even an Admin does.
  - Everything inside a private folder is private. A folder can't be made private while it holds
    folders or credentials belonging to other users. Making it public leaves its subfolders private.
  - Making a folder private ends sharing it as a whole (§7.3). Its creator can still share it with
    a user afterwards, but not with a team.
  - A credential shared from a private folder reaches the recipient as unfiled; they can't move it.
  - Private folder and group names are still plaintext in the database and in an Admin's full
    system backup; the audit log shows "(private group)" instead of the name.

### 5.2 Tags
- Tags are free-text labels applied to individual credentials.
- Multiple tags per credential; global tag list shown for quick filtering.
- Color-coded tags for visual organization.
- Tags are personal: they apply to a user's own credentials and aren't visible to others.

### 5.3 Teams (formerly "Groups")
- Admins and users can create **teams** of users (e.g., "DevOps", "Finance", "HR").
  This is the same underlying `Group` entity/API from v1.0 — it is relabelled **"Teams"** in
  the UI (nav item, page headings) starting in v1.1 purely to avoid being confused with the
  new, unrelated **Credential Groups** concept in §5.4. No route, entity, or API name changed.
- Teams have a team admin who manages membership.
- What a team shares is decided by an application Admin only (§7.3): a folder or credential group,
  or, with the team setting **"Members share all non-private credentials"** (off by default),
  everything its members own outside private folders and groups, unfiled credentials included.
- Team membership is managed by the team admin or the application Admin. While the team shares
  anything, only an application Admin can add members; the team admin can still remove them.

### 5.4 Credential Groups

A **Credential Group** bundles several *different* credential records that all belong to the
same real-world entity, so they can be viewed, navigated, and (eventually) shared as one unit.
This solves a common real case: a single bank relationship isn't one credential — it's several
— but today they'd be scattered across the flat credential list with only a shared Folder or
Tag loosely tying them together.

**Example:** a "HDFC Bank" Credential Group could contain:
- Two `Payment Card` credentials (debit cards)
- One `Website Login` credential (netbanking)
- One `Mobile Banking / App PIN` credential (login PIN + transaction PIN)

**Model:**
- A Credential Group has a **Name** and an **Icon**, and is common to the whole organisation with
  the same visibility and rights as folders, including the private setting (§5.1).
- A credential's **Credential Group** is independent of its **Folder** — both are optional and
  can be set at the same time. Folder answers "where do I file this"; Credential Group answers
  "which real-world account/entity does this belong to." A credential can belong to at most
  one Credential Group at a time (not nested; flat membership).
- A Credential Group can be shared as a whole, with the same rules as a folder (§7.3).

---

## 6. Encryption & Security Architecture

### 6.1 Encryption Model: Zero-Knowledge, Client-Side

The server stores only encrypted ciphertext. It never has access to:
- The master password
- The derived encryption key
- Any plaintext credential data

### 6.2 Key Derivation
- **Algorithm:** PBKDF2-SHA256 (NIST SP 800-132 recommended parameters).
  Argon2id was the original v1.0 target but was dropped because a compatible WASM build
  wasn't available for the project's Vite 6 toolchain at implementation time; revisit when
  browser-native Argon2id (or a maintained WASM build) becomes practical — the key-derivation
  call is isolated in `crypto.ts` so swapping the algorithm later is a contained change.
- **Parameters:** 600,000 iterations, SHA-256, 256-bit derived key.
- **Input:** master password + user-specific random salt (stored server-side, `KeyDerivationSalt`).
- **Output:** 256-bit symmetric encryption key (non-extractable `CryptoKey`, held in memory only, cleared on logout).

### 6.3 Credential Encryption
- **Algorithm:** AES-256-GCM (authenticated encryption — provides both confidentiality and integrity)
- Each credential record is encrypted as a **single JSON blob** on the client before transmission.
- A unique random **IV/nonce** is generated per encryption operation.
- The encrypted blob, IV, and authentication tag are stored together in the database.

### 6.4 Key Hierarchy for Sharing
To enable sharing without exposing the master key:
- Each user has an **asymmetric RSA-OAEP-2048 key pair** (2048 chosen over 4096 for browser
  key-generation performance; private key encrypted with the derived symmetric key before storage).
- Each credential already has its own random **AES-256 credential key**, wrapped (encrypted)
  with the owner's RSA public key. Sharing re-wraps that same credential key with the
  recipient's RSA public key (envelope encryption) — the underlying AES key and ciphertext
  never change, only who can unwrap the key changes.

### 6.5 Transport Security
- **TLS 1.2+ required** in production; TLS 1.3 preferred.
- HSTS header enabled in production.
- HTTP acceptable in development environment only.

### 6.6 Password Strength
- All password-type fields display a **real-time strength meter** (entropy-based, e.g., using zxcvbn library).
- Strength levels: Very Weak / Weak / Fair / Strong / Very Strong.
- Weak passwords are flagged with a warning (not blocked, to allow legacy credentials).

### 6.7 Clipboard Protection
- When a user copies a credential value, the clipboard is **automatically cleared after 30 seconds** (configurable by admin).
- A visible countdown timer is shown in the UI after copy.
- Copy actions are logged in the audit trail.

### 6.8 Database Protection
- The SQL Server connection string is stored in an encrypted configuration source (e.g., Windows DPAPI or ASP.NET Core Data Protection).
- Encrypted fields in the database: all credential data columns (stored as encrypted blobs).
- Plaintext in the database: user IDs, usernames, email addresses, salts, public keys, folder/group metadata, audit log entries.

### 6.9 Additional Security Measures
- **Content Security Policy (CSP)** headers on all pages.
- **CORS** restricted to the application's own origin.
- **Anti-CSRF** tokens on all state-changing requests.
- **Input validation** on all API endpoints (server-side).
- All dependencies audited; **no eval() or dynamic script execution** in frontend.
- Passwords hashed server-side with **BCrypt** (login password separate from master password).

---

## 7. Credential Sharing

### 7.1 Individual Sharing
- A user can share any credential they own with another specific user.
- Share options:
  - **Permission:** follows the recipient's role (§3.2): Read-only views, Maintainer also edits,
    Admin also shares and deletes
  - **Duration:** Share indefinitely, or set an expiry date/time for the share
  - **Until Changed:** Share is automatically revoked if the credential is modified by the owner
- The recipient receives an in-app notification and email.
- The credential appears for the recipient in its common folder / credential group.
- An edit by anyone allowed to make it reaches the owner and all other recipients. An edit based
  on an outdated copy is refused rather than overwriting the newer one.

### 7.2 Revocation
- Owner can revoke any share at any time.
- Share automatically expires per the configured duration.
- If "Until Changed" is selected, modifying the credential removes access for all such share recipients
  (except the one who made the change).

### 7.3 Sharing Folders, Credential Groups and Teams
- **With a user:** anyone can share a folder (with its subfolders) or credential group. It covers
  only the sharer's own credentials in it, now and later; other people's stay hidden.
- **With a team:** only an Admin can start or stop it. It works both ways: every member sees all
  members' credentials in it, now and later.
- Private subfolders are left out. An end date is possible; "Until Changed" is for single
  credentials only. Rights follow each recipient's role (§3.2).
- Moving a credential in or out, or joining or leaving the team, changes access to match. A move by
  a non-Admin that would show other people's credentials to someone new is refused.
- Stopping a folder or group share with a user removes everything of the sharer's in it from that
  user, including credentials shared one by one. Only access through a team or another shared
  folder or group stays.
- Access that comes from a folder, group or team can't be edited or revoked per credential.
- The server can't share a credential by itself (§6.1): only the owner's app can encrypt its key for
  a new recipient. So each owner's credentials are shared when their app is next unlocked, and the
  app tells them.
- Shares made before this feature stay as they were; share the folder again to include new ones.

---

## 8. Audit Log

### 8.1 Events Tracked
All the following events are logged with: **timestamp, user, IP address, credential/resource ID, and action detail**.

| Category | Events |
|----------|--------|
| Authentication | Login success, login failure, logout, session expiry |
| Credential Access | View credential, copy password, copy field, view attachment |
| Credential Changes | Create, edit, delete credential; add/remove attachment; add/remove custom field |
| Sharing | Share created, share revoked, share accessed by recipient, share expired |
| Group Management | Group created/deleted, member added/removed |
| User Management | Registration, approval, deactivation, password change, master password change |
| Admin Actions | Settings changes, user role changes |
| Backup | Export backup created, import performed |

### 8.2 Audit Log Access
- Admins have access to the full organization-wide audit log.
- Users can view their own activity log.
- Audit log is **append-only** — cannot be modified or deleted through the UI.
- Filterable by: user, date range, credential, event type.
- Exportable to CSV by admins.

---

## 9. Expiry & Alerts

### 9.1 Credential Expiry
- Any credential can have an optional **expiry date**.
- Certificate type automatically parses the expiry from the uploaded certificate file.

### 9.2 Alert Display
- The **home/dashboard page** shows two alert sections:
  - **Expired:** Credentials where expiry date has passed (shown in red).
  - **Expiring Soon:** Credentials expiring within the next **30 days** (shown in amber; threshold configurable by admin).
- Alerts show: credential name, type, folder, expiry date, and quick-action buttons.

### 9.3 Email Notifications for Expiry
- Email sent to the credential owner at: **30 days, 14 days, 7 days, 1 day** before expiry.
- Additional email on the day of expiry.
- Admin receives a daily digest of all expiring/expired credentials across the organization.

---

## 10. Password Generator

- Accessible from any password field and as a standalone tool in the app.
- Configurable options:
  - **Length:** 8–128 characters (default: 20)
  - **Character sets:** Uppercase, lowercase, numbers, symbols (each toggleable)
  - **Exclude ambiguous characters** (e.g., `0`, `O`, `l`, `1`)
  - **Exclude specific characters** (user-defined exclusion list)
  - **Passphrase mode:** Generate word-based passphrase (e.g., `correct-horse-battery-staple`) with configurable word count and separator
- Generated password is shown with strength meter.
- One-click copy with clipboard auto-clear.
- Generated password can be directly applied to the current credential field.

---

## 11. Search & Discovery

- **Global search bar** accessible from all pages (keyboard shortcut: `Ctrl+K` / `Cmd+K`).
- Searches across: credential name, username, URL, tags, folder name, notes, custom field labels.
- Encrypted values (passwords, keys) are **not searchable** by design (zero-knowledge).
- Search results show: name, type icon, folder, last modified date.
- Filters: by type, by tag, by folder, by group, by expiry status, by owner.
- Results update in real-time as the user types.

### 11.1 Smart "Open" Links

Wherever a field's value is directly launchable, the UI shows an inline open-action icon
next to it (in both the credential form and the read-only detail view). What's offered is
scoped to what actually works reliably in a browser — researched against the IANA URI scheme
registry and current browser behavior:

| Scheme | Used for | Reliability |
|---|---|---|
| `http(s)://` | Website Login URL; Network Device IP when Protocol = Web (guesses `https` only when the port is 443, `http` otherwise) | **Reliable** — native browser navigation, opens in a new tab. |
| `mailto:` | Recovery Email fields, Email Account address | **Reliable** — one of the browser-safelisted schemes; opens the OS default mail client. |
| `tel:` | Recovery Phone, Mobile Banking mobile number | **Reliable** on mobile; a no-op on most desktops without a calling/VoIP app registered, but harmless. |
| `ssh://` | SSH Key host (combined with the Username field if set); Network Device IP when Protocol = SSH | **Best-effort** — a valid URI scheme, but neither Chrome nor Edge/Firefox ship a built-in handler. Only works if the user has registered a local handler (e.g. the Windows OpenSSH registry method, or a tool like PuTTY that registers itself). Clicking it is harmless when nothing is registered — the browser just does nothing or shows its own "can't open this link" prompt. |
| `telnet://` | Network Device IP when Protocol = Telnet | **Best-effort**, same caveat as `ssh://` (RFC 4248; modern browsers dropped native telnet support and require an external handler). |

No link is offered for fields where there's nothing meaningful a browser could launch (Wi-Fi
credentials, database connection strings, card numbers, etc.) — `registerProtocolHandler()`
only lets *websites* register as handlers for schemes like `mailto`/`tel`; it has no bearing on
launching local desktop apps (SSH clients, RDP, etc.) from a web page, so those remain
best-effort links dependent on the user's own OS configuration.

---

## 12. Backup & Restore

### 12.1 Export (Backup)
- Admin or user can export an **encrypted backup file** (`.xcred` format, a structured JSON bundle encrypted with AES-256-GCM).
- The backup is encrypted with the user's master password (or an admin-defined backup passphrase).
- Export includes: credentials, folders, tags, custom fields, attachment metadata (optionally attachment files).
- Audit log entry is created for every export.

### 12.2 Import (Restore)
- Import from a `.xcred` backup file.
- Passphrase-protected import; decryption happens client-side.
- Import preview shows what will be restored before confirming.
- Duplicate detection: user can choose to skip, overwrite, or create new on conflict.

---

## 13. Email Notifications

### 13.1 Notification Events
| Event | Recipient |
|-------|-----------|
| New share received | Share recipient |
| Share revoked | Share recipient |
| Share expired | Share recipient + owner |
| Credential expiring (30/14/7/1 day) | Credential owner |
| Credential expired | Credential owner |
| Daily expiry digest | Admin |
| Account approved | New user |
| Account deactivated | Affected user |
| Login from new IP address | Account owner |
| Multiple failed login attempts | Account owner + admin |

### 13.2 Email Configuration
- SMTP configuration managed by admin in application settings.
- Email templates are HTML with plain-text fallback.
- Users can opt out of non-critical notifications (expiry reminders) from their profile.
- All security alerts (failed logins, new IP) are mandatory and cannot be opted out.

---

## 14. Home / Dashboard

The home page shows:
- **Expiry Alerts panel:** expired and expiring-soon credentials (Section 9.2)
- **Recent Activity:** last 10 actions by the logged-in user
- **Quick Stats:** total credentials, shared with me, groups I belong to
- **Recently Accessed Credentials:** quick re-access
- **Pending Shares:** shares awaiting acceptance (if applicable)
- **Search bar** prominent at top

---

## 15. Frontend Architecture

| Attribute | Decision |
|-----------|----------|
| Framework | **React** (latest stable) with **TypeScript** |
| Build Tool | **Vite** |
| UI Component Library | **shadcn/ui** (Tailwind CSS-based; accessible, customizable) |
| State Management | **Zustand** (lightweight, suitable for 10–15 user app) |
| Routing | **React Router v7** |
| HTTP Client | **Axios** with interceptors for auth token handling |
| Crypto | **Web Crypto API** (native browser; no third-party crypto lib) |
| Password Strength | **zxcvbn** library |
| Form Handling | **React Hook Form** + **Zod** validation |
| Icons | **Lucide React** |
| Notifications | **React Hot Toast** |

### 15.1 Key UI Screens
1. Login / Register
2. Dashboard / Home (expiry alerts, recent activity)
3. Credential List (browse, filter, search)
4. Credential Detail / View
5. Credential Create / Edit
6. Password Generator (modal + standalone page)
7. Folder Management
8. Groups Management
9. Sharing Management
10. Profile & Settings (session, notifications, master password change)
11. Admin Panel (users, audit log, org settings, SMTP config)
12. Audit Log Viewer
13. Backup & Restore

---

## 16. Backend Architecture

| Attribute | Decision |
|-----------|----------|
| Framework | **ASP.NET Core 9** (latest LTS) |
| API Style | **REST** (JSON) |
| Authentication | **JWT** (access token, short-lived) + **Refresh Token** (HTTP-only cookie) |
| ORM | **Entity Framework Core 9** |
| Validation | **FluentValidation** |
| Email | **MailKit** (SMTP) |
| Logging | **Serilog** (structured logging to file + optional DB sink) |
| API Docs | **Scalar** (OpenAPI/Swagger) |

### 16.1 API Design Principles
- All endpoints require authentication except `/auth/login` and `/auth/register`.
- Credentials returned from the API are always in **encrypted ciphertext** — the server never decrypts them.
- Pagination on all list endpoints (cursor-based for audit log, offset for credentials).
- Consistent error response format: `{ "error": { "code": "...", "message": "..." } }`.

---

## 17. Database Architecture

| Attribute | Decision |
|-----------|----------|
| Database | **SQL Server LocalDB** (development/initial) for the hosted IIS deployment; **SQLite** for the self-contained portable distribution (see below) |
| Migration Path | Designed for **full SQL Server** or **Azure SQL** with no code changes |
| ORM | EF Core 10 with code-first migrations |
| Sensitive Columns | All credential data stored as **encrypted NVARCHAR(MAX)** blobs |

### 17.0 Portable / SQLite Option

Alongside the hosted SQL-Server/IIS path (§18), XCred also ships as a **self-contained
portable build**: a single-file, self-contained executable that needs no IIS, no
separately-installed .NET runtime, and no SQL Server — it uses SQLite as an embedded,
file-based database instead. This is an additive second mode, not a replacement; the
existing SQL-Server-backed installer continues to work unchanged.

- `Database:Provider` config key (`"SqlServer"` default, or `"Sqlite"`) selects the
  active EF Core provider at startup. `AppDbContext` is shared by both; a thin
  `SqliteAppDbContext` subclass exists solely so EF Core can scope each provider's
  migrations independently (`Data/Migrations/` for SQL Server, `Data/Migrations/Sqlite/`
  for SQLite) — both are generated from the same entity model and stay in sync by
  construction.
- The SQLite database is a single file (`data/xcred.db`) stored next to the
  application, requiring no separate database server or service.
- An admin-only **System Backup** feature (distinct from the existing per-user
  Backup & Restore in §12) exports every table in the instance — all users, credentials,
  folders, tags, groups, shares, and audit logs — as a portable, engine-agnostic JSON+zip
  archive. Restoring that archive onto a fresh instance (of either provider) reconstructs
  the whole instance, including original login-password hashes and RSA key material, so
  it doubles as a SQL-Server-to-SQLite (or SQLite-to-SQL-Server) migration tool for
  cloning an entire deployment onto different hardware.

### 17.1 Core Tables (Logical)
- `Users` — id, username, email, password_hash, salt, public_key, encrypted_private_key, created_at, is_active, role
- `Credentials` — id, owner_user_id, type, name_encrypted, data_encrypted, iv, auth_tag, folder_id, expiry_date, created_at, updated_at
- `Folders` — id, user_id (creator)/group_id, name, parent_folder_id, is_private
- `CredentialGroups` — id, name, icon, owner_user_id (creator), team_group_id, is_private, created_at, updated_at (see §5.4)
- `Tags` — id, name, color, user_id
- `CredentialTags` — credential_id, tag_id
- `CredentialAttachments` — id, credential_id, filename_encrypted, data_encrypted, iv, size, mime_type_encrypted
- `CredentialCustomFields` — id, credential_id, label_encrypted, value_encrypted, field_type
- `Groups` — id, name, description, created_by, shares_everything
- `GroupMembers` — group_id, user_id, role (admin/member)
- `SharedCredentials` — id, credential_id, shared_by, shared_with_user_id/group_id, permission, expires_at, until_changed, is_automatic, encrypted_key_for_recipient
- `ShareRules` — id, folder_id or credential_group_id, user_id or team_id, shared_by, expires_at, created_at (see §7.3)
- `AuditLogs` — id, timestamp, user_id, ip_address, action, resource_type, resource_id, detail
- `Sessions` — id, user_id, refresh_token_hash, expires_at, ip_address, user_agent
- `NotificationSettings` — user_id, preferences (JSON)
- `AppSettings` — key, value (org-level config: SMTP, session timeout, clipboard timeout, expiry warning days)

### 17.2 Migration Strategy
- EF Core migrations are environment-aware.
- Connection string is configurable via environment variable or encrypted config.
- Moving from LocalDB to SQL Server: change connection string only — no schema changes required.
- The SQLite provider (§17.0) maintains its own, separately-scoped migration history
  generated from the same entity model, so both providers apply schema changes
  independently without affecting one another.
- Moving data between providers (e.g. an existing SQL-Server instance onto the portable
  SQLite build, or vice versa) uses the System Backup export/restore feature (§17.0), not
  a connection-string change — the two engines don't share a wire format, so migration is
  done at the application/data level rather than the database level.

---

## 18. Deployment

XCred ships in two supported modes: the original hosted IIS/SQL-Server deployment, and a
self-contained portable build. Both are maintained; the portable mode does not replace
the hosted one.

### 18.1 Hosted (IIS / SQL Server)

| Attribute | Value |
|-----------|-------|
| Web Server | **IIS on Windows Server** |
| App Model | ASP.NET Core hosted as IIS site (in-process hosting) |
| Frontend | React SPA served as static files from `wwwroot` (or separate IIS site) |
| HTTPS | Enforced in production via IIS + SSL certificate (Let's Encrypt or org cert) |
| Development | HTTP permitted; optional self-signed cert suggestion via `dotnet dev-certs` |
| Environment Config | `appsettings.Production.json` + environment variables; secrets via Windows DPAPI or IIS app pool identity |

Provisioned via the Inno Setup installer (`installer/setup.iss`), which installs IIS,
the .NET Hosting Bundle, and SQL Server Express/LocalDB, then wires up an IIS site.

#### 18.1.1 Development HTTPS (Optional Suggestion)
Run once to trust a self-signed cert in development:
```bash
dotnet dev-certs https --trust
```
This enables HTTPS in dev without any manual certificate management.

### 18.2 Portable (Self-Contained, No IIS/SQL Server)

| Attribute | Value |
|-----------|-------|
| Runtime | Self-contained single-file executable (`win-x64`) — bundles the .NET runtime, no separate install required |
| Database | SQLite (§17.0), a single file stored next to the application |
| Web Server | Kestrel only, listening directly on `http://localhost:1507` — no IIS |
| Distribution | Unzip anywhere and run `Start-XCred.bat`; the app opens in the default browser |
| Background operation | Optional one-time `Install-Service.ps1` registers XCred as a Windows Service (`XCredVault`) so it survives closing the console window or logging out; `Uninstall-Service.ps1` reverses this |
| Environment Config | `appsettings.Portable.json`, baked into the published output as the sole `appsettings.json` — no environment variables required |
| Secrets | JWT signing secret is generated randomly on first boot and persisted to `data/jwt-secret.txt` so restarts don't invalidate existing sessions |
| Platforms | Windows only (v1) |

Produced via `scripts/publish-portable.ps1`, which builds the React frontend, publishes
the API with the `Portable` publish profile (`SelfContained`, `PublishSingleFile`), and
assembles the launcher scripts and README into a distributable folder. See
`docs/deployment/portable.md` for the end-user walkthrough.

---

## 19. Future Considerations (Out of Scope — v1)

The following are **not in scope for v1** but should be kept in mind during architecture decisions:

| Feature | Notes |
|---------|-------|
| MS Teams Integration | Notifications/alerts via Teams webhook or Teams bot; design notification system to be provider-agnostic |
| Browser Extension | Auto-fill support; keep API auth stateless to support extension clients |
| Mobile App | REST API design supports future mobile clients |
| Full SQL Server / Azure SQL | Already accounted for in DB design |
| TOTP / MFA | Authentication layer should allow adding a second factor later |
| LDAP / AD Integration | User provisioning; auth layer should be abstractable |
| Slack / Webhook Notifications | Notification service should be pluggable |

---

## 20. Non-Functional Requirements

| Requirement | Target |
|-------------|--------|
| Response Time | API responses < 300ms (p95) for non-crypto operations |
| Availability | 99.5% uptime (IIS on Windows Server, no HA required for v1) |
| Scalability | Support 10–15 concurrent users comfortably; architecture allows horizontal scale later |
| Security | OWASP Top 10 compliance; zero-knowledge by design |
| Accessibility | WCAG 2.1 AA — keyboard navigable, screen-reader friendly |
| Browser Support | Latest 2 versions of Chrome, Firefox, Edge, Safari |
| Audit Retention | Audit logs retained for minimum 1 year |
| Backup | Organization-level encrypted backup exportable on demand |
| Data Loss | No plaintext credential data recoverable from DB, logs, or server memory |

---

## 21. Assumptions & Constraints

- Users are responsible for remembering their master password — there is no recovery mechanism (zero-knowledge by design).
- The application assumes a trusted internal network for IIS deployment; network-level controls (firewall, VPN) are managed externally.
- Email delivery requires a reachable SMTP server configured by the admin.
- SQL Server LocalDB is suitable for the initial user count; scaling beyond ~50 users or high-frequency access should prompt migration to full SQL Server.
- File attachment storage is in the database as encrypted blobs for v1 (simplicity); a file system or blob storage backend may be preferable at higher volumes.
- The portable/SQLite build (§17.0, §18.2) targets small, single-instance, single-machine
  deployments (a team lead's own workstation, a USB drive, an offline demo) — it is not
  intended to replace the hosted SQL-Server path at the ~10-50 concurrent-user scale
  those NFRs (§20) target. SQLite serializes writes at the file level, so it is
  appropriate for light concurrent use, not high-frequency multi-user access.
- The portable build serves plain HTTP on localhost by design (no IIS/reverse-proxy in
  front of it); users who expose it beyond localhost are responsible for their own
  transport-layer protection (e.g. a reverse proxy with TLS) — the zero-knowledge
  encryption model means credential data itself is never sent or stored in plaintext
  regardless of transport.

---

## 22. Open Items (To Confirm Before Development)

| # | Item | Default Assumed |
|---|------|-----------------|
| 1 | Session inactivity timeout value | 15 minutes |
| 2 | Clipboard auto-clear timeout | 30 seconds |
| 3 | Expiry warning window | 10 days |
| 4 | Max file attachment size | 10 MB |
| 5 | Admin-approved registration vs. fully open self-register | Admin approval required |
| 6 | Whether users must accept a share or it is granted immediately | Granted immediately, with notification |
| 7 | Whether edit-permission shares are in scope for v1 | Read-only for v1; since then decided by the recipient's role (§3.2) |
| 8 | Color/branding preferences for the UI | dark themed colors with violate as primary colour |
| 9 | Application name / logo | XCred (confirm) |

---

*End of Requirements Document v1.0*
