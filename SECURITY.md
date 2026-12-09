# Security policy

## Supported versions

The project is pre-1.0; security fixes target the latest minor release.

| Version | Supported |
| ------- | --------- |
| 0.3.x   | ✅        |
| 0.2.x   | ✅ (until the next minor) |
| < 0.2   | ❌        |

## Reporting a vulnerability

Please **do not** open a public issue for security problems.

Report privately through GitHub's repository security advisory feature (Security → Advisories → "Report a vulnerability") once the repository is public. If that is not available yet, contact the repository owner through the email associated with their GitHub account.

Include where you found the issue, steps to reproduce, and any impact assessment you have. We aim to acknowledge reports within a week and to ship fixes or mitigations as soon as practical; please give us a reasonable window to patch before any public disclosure.

## Scope notes

- The API stores password hashes (argon2id; legacy scrypt rows are upgraded on password reset), session cookies, SHA-256-hashed API tokens and reset/invite tokens, and task data in PostgreSQL. Attachment bytes live on the API host's disk — see [OPERATIONS.md](OPERATIONS.md) for backup and multi-instance caveats.
- Deployment hardening (TLS, `TRUST_PROXY`, shared rate limiting, backups) is documented in [OPERATIONS.md](OPERATIONS.md); misconfigured deployments are out of scope for this policy unless they expose a flaw in the application itself.