-- Manual board ordering: every task carries an integer rank inside its
-- (workspace, status) column. The board sorts columns by (rank, id); the
-- reorder endpoint (PUT /api/tasks/{id}/position) renumbers ranks after a
-- drop. Gaps are allowed — only relative order matters.
ALTER TABLE tasks ADD COLUMN rank INTEGER NOT NULL DEFAULT 0;

-- Backfill: preserve the previous creation order (id) within every column.
UPDATE tasks t
SET rank = r.position
FROM (
  SELECT id, row_number() OVER (PARTITION BY workspace_id, status ORDER BY id) AS position
  FROM tasks
) r
WHERE t.id = r.id;

CREATE INDEX idx_tasks_workspace_status_rank ON tasks(workspace_id, status, rank);