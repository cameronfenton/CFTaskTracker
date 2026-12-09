-- Phase 5: sprints. Tasks can be assigned to a sprint; deleting a sprint
-- keeps its tasks (sprint_id becomes NULL).
CREATE TABLE sprints (
    id BIGSERIAL PRIMARY KEY,
    workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
    goal TEXT NOT NULL DEFAULT '',
    starts_on TEXT CHECK (starts_on IS NULL OR starts_on ~ '^\d{4}-\d{2}-\d{2}$'),
    ends_on TEXT CHECK (ends_on IS NULL OR ends_on ~ '^\d{4}-\d{2}-\d{2}$'),
    status TEXT NOT NULL DEFAULT 'planning' CHECK (status IN ('planning', 'active', 'completed')),
    created_at TEXT NOT NULL DEFAULT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);

CREATE INDEX idx_sprints_workspace ON sprints(workspace_id, id);

ALTER TABLE tasks ADD COLUMN sprint_id BIGINT REFERENCES sprints(id) ON DELETE SET NULL;

CREATE INDEX idx_tasks_sprint ON tasks(sprint_id);