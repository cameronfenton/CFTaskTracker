-- Phase 6: personal access tokens (PAT) for API authentication.
-- Only the SHA-256 hash of each token is stored; the plaintext is shown once at creation.
CREATE TABLE api_tokens (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
    token_prefix TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
    last_used_at TEXT
);

CREATE INDEX idx_api_tokens_user ON api_tokens(user_id, id);
