# Production data and operations

The existing Render service, Neon PostgreSQL database and password login remain in use. No paid services are added. Source files are public; records, connection strings, encryption keys and dumps must remain outside Git.

## Directory

`GET /api/farmers` accepts `q`, `scope=registered|demo|all`, `status=pending_verification|active|inactive|suspended`, `review=all|open|clear`, exact case-insensitive `county`/`location`, `sort=created_at|customer_id|full_name|registration_date|status`, `direction=asc|desc`, `page` and `page_size` (1–500; default 50). Unknown values return 400. Free text is literal, case-insensitive substring search: `%`, `_` and backslash are not wildcard operators. Existing review searches such as `3 open` and `No open notes` are supported. All results are reachable through pages; counts are computed over the entire filtered set in the same database snapshot as the page.

The current toolbar retains its search and Show controls, with Needs review as a Show option and a Sort selector using the existing styling. Previous/Next controls appear only for multiple pages. Numeric Farmer ID sorting remains correct beyond four digits. UUID breaks sort ties. The active sort remains in place after edits. There is no 200-record truncation.

The stored search document automatically follows edits and has a PostgreSQL trigram index. Structured predicates are separate from free text. See [PostgreSQL trigram indexing](https://www.postgresql.org/docs/18/pgtrgm.html).

## Classification and verification

Gender is stored as `not_verified` for existing farmers until an administrator checks a registration document or confirms it with the farmer. The edit form requires that source when changing gender to Male or Female and records the verification time. Directory search and the structured Gender filter are available in both portals; Operations can only read the approved gender value.

Farmer photographs use the separate `farmer_photographs` table, keyed by the immutable farmer UUID. The image is stored as binary (`bytea`), not as base64 in the `farmers` row or on Render's temporary filesystem. Uploads are limited to 2 MB and JPEG, PNG or WebP; the server checks file signatures and serves images only through session-protected photo endpoints. Operations can view photos for registered farmers but cannot upload, replace or remove them. The encrypted PostgreSQL backup includes this table, so verify photographs during recovery alongside farmer records. Removing a photograph deletes its current image from the live table; retained encrypted backups may still contain earlier images.

Migration 010 adds `record_kind=registered|demo`; all new registrations default to registered. Only the five known fixed-UUID demo fixtures are backfilled as demo. Registered-by text no longer determines classification. Existing Farmer IDs, UUIDs, registration data, contacts, payment records, consent and verification evidence remain intact. Classification and Farmer IDs cannot be changed through ordinary edits.

Active status requires national ID, KRA PIN and registration date, all seven latest verification answers confirmed, a verified active payment profile, explicit current unwithdrawn consent and no high-priority open cleaning notes. Verification captures the exact identity and payment details checked; changing those details makes old verification insufficient. Existing historical verification remains unchanged and can be reaffirmed through Edit farmer, which appends evidence. Communications consent remains optional.

Checks run at transaction end, so the existing form can save status, payment and evidence together. An active farmer's evidence cannot be weakened without also moving the farmer to a non-active status. Failed checks roll back the whole edit and return an actionable message. [PostgreSQL deferred constraint triggers](https://www.postgresql.org/docs/current/sql-createtrigger.html) enforce this even for direct database writes.

## Authentication

The administrator login requires username `admin` and the existing `CMS_PASSWORD`; its `/api/farmers` endpoints and permissions are unchanged. A separate Operations Viewer account requires username `operations` at `/operations/login` and receives its own `satima_viewer_session` cookie. Viewer sessions cannot access administrator APIs; administrator sessions do not automatically grant viewer access. Sessions last up to 30 days (`AUTH_SESSION_DAYS`), survive restarts, rotate on repeat login and are revoked on logout. Changing any configured username or password signs every account out as soon as the service restarts with the new value, and restoring an earlier password does not revive earlier sessions. Never point another copy of the app at the production database: different credentials there would sign everyone out. Cookies are Secure on the hosted site, HttpOnly and SameSite=Strict. Same-origin checks, parameterized queries, restricted database grants, security headers, bounded login/session maps and HTTP timeouts remain enabled. The server does not trust arbitrary forwarded IP headers for rate limiting.

Set `VIEWER_USERNAME=operations` and `VIEWER_PASSWORD_HASH` together as private Render environment variables to enable viewer sign-in. Generate a random password of at least 24 characters and create its salted scrypt hash with `hashViewerPassword` from `app/security.mjs`; keep the plaintext password in an owner-controlled password manager or private file outside Git. Never set a plaintext viewer password in Render or commit either value. If the two variables are missing, `/operations/login` remains available but sign-in returns a configuration error. Updating the hash invalidates old credentials after the service restarts.

Operations Viewer APIs are under `/api/operations`. Directory and detail responses select only approved columns from PostgreSQL, exclude demo records, and omit National IDs and KRA PINs. Standard viewer responses also omit registration evidence; the separately credentialed elevated registration viewer can access only the explicitly approved evidence routes. Viewer searches operate only on permitted fields. All viewer mutation requests return 403. The Operations Portal shows Farmers, Customers and Distributors; the latter two remain empty until actual data modules are implemented. Both roles use the same production PostgreSQL database, with no duplicate records. Migration 013 adds gender evidence and the protected photograph table.

An optional, separately credentialed elevated read-only Operations account remains supported for session compatibility, but registration documents and evidence are now Administrator Portal-only. Configure `REGISTRATION_VIEWER_USERNAME` and `REGISTRATION_VIEWER_PASSWORD_HASH` together in Render only if the role is needed for other approved read-only workflows. Operations users can view the structured farmer profile fields needed for field work, including farmer ID, address, next of kin, M-Pesa profile and registered-by information. National ID and KRA PIN are administrator-only: Operations directory, profile and registration-detail APIs omit both fields, Operations cannot search by KRA PIN, registration document/PDF routes are blocked, and KRA verification routes are blocked. Only the Administrator Portal can perform KRA verification or access original registration evidence. Both accounts use the same login page, but sessions carry different server-side permissions. No Operations response contains National IDs, KRA PINs, consent evidence, verification notes or form transcriptions. Every structured profile read inserts a farmer ID, account username and timestamp into `farmer_sensitive_access_events`; the application role may insert these entries but cannot read, change or delete them. The Admin CMS is unchanged; neither Operations account can call write endpoints. Migration 014 adds only this access log table. The database currently stores signed names and signature methods, not signature image files; the portal displays `Not Recorded` for absent image evidence and never constructs one from a transcription.

Future enhancements: individual named staff accounts, per-user audit identity, finer permissions, MFA, password recovery, durable sessions and shared rate limiting. The current administrator password and single viewer account identify roles, not individual staff members. The application database role still has the grants needed for administrator edits, so viewer read-only access is enforced by server routes and projections; a separate database credential for viewer queries is a future defense-in-depth improvement.

## Encrypted Neon backups

`app/scripts/backup-hosted.mjs` streams PostgreSQL 18 custom-format dumps directly into AES-256-GCM encryption. A private random 32-byte key and unique IV are used; the archive header is authenticated. Plaintext dumps are never written by this tool. The archive is decrypted to the end, authenticated and checked for the PostgreSQL archive header before a SHA-256 sidecar is created. That does not prove it can be restored; only a restore test does. Files use mode 0600. TLS certificate verification is required for the owner connection.

The Mac's private `data/private/cloud/backup-config.json` identifies the owner connection, key file and backup directory. A user LaunchAgent runs `app/scripts/run-hosted-backup.mjs` every 24 hours while the Mac is available. Docker Desktop must be running. A sleeping, powered-off or offline Mac cannot provide an always-on backup guarantee. Review the private job logs and back up manually before every production migration.

Manual run:

```sh
BACKUP_CONFIG_FILE=/absolute/private/backup-config.json node app/scripts/run-hosted-backup.mjs
```

The key is separate from the encrypted archives. Keep an additional owner-controlled copy of both archives and the key on separate encrypted storage; losing the key makes archives unrecoverable. Do not email keys, place them in GitHub, or store them as frontend/Render application secrets. Current archives are retained; no automatic deletion or paid storage is introduced.

## Recovery procedure

1. Stop planned deployments and preserve the current database; do not reset, overwrite or delete production data.
2. Select a verified `.dump.enc` archive and compare its SHA-256 with its sidecar. Supply its private key through `BACKUP_KEY_FILE` and run `node app/scripts/backup-hosted.mjs verify /private/archive.dump.enc`.
3. Start a disposable local PostgreSQL 18 container named `satima-restore-test-` followed by eight lowercase hexadecimal characters. Wait for TCP readiness, then create an empty `satima_restore` database. Use a private random test password in the environment, not command arguments.
4. Run `node app/scripts/backup-hosted.mjs restore-isolated /private/archive.dump.enc CONTAINER_NAME`. It only targets a disposable local container and does not overwrite a live database. Neon backups contain a Neon-only column setting (`pg_attver`) that standard PostgreSQL rejects, so do not run `pg_restore` directly: this command leaves that setting out and nothing else. If a restore fails, nothing is saved; set `BACKUP_ERROR_FILE` to a private path to see PostgreSQL's message. `node app/scripts/test-restore.mjs` tests the command with synthetic data.
5. Compare counts and canonical hashes of all data tables, farmer IDs, registration fields, contacts, consent, verification, payments, cleaning notes, audit history and the Farmer ID sequence. Record verification privately. An archive-list check alone is not a restore test.
6. For actual production recovery, prepare a separate empty destination database, transfer the validated restored database over verified TLS, then run `node app/scripts/migrate-hosted.mjs`, which applies any later migrations and restores every app privilege from `database/grants/satima_app.sql` (backups do not contain privileges). Verify every table before an owner-approved switch of Render's DATABASE_URL. Keep the original database for investigation. Production replacement is a separate explicit recovery decision.
7. After a successful test, remove only the disposable container and its test volume. Retain the encrypted source backup and private verification report.

The pre-migration production backup was restored in a disposable database and every row across all nine original tables plus the Farmer ID sequence was compared. This exercises recovery without creating test records in production.

## Supply names that differ from the directory

An import links a phone match only when the name is the farmer's directory name or an approved spelling. Links made by earlier imports are not treated as proof. Before the next import, list the differences with `node app/scripts/review-supply-names.mjs list /private/names.json`, have someone who knows the farmers set each decision, then run `approve` with `--reviewer`. Unapproved names stay unlinked and marked for review. Each file is valid only for the evidence and approval history it lists; after any change, including a withdrawal, it is refused and a new list must be reviewed. Change only `decision`: a decided entry is refused if any other field differs from the current list, or if it has no current list entry and review token. Active approvals stay on the list even when no current record supports them (`records` is 0), because imports still use them. `directory_phone` shows when the farmer has no usable phone to compare. To withdraw an approval, create a new list, mark the entry "different" and run `revoke`. Entries marked "different" are existing links that may be wrong; correct them separately with the owner.

## Rolling back the application

Releases from before migration 048 do not check credential generations. The database stays migrated, so sessions must be removed before such a release serves traffic:

1. In Render, suspend the web service so no process can create sessions.
2. Run `node app/scripts/revoke-sessions.mjs --confirm` with the private owner connection. It must report success.
3. Resume the service on the earlier release, then check that an old browser session is asked to sign in.

Do not skip step 2, even if no password changed. If a deploy that includes a changed password fails and Render keeps the earlier process, restart that service: its sign-ins are refused once newer credentials have been registered.

## Deployment checks

Run `node app/scripts/test-hosted.mjs`: it creates a disposable database, verifies fresh/repeated migrations and runs all automated suites, including more than 200 registrations, sorting, filters, literal search, activation safeguards, sessions, editing, consent/payment history and role restrictions. Test fixtures never enter the hosted or existing local CMS database.

Before migrations: take and restore-test an encrypted live backup, and rehearse the migrations on the restored copy; retain a private baseline. Apply numbered checksum-verified migrations as the schema owner, with lock and statement timeouts. Then deploy reviewed GitHub main to the existing Render service. Compare preserved data to the baseline and verify HTTPS login, pagination, search, sorting, filters, profiles and logout. A code rollback does not undo database writes; migration 010 is additive and the previous frontend can still load against the upgraded schema.
