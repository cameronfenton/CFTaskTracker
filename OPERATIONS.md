# Deployment and operations

## Local production-style run

Build the React app, then deploy the generated `dist/` directory as a static frontend and run the Rust API separately.

## Render deployment outline

Create a managed PostgreSQL database and deploy two services from the same GitHub repository. Place the database and API in the same region.

### Rust API web service

- Runtime: Rust
- Root directory: `backend`
- Build command: `cargo build --release`
- Start command: `./target/release/cftasktracker-api`
- Health check path: `/api/health`
- Set `APP_ENV=production`, `APP_ORIGIN=https://<frontend-host>`, `TRUST_PROXY=true`, and `DATABASE_URL` to the managed PostgreSQL database's internal connection URL.
- The API applies SQLx migrations on startup. No API disk is required for database persistence.

### React static site

- Build command: `npm ci && npm run build`
- Publish directory: `dist`
- Set build-time values `VITE_API_BASE=https://<api-host>` and `VITE_GITHUB_REPOSITORY_URL=https://github.com/<owner>/CFTaskTracker`.
- Add a `/*` to `/index.html` rewrite if the host requires one for client-side routing.

Use HTTPS for both services. Configure `APP_ORIGIN` to the exact browser origin so CORS and invitation links use the correct host. For cookie-based sign-in, keep the frontend and API under the same site (for example, sibling subdomains of your own domain) or put them behind a same-origin reverse proxy.

Use the provider's internal database URL when the API and PostgreSQL are in the same region, and keep the database URL in the API service's secret environment settings. The API opens up to 10 PostgreSQL connections per instance, so check the database connection limit before scaling API replicas. The current request rate limiter is process-local; use a shared limiter such as Redis before relying on rate limits across multiple API instances.

For local development, copy `.env.example` to `.env`, then run `docker compose up -d postgres`. The PostgreSQL data is stored in a named Docker volume. To migrate the existing local SQLite database, follow the one-time import instructions in the README before starting the API.

## Email delivery (SMTP)

Email is optional and stays off until `SMTP_HOST` is set. Two flows use it:

- **Workspace invitations** — `POST /api/workspaces/{id}/invitations` sends the invite link by email and reports `"emailSent": true` on success; delivery failures are logged as warnings and never fail the request (the invite URL is always returned so an admin can share it manually).
- **Password resets** — `POST /api/auth/forgot-password` emails a single-use reset link (1-hour expiry). The endpoint returns an identical response whether or not the account exists, and without SMTP the link is only logged server-side, so set `SMTP_HOST` in any deployment where users should actually recover accounts.

Set these in the API environment (see `.env.example`):

- `SMTP_HOST` — relay hostname; presence of this variable activates email.
- `SMTP_PORT` — defaults to `587`.
- `SMTP_USERNAME` / `SMTP_PASSWORD` — optional; both must be present for credentials to be sent.
- `SMTP_FROM` — envelope sender, e.g. `CFTaskTracker <no-reply@example.com>`; falls back to `SMTP_USERNAME` and errors at startup if neither is set.
- `SMTP_STARTTLS` — defaults to `true`. Set `false` only for a plaintext local relay such as a containerized dev catcher (no TLS at all on the wire).

## Personal access tokens (PAT)

Users can mint API tokens for scriptable access. Only a SHA-256 hash is stored; the plaintext token is returned exactly once at creation.

```bash
# Create a token (session cookie auth) — save the "token" value, it is shown only once.
curl -s -X POST http://localhost:5002/api/tokens \
  -H "Content-Type: application/json" -H "Cookie: cf_session=<session>" \
  -d '{"name": "ci-script"}'

# Use it on any authenticated endpoint, via Bearer or the X-API-Token header.
curl -s http://localhost:5002/api/tasks?limit=10 \
  -H "Authorization: Bearer cft_<token>" -H "X-Workspace-ID: 1"

# List tokens (never includes plaintext) and revoke one.
curl -s http://localhost:5002/api/tokens -H "Cookie: cf_session=<session>"
curl -s -X DELETE http://localhost:5002/api/tokens/<id> -H "Cookie: cf_session=<session>"
```

A token takes precedence over a session cookie when both are present; an invalid or revoked token is rejected with `401` and never falls back to the cookie. `lastUsedAt` on the token listing updates on each authenticated request.

