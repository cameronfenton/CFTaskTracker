use anyhow::{Context, Result, ensure};
use sqlx::{FromRow, PgPool, SqlitePool, sqlite::SqliteConnectOptions, sqlite::SqlitePoolOptions};

use crate::db;

#[derive(FromRow)]
struct UserRow {
    id: i64,
    email: String,
    display_name: String,
    password_hash: String,
    password_salt: String,
    password_scheme: String,
    created_at: String,
}

#[derive(FromRow)]
struct WorkspaceRow {
    id: i64,
    name: String,
    owner_user_id: Option<i64>,
    created_at: String,
}

#[derive(FromRow)]
struct WorkspaceMembershipRow {
    workspace_id: i64,
    user_id: i64,
    role: String,
    created_at: String,
}

#[derive(FromRow)]
struct TeamRow {
    id: i64,
    workspace_id: i64,
    name: String,
    parent_team_id: Option<i64>,
    created_by: Option<i64>,
    created_at: String,
}

#[derive(FromRow)]
struct TeamMembershipRow {
    team_id: i64,
    user_id: i64,
    role: String,
    created_at: String,
}

#[derive(FromRow)]
struct SessionRow {
    token_hash: String,
    user_id: i64,
    expires_at: i64,
    created_at: String,
}

#[derive(FromRow)]
struct MigrationRow {
    name: String,
    applied_at: String,
}

#[derive(FromRow)]
struct InvitationRow {
    id: i64,
    workspace_id: i64,
    email: String,
    role: String,
    team_id: Option<i64>,
    token_hash: String,
    invited_by: i64,
    expires_at: i64,
    accepted_at: Option<i64>,
    created_at: String,
}

#[derive(FromRow)]
struct ProjectRow {
    id: i64,
    name: String,
    description: Option<String>,
    workspace_id: Option<i64>,
    created_at: String,
}

#[derive(FromRow)]
struct TaskRow {
    id: i64,
    project_id: Option<i64>,
    workspace_id: Option<i64>,
    title: String,
    description: Option<String>,
    status: String,
    priority: String,
    due_date: Option<String>,
    created_at: String,
    updated_at: String,
}

pub async fn run(database_url: &str, sqlite_file: &str) -> Result<()> {
    let source = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            SqliteConnectOptions::new()
                .filename(sqlite_file)
                .read_only(true),
        )
        .await
        .with_context(|| format!("open SQLite source database {sqlite_file}"))?;
    verify_legacy_schema(&source).await?;

    let users = sqlx::query_as::<_, UserRow>(
        "SELECT id, email, display_name, password_hash, password_salt, password_scheme, created_at FROM users ORDER BY id",
    )
    .fetch_all(&source)
    .await?;
    let workspaces = sqlx::query_as::<_, WorkspaceRow>(
        "SELECT id, name, owner_user_id, created_at FROM workspaces ORDER BY id",
    )
    .fetch_all(&source)
    .await?;
    let workspace_memberships = sqlx::query_as::<_, WorkspaceMembershipRow>(
        "SELECT workspace_id, user_id, role, created_at FROM workspace_memberships ORDER BY workspace_id, user_id",
    )
    .fetch_all(&source)
    .await?;
    let teams = sqlx::query_as::<_, TeamRow>(
        "SELECT id, workspace_id, name, parent_team_id, created_by, created_at FROM teams ORDER BY id",
    )
    .fetch_all(&source)
    .await?;
    let team_memberships = sqlx::query_as::<_, TeamMembershipRow>(
        "SELECT team_id, user_id, role, created_at FROM team_memberships ORDER BY team_id, user_id",
    )
    .fetch_all(&source)
    .await?;
    let sessions = sqlx::query_as::<_, SessionRow>(
        "SELECT token_hash, user_id, expires_at, created_at FROM sessions ORDER BY created_at",
    )
    .fetch_all(&source)
    .await?;
    let migrations = sqlx::query_as::<_, MigrationRow>(
        "SELECT name, applied_at FROM schema_migrations ORDER BY name",
    )
    .fetch_all(&source)
    .await?;
    let invitations = sqlx::query_as::<_, InvitationRow>(
        "SELECT id, workspace_id, email, role, team_id, token_hash, invited_by, expires_at, accepted_at, created_at FROM workspace_invitations ORDER BY id",
    )
    .fetch_all(&source)
    .await?;
    let projects = sqlx::query_as::<_, ProjectRow>(
        "SELECT id, name, description, workspace_id, created_at FROM projects ORDER BY id",
    )
    .fetch_all(&source)
    .await?;
    let tasks = sqlx::query_as::<_, TaskRow>(
        "SELECT id, project_id, workspace_id, title, description, status, priority, due_date, created_at, updated_at FROM tasks ORDER BY id",
    )
    .fetch_all(&source)
    .await?;

    let target = db::connect(database_url)
        .await
        .context("connect to PostgreSQL target")?;
    import_rows(
        &target,
        &users,
        &workspaces,
        &workspace_memberships,
        &teams,
        &team_memberships,
        &sessions,
        &migrations,
        &invitations,
        &projects,
        &tasks,
    )
    .await?;

    tracing::info!(
        users = users.len(),
        workspaces = workspaces.len(),
        teams = teams.len(),
        projects = projects.len(),
        tasks = tasks.len(),
        "SQLite data imported into PostgreSQL"
    );
    source.close().await;
    target.close().await;
    Ok(())
}

