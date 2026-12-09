# Versioning

CFTaskTracker uses Semantic Versioning. The frontend package and Rust API start at `0.1.0`; keep their versions aligned.

For each release:

1. Work on a short-lived feature or fix branch and merge it through a pull request.
2. Update the frontend version in `package.json` and `package-lock.json`, and the API version in `backend/Cargo.toml` and `backend/Cargo.lock`, using `MAJOR.MINOR.PATCH`.
3. Add the release date and user-visible changes to `CHANGELOG.md`.
4. Review the staged file list and diff. Keep `.env`, database files, build output, and local backups out of the release.
5. Commit the release notes and version changes, then create and push a matching annotated Git tag, such as `v0.1.0`.
6. Create a GitHub Release from that tag.

Use patch versions for compatible fixes, minor versions for compatible features, and a major version when an update requires users to change existing integrations or data workflows.
