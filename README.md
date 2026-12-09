# CFTaskTracker

CFTaskTracker is an open-source project and task tracker with a responsive Kanban board, workspaces, team invitations, and nested organization management.

## Start locally

Install Node.js 20.19 or newer, the stable Rust toolchain, and Docker Desktop with Docker Compose. On Windows, Rust is installed through rustup and may require the Visual Studio C++ build tools.

### First-time setup

From the project root, run:

```powershell
npm ci
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

The included `.env.example` settings and password are for local development only.

### Start the app

Start PostgreSQL, then start the frontend and Rust API:

```powershell
docker compose up -d postgres
docker compose ps
npm run dev
```

Wait for the `postgres` service to report `healthy` in `docker compose ps`. The frontend is at [http://localhost:3000](http://localhost:3000), and the API health endpoint is [http://localhost:5002/api/health](http://localhost:5002/api/health). The API applies SQLx migrations when it starts. PostgreSQL data persists in a Docker named volume; stopping the service does not remove it.

To stop the app, press `Ctrl+C` in the `npm run dev` terminal. To stop PostgreSQL while keeping its data, run `docker compose stop postgres`.

### Import an existing SQLite database

If you need to carry forward `database_dev.sqlite`, start PostgreSQL and run this once before creating application data in PostgreSQL:

```powershell
cargo run --manifest-path backend/Cargo.toml -- --import-sqlite database_dev.sqlite
```

The importer reads SQLite without modifying it and preserves users, credentials, workspaces, teams, memberships, sessions, invitations, projects, and tasks. It refuses to import into a PostgreSQL database that already has users or workspaces. Keep a separate backup of the SQLite file until you have checked the imported data.

## Project status

### Completed

- Replaced Create React App with React 19 and Vite, and added Biome for linting.
- Modernized the task tracker UI with light and dark themes, responsive layouts, and task drag-and-drop between statuses.
- Added account and workspace flows, team invitations and roles, and nested organization teams.
- Replaced the Express API with a Rust Axum service using SQLx and PostgreSQL.
- Added SQLx schema migrations and a one-time importer for the previous SQLite data.
- Added GitHub Actions checks, issue templates, in-app feature and bug request links, and deployment guidance.
- Added task essentials: issue types (Task/Bug/Story/Epic) with color-coded badges, labels (up to 10 per task), and real assignees with avatars.
- Added projects with create/rename/delete from the board header and board filtering by project.
- Added task comments, per-field activity history, subtasks with epic rollup progress, and sprints with a burndown chart (remaining vs. ideal, hover tooltip, accessible table view) plus a board sprint filter.
- Added personal access tokens for API authentication and optional SMTP delivery for workspace invitations.

### Current checkpoint and remaining work

Version 0.2.0 is tagged locally as the first public release (v0.1.0 was never tagged). The full verification suite passed on 2026-12-09: frontend lint and build, `cargo fmt` and `clippy -D warnings`, backend tests (3/3 against PostgreSQL), and the Playwright suite (7/7, including sprint-burndown end-to-end coverage).

Before a public production deployment, set `VITE_GITHUB_REPOSITORY_URL` to the real repository URL, configure PostgreSQL backups and restore procedures, and decide on email delivery for account recovery (no password-reset flow exists yet; invitations already support optional SMTP). Use a shared rate limiter before relying on request limits across multiple API instances. See [OPERATIONS.md](OPERATIONS.md) for deployment notes.

## Useful commands

```powershell
npm run lint
npm run verify
cargo fmt --manifest-path backend/Cargo.toml --all -- --check
cargo clippy --manifest-path backend/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path backend/Cargo.toml
```

## Feedback

Use the in-app **Request a feature** and **Report a bug** links. Set `VITE_GITHUB_REPOSITORY_URL` to the public repository URL when building for publication; its current fallback uses the placeholder `OWNER`. GitHub issue forms are in `.github/ISSUE_TEMPLATE/`.

## Deployment

The frontend and Rust API are separate deployable services. Set the frontend build-time variable `VITE_API_BASE` to the API URL. See [OPERATIONS.md](OPERATIONS.md) for the deployment outline.

## License

Released under the GNU General Public License v3.0. See [LICENSE](LICENSE).
