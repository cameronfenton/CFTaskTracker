-- Phase 4: subtask hierarchy. Tasks may have a parent task (one level deep:
-- subtasks cannot have subtasks). Deleting a task cascades to its subtasks.
ALTER TABLE tasks ADD COLUMN parent_task_id BIGINT REFERENCES tasks(id) ON DELETE CASCADE;

CREATE INDEX idx_tasks_parent ON tasks(parent_task_id);