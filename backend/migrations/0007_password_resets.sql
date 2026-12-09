-- Phase 7: self-service password reset. Only the SHA-256 hash of each
-- reset token is stored; the plaintext travels only by email.
CREATE TABLE password_resets (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at BIGINT NOT NULL,
    used_at BIGINT
);

CREATE INDEX idx_password_resets_user ON password_resets(user_id, id);