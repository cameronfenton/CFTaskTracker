-- Task dependencies (Phase 12): "blocker blocks blocked" links between tasks.
-- A row says `blocker_task_id` must be done before `blocked_task_id` can
-- proceed. Same-workspace membership is validated at the API layer (this table
-- has no workspace column); deletes cascade from either side, so removing a
-- task cleans up its links automatically. Cycle prevention (no A blocks B
-- blocks A) is enforced by the API when a link is created.
CREATE TABLE task_dependencies (
  id BIGSERIAL PRIMARY KEY,
  blocker_task_id BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  blocked_task_id BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
  UNIQUE (blocker_task_id, blocked_task_id),
  CHECK (blocker_task_id <> blocked_task_id)
);
CREATE INDEX idx_task_dependencies_blocked ON task_dependencies (blocked_task_id);
CREATE INDEX idx_task_dependencies_blocker ON task_dependencies (blocker_task_id);