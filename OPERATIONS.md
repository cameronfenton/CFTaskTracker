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

## Before increasing traffic

- Enable scheduled, off-host PostgreSQL backups and verify a restore before storing important data.
- Apply schema changes through new, forward-only SQLx migrations and review migration behavior before production rollout.
- Add email delivery for invitations and account recovery.
- Keep API and frontend origins in deployment settings, never in committed secrets.
- Monitor API errors, database connections and size, response latency, and backup status.
