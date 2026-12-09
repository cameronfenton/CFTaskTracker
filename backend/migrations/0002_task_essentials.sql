-- Phase 1 (task essentials): real assignee, issue types, labels.
ALTER TABLE tasks ADD COLUMN assignee_id BIGINT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE tasks ADD COLUMN issue_type TEXT NOT NULL DEFAULT 'Task'
    CHECK (issue_type IN ('Task', 'Bug', 'Story', 'Epic'));

CREATE TABLE task_labels (
    task_id BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    label TEXT NOT NULL CHECK (char_length(label) BETWEEN 1 AND 32)
);

CREATE UNIQUE INDEX uq_task_labels_task_label ON task_labels(task_id, lower(label));

CREATE INDEX idx_tasks_workspace_assignee ON tasks(workspace_id, assignee_id);
CREATE INDEX idx_tasks_workspace_issue_type ON tasks(workspace_id, issue_type);
CREATE INDEX idx_task_labels_label ON task_labels(label);