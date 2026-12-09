# Changelog

User-facing changes are recorded here. This project follows Semantic Versioning: patch releases fix bugs, minor releases add backward-compatible features, and major releases mark incompatible changes.

## [Unreleased]

- Reworked board card dragging: the whole task card is the drag target (no grip handle), the mouse activates after a 4px threshold, and touch uses a 300ms long-press so swipes still scroll. A floating drag ghost follows the pointer with a velocity-based tilt that leans in the direction of travel; drops settle with a spring animation. All of it respects `prefers-reduced-motion`.
- Modals (task form, task details, sprints, workspace members, workspace/project forms) now close on an outside click and on Escape.
- Mobile layout polish: the board header wraps responsively on narrow screens, and the notifications/export dropdowns become bottom-anchored sheets under 640px so they never anchor past the viewport edge.
- Compacted the board header so it stays on a single row at laptop widths: the theme toggle is now an icon-only button (sun/moon glyph with a tooltip), Sign out collapses to an icon below 1366px, and the user's name is hidden below 1400px (the avatar with an email tooltip remains). All buttons center their label vertically — the Export menu's summary previously rendered its text at the top of the button — and every dropdown in the app now uses a theme-aware chevron with comfortable spacing from the right edge instead of a native arrow sitting flush against the border.
- Friendlier error messages when API requests fail (network errors, rate limiting, auth expiry) instead of raw fetch failures.
- Taller desktop navigation: at 1024px and above the board header grows to ~80px with 38px controls (brand mark, buttons, selects, theme toggle, notification bell) for a roomier feel, while tablet and mobile keep the compact one-row header and the single-row-at-1280px guarantee still holds.
- Replaced the "Good work starts here." heading and the three summary cards with a slim (~48px) status strip: workspace name, loaded-task count, in-progress count, overdue count (highlighted when greater than zero), and the active sprint's days remaining — all scoped to the current filtered view — so the board sits higher on the page. The completion percentage lives in a compact progress chip inside the board toolbar, right beside the search and filter controls it summarizes.

## [0.3.0] - 2026-12-09

- Fixed task deletion leaving uploaded attachment files behind on disk: deleting a task (or any task that has subtasks with attachments) now removes the stored files along with their database rows.
- Added in-app notifications: a bell in the board header shows an unread badge and a dropdown feed of recent activity — when you are assigned a task, when someone comments on a task assigned to you, and when a workspace member @mentions you in a comment (matching display names and email handles). Clicking an entry marks it read; "Mark all read" clears the badge. The feed refreshes every 60 seconds. API: `GET /api/notifications` and `POST /api/notifications/{id}/read` / `POST /api/notifications` (mark all read).
- Added task attachments: attach files to a task from the task details modal (list, upload, download, and delete). Uploaders can remove their own files; removing someone else's file requires workspace admin. Files are stored on disk under `ATTACHMENTS_DIR` (default `attachments/`, gitignored) with metadata in PostgreSQL, and each upload is capped by `ATTACHMENT_MAX_BYTES` (default 10 MiB). Attachments appear in the task activity feed. API: `GET/POST /api/tasks/{id}/attachments`, `DELETE /api/tasks/{id}/attachments/{attachmentId}`, and `GET /api/tasks/{id}/attachments/{attachmentId}/download`; task responses now include `attachmentCount`.
- Added task data export: an **Export** menu in the board header downloads every task in the active workspace as CSV (UTF-8 with BOM for Excel, properly quoted/escaped) or JSON, including project, assignee, labels, sprint, comment/subtask counts, and parent links. API: `GET /api/export/tasks?format=csv|json` (up to 5,000 tasks per export).
- Added self-service password reset: a "Forgot password?" link on the sign-in screen emails a single-use reset link (1-hour expiry, delivered through the same optional SMTP settings as invitations) when `SMTP_HOST` is configured; the request endpoint never reveals whether an account exists. Opening the link shows a choose-a-new-password form; completing a reset upgrades the account to argon2id and signs out all existing sessions. API: `POST /api/auth/forgot-password` and `POST /api/auth/reset-password`.

## [0.2.0] - 2026-12-09

