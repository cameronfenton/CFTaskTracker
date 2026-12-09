# Changelog

User-facing changes are recorded here. This project follows Semantic Versioning: patch releases fix bugs, minor releases add backward-compatible features, and major releases mark incompatible changes.

## Unreleased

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
