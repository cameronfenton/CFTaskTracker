-- Phase 9: task attachments. File bytes live on disk under ATTACHMENTS_DIR;
-- this table stores metadata only (never the file contents).
CREATE TABLE task_attachments (
    id BIGSERIAL PRIMARY KEY,
    task_id BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    uploader_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    original_filename TEXT NOT NULL CHECK (char_length(original_filename) BETWEEN 1 AND 200),
    stored_name TEXT NOT NULL UNIQUE,
    content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
    -- 100 MiB hard ceiling; the configurable ATTACHMENT_MAX_BYTES (default
    -- 10 MiB) is enforced by the API before a row is ever inserted.
    size_bytes BIGINT NOT NULL CHECK (size_bytes BETWEEN 0 AND 104857600),
    created_at TEXT NOT NULL DEFAULT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);

CREATE INDEX idx_task_attachments_task ON task_attachments(task_id, id);