- Added end-to-end coverage for the sprint burndown chart: a Playwright spec seeds a dated sprint and tasks, completes some of them, and verifies the rendered chart (series geometry, accessible summary, table view, hover tooltip) plus the board sprint filter.
- Added personal access tokens (PAT): create, list, and revoke API tokens from `POST/GET /api/tokens` and `DELETE /api/tokens/{id}`. Tokens authenticate with `Authorization: Bearer <token>` or an `X-API-Token` header on any authenticated endpoint, take precedence over session cookies, and are rejected with `401` once revoked. Only a SHA-256 hash is stored; the plaintext token is returned once at creation, and each token records a display prefix and `lastUsedAt`.
- Added optional invitation email delivery: when `SMTP_HOST` is configured, workspace invitations are sent by email (STARTTLS by default) and the response reports `emailSent`; delivery failures are logged and never block the invite, whose URL is always returned. Setup and PAT usage are documented in `OPERATIONS.md`.
- Added sprints: create sprints (name, goal, start/end dates) from a new Sprints dialog, move them between planning/active/completed, delete them (their tasks stay in the workspace), assign tasks to a sprint from the create-task form, and filter the board by sprint. Each sprint shows a burndown chart (remaining vs. ideal over the sprint window) with a hover tooltip, direct labels, and an accessible table view. API: `GET/POST /api/sprints` and `PUT/DELETE /api/sprints/{id}`; `GET /api/sprints/{id}/burndown` computes scope, ideal, and remaining per day; `POST /api/tasks` and `PUT /api/tasks/{id}` accept `sprintId`; task responses now include `sprintId`.
- Added subtasks: create subtasks from the task details modal, see parent progress (done/total with a progress bar) on parent cards, and a `↳ Subtask` chip on subtask cards. Subtasks stay one level deep (subtasks cannot have subtasks) and are deleted with their parent. API: `GET /api/tasks/{id}` and `GET /api/tasks/{id}/subtasks` are new; `POST /api/tasks` and `PUT /api/tasks/{id}` accept `parentTaskId`; task responses now include `parentTaskId`, `subtaskCount`, and `subtaskDoneCount`.
- Added projects: create, rename, and delete projects from the board header, filter the board by project, and link tasks to a project (deleting a project keeps its tasks). API: `GET/POST /api/projects` and `PUT/DELETE /api/projects/{id}`.
- Added task comments: open a task from its card to read and post comments (up to 5,000 characters each), with the comment count shown on the card. API: `GET/POST /api/tasks/{id}/comments`.
- Added task activity history: creation, field-by-field update diffs (title, status, priority, due date, issue type, assignee, labels, description), and comments are recorded per task and listed in the task details modal. API: `GET /api/tasks/{id}/activity`. Task responses now include `commentCount`.
- Made the Playwright board layout specs idempotent: stale test tasks are cleaned up before each test and the Backlog column is always seeded.
- Added task assignees: tasks can be assigned to any workspace member, shown as an avatar on the card (fixes the assignee circle that never rendered).
- Added issue types (Task, Bug, Story, Epic) with color-coded badges on cards, a selector in the create-task form, and an issue-type filter on the board toolbar.
- Added labels: up to 10 per task (32 characters max, case-insensitive dedupe), comma-separated input in the create form, chip display on cards, and label/assignee/issue-type coverage in board search.
- API: `POST /api/tasks` and `PUT /api/tasks/{id}` accept `issueType`, `assigneeId`, and `labels`; task responses now include them. Assignees are validated as workspace members.
- Fixed task updates so explicitly sending `null` for `dueDate` or `assigneeId` clears the value instead of silently keeping the old one.
- Replaced Create React App with Vite and moved React modules to `.jsx` entry points.
- Replaced the old lint setup with Biome and added accessibility checks for interactive controls and task lists.
- Added GitHub Actions checks for frontend builds, dependency advisories, Rust formatting, linting, and tests.
- Added Rust regression tests for password hash compatibility and workspace membership boundaries.
- Updated frontend dependencies; the current npm audit reports no vulnerabilities.
- Replaced the Express API with a Rust Axum and SQLx service.
- Added nested organization teams, team roles, and team-scoped invitations.
- Added GitHub issue links for feature requests and bug reports.
- Prepared the project for public source control and deployment.
- Switched Rust API storage to PostgreSQL and added a read-only SQLite data importer.
- Added a PostgreSQL 18 Docker Compose service for local development and a PostgreSQL service for backend CI.
