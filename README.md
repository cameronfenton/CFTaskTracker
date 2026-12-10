# CFTaskTracker

An open-source project and task tracker: a responsive Kanban board with sprints and burndown charts, workspaces with teams and invitations, comments, attachments, and a Rust + PostgreSQL API. GPL-3.0-licensed, non-monetized, no telemetry.

![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue.svg)
![CI](https://github.com/cameronfenton/CFTaskTracker/actions/workflows/ci.yml/badge.svg)
![Rust](https://img.shields.io/badge/rust-stable-orange.svg)
![React](https://img.shields.io/badge/react-19-61dafb.svg)
![PostgreSQL](https://img.shields.io/badge/postgresql-18-336791.svg)

## Screenshots

> 📸 Screenshots are pending capture before publication. Planned: `docs/screenshots/board-light.png`, `board-dark.png`, `task-details.png`, `sprint-burndown.png` — capture them from a running instance with demo data, then uncomment.

<!--
![Board (light)](docs/screenshots/board-light.png)
![Board (dark)](docs/screenshots/board-dark.png)
![Task details](docs/screenshots/task-details.png)
![Sprint burndown](docs/screenshots/sprint-burndown.png)
-->

## Features

**Board & tasks**
- Kanban board with drag-and-drop across six statuses, search, and filters by project, sprint, issue type, assignee, and label
- Issue types (Task / Bug / Story / Epic) with color-coded badges, labels (up to 10 per task), and due dates
- Subtasks one level deep with epic rollup progress bars on parent cards
- Projects with create / rename / delete and board filtering
- Per-task comments with full field-by-field activity history
- File attachments per task (on-disk storage, configurable size limit, uploader-or-admin delete rule)

**Sprints**
- Sprints with planning / active / completed statuses and date windows
- Burndown chart per sprint (remaining vs. ideal line) with hover tooltip, direct labels, and an accessible table view
- Board sprint filter and sprint assignment from the task form

**Collaboration & accounts**
- Workspaces, team invitations with roles, and nested organization teams
- Self-service password reset (single-use emailed links, all sessions invalidated on completion)
- In-app notifications for assignments, comments on your tasks, and @mentions
- Light and dark themes, responsive layout down to mobile

**API & platform**
- Rust (Axum + SQLx) API on PostgreSQL 18 with forward-only SQLx migrations
- Personal access tokens (`cft_…`) with SHA-256 hash-only storage, usable on every authenticated endpoint
- Optional SMTP delivery for invitations and password resets (off until `SMTP_HOST` is set)
- CSV / JSON export of every task in a workspace (UTF-8 BOM CSV for Excel)
- Read-only SQLite importer to carry forward legacy data
- GitHub Actions CI: frontend build + audit, Rust fmt / clippy / tests against PostgreSQL

## Tech stack

| Layer    | Technology                                        |
| -------- | ------------------------------------------------- |
| Frontend | React 19, Vite, Biome, plain CSS, Playwright e2e  |
| API      | Rust, Axum, SQLx, lettre (SMTP), argon2id/scrypt  |
| Database | PostgreSQL 18 (Docker Compose for local dev)      |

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

### Add sample data (optional)

The app starts empty. If you want something on the board to look at, register an account and add data through the API — registration creates a default workspace, a "General" team, and a "My Tasks" project automatically. The examples below use placeholder data; swap in your own values. Passwords must be 12–128 characters.

```bash
# 1. Register (the response includes your user and active workspace id)
curl -s -c cookies.txt -X POST http://localhost:5002/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"name":"Demo User","email":"you@example.com","password":"change-me-12345"}'

# 2. (Optional) Create another project
curl -s -b cookies.txt -X POST http://localhost:5002/api/projects \
  -H "Content-Type: application/json" \
  -d '{"name":"Website refresh","description":"Launch-page improvements"}'

# 3. Create a sprint (dates are YYYY-MM-DD)
curl -s -b cookies.txt -X POST http://localhost:5002/api/sprints \
  -H "Content-Type: application/json" \
  -d '{"name":"Sprint 1","goal":"Ship the first iteration","startsOn":"2026-01-05","endsOn":"2026-01-16"}'

# 4. Add tasks. Statuses: Backlog, Waiting for Development, In Progress,
#    On Hold, Done Complete, Done Cancelled.
#    Priorities: Lowest, Low, Medium, High, Highest, Urgent.
#    Add "sprintId": <id from step 3> to assign a task to the sprint.
curl -s -b cookies.txt -X POST http://localhost:5002/api/tasks \
  -H "Content-Type: application/json" \
  -d '{"title":"Draft the wireframes","description":"Lo-fi sketches for the new launch page","status":"Backlog","priority":"High"}'
```

Sign in at the frontend with the email and password from step 1. When you're done exploring, `docker compose stop postgres` keeps the data for later; deleting the Docker volume (`docker compose down -v`) starts you fresh.

### Import an existing SQLite database

If you need to carry forward `database_dev.sqlite`, start PostgreSQL and run this once before creating application data in PostgreSQL:

```powershell
cargo run --manifest-path backend/Cargo.toml -- --import-sqlite database_dev.sqlite
```

The importer reads SQLite without modifying it and preserves users, credentials, workspaces, teams, memberships, sessions, invitations, projects, and tasks. It refuses to import into a PostgreSQL database that already has users or workspaces. Keep a separate backup of the SQLite file until you have checked the imported data.

## Configuration

Copy `.env.example` to `.env` and adjust. The variables that matter most:

| Variable                     | Purpose                                                              |
| ---------------------------- | -------------------------------------------------------------------- |
| `DATABASE_URL`               | PostgreSQL connection string                                         |
| `APP_ORIGIN`                 | Exact browser origin — drives CORS, invitation and reset links       |
| `TRUST_PROXY`                | Trust `X-Forwarded-For` for rate-limit keys behind a reverse proxy   |
| `SMTP_HOST` (+ friends)      | Activates invitation and password-reset email; off when unset        |
| `ATTACHMENTS_DIR`            | Where attachment bytes are stored (default `attachments/`)           |
| `ATTACHMENT_MAX_BYTES`       | Largest accepted upload (default 10 MiB)                             |
| `AVATARS_DIR`                | Where profile-photo bytes are stored (default `avatars/`)            |
| `AVATAR_MAX_BYTES`           | Largest accepted profile photo (default 2 MiB)                       |
| `VITE_API_BASE`              | API URL for the built frontend (empty for local dev)                 |
| `VITE_GITHUB_REPOSITORY_URL` | Public repo URL behind the in-app feature-request / bug-report links |

## Tests & verification

```powershell
npm run lint
npm run verify
cargo fmt --manifest-path backend/Cargo.toml --all -- --check
cargo clippy --manifest-path backend/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path backend/Cargo.toml   # needs PostgreSQL running
npm run playwright
```

Backend tests run against a `cftasktracker_test` database (see the CI workflow for the exact `DATABASE_URL` pattern). The auth rate limiter is in-memory: restart the API between repeated e2e runs or logins will start returning `429`.

## Project status

Version **0.4.0** is tagged locally. The full verification suite passed on 2026-12-09: frontend lint and build, `cargo fmt` and `clippy -D warnings`, backend tests (13/13 against PostgreSQL), a dedicated API smoke pass covering profiles and photos (`phase8-smoke.py`, 16/16) on top of the v0.3.0 feature smokes, and the Playwright suites (17 tests: board layout 12, sprint burndown 1, profiles and photos 4). See [CHANGELOG.md](CHANGELOG.md) for release history.

The repository is not published yet: creating the public GitHub repo, pushing, and cutting the GitHub Release await GitHub authentication. Before a public production deployment, also set `VITE_GITHUB_REPOSITORY_URL` to the real repo URL, configure PostgreSQL and `ATTACHMENTS_DIR` backups, and set `SMTP_HOST` so recovery and invitation emails are delivered. Planned next: shared (Redis) rate limiting, screenshot capture, and e2e coverage for the newest features.

## Feedback

Use the in-app **Request a feature** and **Report a bug** links. They point at `VITE_GITHUB_REPOSITORY_URL` when set, and default to `https://github.com/cameronfenton/CFTaskTracker`. GitHub issue templates are in `.github/ISSUE_TEMPLATE/`.

## Documentation

- [OPERATIONS.md](OPERATIONS.md) — deployment outline (Render), SMTP setup, PAT usage, attachment storage, scaling notes
- [CONTRIBUTING.md](CONTRIBUTING.md) — how to propose changes
- [SECURITY.md](SECURITY.md) — supported versions and private vulnerability reporting
- [VERSIONING.md](VERSIONING.md) — release procedure
- [CHANGELOG.md](CHANGELOG.md) — user-visible changes per release

## License

Released under the GNU General Public License v3.0. See [LICENSE](LICENSE).