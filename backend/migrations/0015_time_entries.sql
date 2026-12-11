-- Task time tracking (Phase 13): manual per-task worklogs.
-- Each row records how many minutes a user logged against a task on a
-- specific calendar date, with an optional note. v1 has no live timer —
-- users record work after the fact. Workspace membership and the delete
-- rule (entry author or workspace admin/owner) are enforced at the API
-- layer; deletes cascade from either side, so removing a task or user
-- cleans up its entries automatically.
CREATE TABLE task_time_entries (
  id BIGSERIAL PRIMARY KEY,
  task_id BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entry_date TEXT NOT NULL CHECK (entry_date ~ '^\d{4}-\d{2}-\d{2}$'),
  minutes INTEGER NOT NULL CHECK (minutes BETWEEN 1 AND 1440),
  note TEXT NOT NULL DEFAULT '' CHECK (char_length(note) <= 500),
  created_at TEXT NOT NULL DEFAULT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX idx_task_time_entries_task ON task_time_entries (task_id);
CREATE INDEX idx_task_time_entries_user_date ON task_time_entries (user_id, entry_date);