async fn verify_legacy_schema(source: &SqlitePool) -> Result<()> {
    for table in [
        "users",
        "workspaces",
        "workspace_memberships",
        "teams",
        "team_memberships",
        "sessions",
        "schema_migrations",
        "workspace_invitations",
        "projects",
        "tasks",
    ] {
        let found = sqlx::query_scalar::<_, i64>(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?)",
        )
        .bind(table)
        .fetch_one(source)
        .await?;
        ensure!(
            found != 0,
            "SQLite source is missing required table {table}"
        );
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn import_rows(
    target: &PgPool,
    users: &[UserRow],
    workspaces: &[WorkspaceRow],
    workspace_memberships: &[WorkspaceMembershipRow],
    teams: &[TeamRow],
    team_memberships: &[TeamMembershipRow],
    sessions: &[SessionRow],
    migrations: &[MigrationRow],
    invitations: &[InvitationRow],
    projects: &[ProjectRow],
    tasks: &[TaskRow],
) -> Result<()> {
    let is_populated = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM users) OR EXISTS(SELECT 1 FROM workspaces)",
    )
    .fetch_one(target)
    .await?;
    ensure!(
        !is_populated,
        "PostgreSQL already has application data; import is only allowed into an empty database"
    );

    let mut transaction = target.begin().await?;
    for row in users {
        sqlx::query(
            "INSERT INTO users (id, email, display_name, password_hash, password_salt, password_scheme, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7)",
        )
        .bind(row.id)
        .bind(row.email.to_lowercase())
        .bind(&row.display_name)
        .bind(&row.password_hash)
        .bind(&row.password_salt)
        .bind(&row.password_scheme)
        .bind(&row.created_at)
        .execute(&mut *transaction)
        .await?;
    }
    for row in workspaces {
        sqlx::query(
            "INSERT INTO workspaces (id, name, owner_user_id, created_at) VALUES ($1, $2, $3, $4)",
        )
        .bind(row.id)
        .bind(&row.name)
        .bind(row.owner_user_id)
        .bind(&row.created_at)
        .execute(&mut *transaction)
        .await?;
    }
    for row in workspace_memberships {
        sqlx::query(
            "INSERT INTO workspace_memberships (workspace_id, user_id, role, created_at) VALUES ($1, $2, $3, $4)",
        )
        .bind(row.workspace_id)
        .bind(row.user_id)
        .bind(&row.role)
        .bind(&row.created_at)
        .execute(&mut *transaction)
        .await?;
    }
    for row in teams {
        sqlx::query(
            "INSERT INTO teams (id, workspace_id, name, parent_team_id, created_by, created_at) VALUES ($1, $2, $3, NULL, $4, $5)",
        )
        .bind(row.id)
        .bind(row.workspace_id)
        .bind(&row.name)
        .bind(row.created_by)
        .bind(&row.created_at)
        .execute(&mut *transaction)
        .await?;
    }
    for row in teams.iter().filter(|row| row.parent_team_id.is_some()) {
        sqlx::query("UPDATE teams SET parent_team_id = $1 WHERE id = $2")
            .bind(row.parent_team_id)
            .bind(row.id)
            .execute(&mut *transaction)
            .await?;
    }
    for row in team_memberships {
        sqlx::query(
            "INSERT INTO team_memberships (team_id, user_id, role, created_at) VALUES ($1, $2, $3, $4)",
        )
        .bind(row.team_id)
        .bind(row.user_id)
        .bind(&row.role)
        .bind(&row.created_at)
        .execute(&mut *transaction)
        .await?;
    }
    for row in sessions {
        sqlx::query(
            "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES ($1, $2, $3, $4)",
        )
        .bind(&row.token_hash)
        .bind(row.user_id)
        .bind(row.expires_at)
        .bind(&row.created_at)
        .execute(&mut *transaction)
        .await?;
    }
    for row in migrations {
        sqlx::query("INSERT INTO schema_migrations (name, applied_at) VALUES ($1, $2)")
            .bind(&row.name)
            .bind(&row.applied_at)
            .execute(&mut *transaction)
            .await?;
    }
    for row in invitations {
        sqlx::query(
            "INSERT INTO workspace_invitations (id, workspace_id, email, role, team_id, token_hash, invited_by, expires_at, accepted_at, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
        )
        .bind(row.id)
        .bind(row.workspace_id)
        .bind(row.email.to_lowercase())
        .bind(&row.role)
        .bind(row.team_id)
        .bind(&row.token_hash)
        .bind(row.invited_by)
        .bind(row.expires_at)
        .bind(row.accepted_at)
        .bind(&row.created_at)
        .execute(&mut *transaction)
        .await?;
    }
    for row in projects {
        sqlx::query(
            "INSERT INTO projects (id, name, description, workspace_id, created_at) VALUES ($1, $2, $3, $4, $5)",
        )
        .bind(row.id)
        .bind(&row.name)
        .bind(row.description.as_deref().unwrap_or_default())
        .bind(row.workspace_id)
        .bind(&row.created_at)
        .execute(&mut *transaction)
        .await?;
    }
    for row in tasks {
        sqlx::query(
            "INSERT INTO tasks (id, project_id, workspace_id, title, description, status, priority, due_date, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
        )
        .bind(row.id)
        .bind(row.project_id)
        .bind(row.workspace_id)
        .bind(&row.title)
        .bind(row.description.as_deref().unwrap_or_default())
        .bind(&row.status)
        .bind(&row.priority)
        .bind(&row.due_date)
        .bind(&row.created_at)
        .bind(&row.updated_at)
        .execute(&mut *transaction)
        .await?;
    }

    for (table, column) in [
        ("users", "id"),
        ("workspaces", "id"),
        ("teams", "id"),
        ("workspace_invitations", "id"),
        ("projects", "id"),
        ("tasks", "id"),
    ] {
        let statement = format!(
            "SELECT setval(pg_get_serial_sequence('{table}', '{column}'), COALESCE(MAX({column}), 1), COUNT(*) > 0) FROM {table}"
        );
        sqlx::query(&statement).execute(&mut *transaction).await?;
    }

    transaction.commit().await?;
    Ok(())
}
