-- WIP limits per board column (board polish). One row per (workspace, status)
-- that has a limit; a missing row means "no limit". The board reads the whole
-- set via GET /api/wip-limits and replaces it via PUT /api/wip-limits.
CREATE TABLE column_limits (
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('Backlog', 'Waiting for Development', 'In Progress', 'On Hold', 'Done Complete', 'Done Cancelled')),
  wip_limit INTEGER NOT NULL CHECK (wip_limit >= 1 AND wip_limit <= 99),
  PRIMARY KEY (workspace_id, status)
);