## Task attachments

Attachment bytes live on the API host's disk under `ATTACHMENTS_DIR` (default `attachments/`, relative to the API's working directory); PostgreSQL stores only metadata. The largest accepted upload is `ATTACHMENT_MAX_BYTES` (default 10 MiB, 100 MiB schema ceiling). Two deployment consequences:

- Back up `ATTACHMENTS_DIR` alongside the database — a database-only backup loses every attachment.
- Do not run multiple API replicas against separate local disks; attachments would be invisible across instances. Use a shared volume or keep a single instance until object storage replaces the local directory.

## Profile photos (avatars)

Avatar bytes live on the API host's disk under `AVATARS_DIR` (default `avatars/`, relative to the API's working directory); PostgreSQL stores only the stored filename and content type. Uploads are magic-byte verified (PNG, JPEG, WebP, GIF) and capped by `AVATAR_MAX_BYTES` (default 2 MiB). The same two deployment consequences as attachments apply:

- Back up `AVATARS_DIR` alongside the database and `ATTACHMENTS_DIR` — a database-only backup loses every profile photo.
- Do not run multiple API replicas against separate local disks; use a shared volume or keep a single instance.

Replacing or deleting a photo removes the previous file, but rows deleted by other means (for example a manual `DELETE FROM users`) will not, so reconcile the directory against the database if you ever edit it directly:

```bash
# Filenames on disk that no user row references.
comm -23 <(ls avatars/ | sort) <(docker exec cftasktracker-postgres-1 psql -U cftasktracker -d cftasktracker -Atc "SELECT avatar_stored_name FROM users WHERE avatar_stored_name IS NOT NULL" | sort)
```

Served avatars are authenticated by session cookie, so `<img>` tags work without a token, and responses carry `Cache-Control: private, max-age=3600`. The URL is stable, so the frontend appends a `?v=<nonce>` query parameter after every upload/replace/remove to bypass that cache.

## Database backups and restores

`scripts/backup-db.sh` writes a gzipped plain-SQL dump of the PostgreSQL database into `backups/` (gitignored) and prunes dumps older than `BACKUP_KEEP_DAYS` (default 14; `0` keeps everything). It verifies the archive with `gzip -t` before reporting success. Schedule it with cron or Task Scheduler — e.g. daily:

```bash
# crontab -e (or a scheduled task on Windows)
15 3 * * * cd /path/to/CFTaskTracker && ./scripts/backup-db.sh >> /var/log/cftasktracker-backup.log 2>&1
```

**Copy the dumps off-host** (rsync, rclone, object storage, or any second machine). A backup on the same disk as the database is not a backup. Back up `ATTACHMENTS_DIR` and `AVATARS_DIR` alongside the database — see the sections above; a database-only restore loses those files.

### Restoring

`scripts/restore-db.sh <dump.sql.gz> [target-database]` restores into the live database by default and refuses to run against it unless `RESTORE_FORCE=1` is set (stop the API first — no writers). The safe way to rehearse a restore, which OPERATIONS requires you to actually do before trusting backups:

```bash
docker exec cftasktracker-postgres-1 createdb -U cftasktracker cftasktracker_restore_check
RESTORE_DB=cftasktracker_restore_check ./scripts/restore-db.sh backups/<dump>.sql.gz
# compare row counts, then:
docker exec cftasktracker-postgres-1 dropdb -U cftasktracker cftasktracker_restore_check
```

The restore runs in a single transaction with `ON_ERROR_STOP=1`, so a corrupt dump fails loudly instead of leaving a half-restored database. This backup → scratch-restore → row-count-compare cycle was verified against the dev database on 2026-12-09.

## Before increasing traffic

- Enable scheduled, off-host PostgreSQL backups (and `ATTACHMENTS_DIR` / `AVATARS_DIR` backups) and verify a restore before storing important data.
- Apply schema changes through new, forward-only SQLx migrations and review migration behavior before production rollout.
- Replace the process-local rate limiter with a shared one (e.g. Redis) before running multiple API instances.
- Keep API and frontend origins in deployment settings, never in committed secrets.
- Monitor API errors, database connections and size, response latency, and backup status.
