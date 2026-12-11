use std::{
    collections::{HashMap, HashSet},
    convert::Infallible,
    net::SocketAddr,
    time::Duration,
};

use anyhow::Context;
use axum::{
    Json, Router,
    extract::{ConnectInfo, Extension, Multipart, Path, Query, Request, State},
    http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::{
        IntoResponse, Response,
        sse::{Event, KeepAlive, Sse},
    },
    routing::{delete, get, patch, post, put},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use futures_core::Stream;
use rand::RngCore;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use sqlx::{FromRow, PgPool};
use tokio_stream::{
    StreamExt,
    wrappers::{BroadcastStream, errors::BroadcastStreamRecvError},
};
use tower_http::{cors::CorsLayer, trace::TraceLayer};

use crate::{
    auth::{self, AuthUser, INVITE_TTL_MS, UserRecord},
    error::ApiError,
    profiles,
    state::{AppState, NotificationEvent},
};

pub fn router(state: AppState) -> anyhow::Result<Router> {
    let allowed_origin = HeaderValue::from_str(&state.settings.app_origin)
        .context("APP_ORIGIN must be a valid origin URL")?;
    let cors = CorsLayer::new()
        .allow_origin(allowed_origin)
        .allow_credentials(true)
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([
            header::CONTENT_TYPE,
            header::AUTHORIZATION,
            HeaderName::from_static("x-workspace-id"),
            HeaderName::from_static("x-api-token"),
        ]);

    let public_routes = Router::new()
        .route("/api/auth/register", post(register))
        .route("/api/auth/login", post(login))
        .route("/api/auth/forgot-password", post(forgot_password))
        .route("/api/auth/reset-password", post(reset_password));

    let authenticated_routes = Router::new()
        .route("/api/auth/me", get(me))
        .route("/api/auth/logout", post(logout))
        .route("/api/invitations/accept", post(accept_invitation))
        .route("/api/tokens", get(list_api_tokens).post(create_api_token))
        .route("/api/tokens/{id}", delete(revoke_api_token))
        .route(
            "/api/workspaces",
            get(list_workspaces).post(create_workspace),
        )
        .route("/api/workspaces/{id}/members", get(list_members))
        .route(
            "/api/workspaces/{id}/members/{user_id}",
            patch(change_member_role).delete(remove_member),
        )
        .route("/api/workspaces/{id}/org-chart", get(org_chart))
        .route("/api/workspaces/{id}/teams", post(create_team))
        .route(
            "/api/workspaces/{id}/teams/{team_id}",
            patch(update_team).delete(delete_team),
        )
        .route(
            "/api/workspaces/{id}/teams/{team_id}/members",
            post(add_team_member),
        )
        .route(
            "/api/workspaces/{id}/teams/{team_id}/members/{user_id}",
            delete(remove_team_member),
        )
        .route(
            "/api/workspaces/{id}/invitations",
            get(list_invitations).post(create_invitation),
        )
        .route(
            "/api/workspaces/{id}/invitations/{invitation_id}",
            delete(revoke_invitation),
        )
        .route("/api/projects", get(list_projects).post(create_project))
        .route(
            "/api/projects/{id}",
            put(update_project).delete(delete_project),
        )
        .route("/api/sprints", get(list_sprints).post(create_sprint))
        .route(
            "/api/sprints/{id}",
            put(update_sprint).delete(delete_sprint),
        )
        .route("/api/sprints/{id}/burndown", get(sprint_burndown))
        .route("/api/insights/summary", get(insights_summary))
        .route(
            "/api/wip-limits",
            get(list_wip_limits).put(update_wip_limits),
        )
        .route("/api/users/{id}/profile", get(profiles::get_user_profile))
        .route("/api/users/{id}/avatar", get(profiles::get_user_avatar))
        .route("/api/me/profile", put(profiles::update_my_profile))
        .route("/api/tasks", get(list_tasks).post(create_task))
        .route(
            "/api/tasks/{id}",
            get(get_task_route).put(update_task).delete(delete_task),
        )
        .route("/api/tasks/{id}/position", put(reorder_task))
        .route(
            "/api/tasks/{id}/comments",
            get(list_task_comments).post(create_task_comment),
        )
        .route("/api/tasks/{id}/activity", get(list_task_activity))
        .route("/api/tasks/{id}/subtasks", get(list_task_subtasks))
        .route(
            "/api/tasks/{id}/dependencies",
            get(list_task_dependencies).post(add_task_dependency),
        )
        .route(
            "/api/tasks/{id}/dependencies/{dep_id}",
            delete(delete_task_dependency),
        )
        .route(
            "/api/tasks/{id}/time-entries",
            get(list_task_time_entries).post(create_task_time_entry),
        )
        .route("/api/time-entries/{entry_id}", delete(delete_time_entry))
        .route("/api/me/time-entries", get(list_my_time_entries))
        .route(
            "/api/notifications",
            get(list_notifications).post(mark_all_notifications_read),
        )
        .route("/api/notifications/stream", get(stream_notifications))
        .route(
            "/api/notifications/settings",
            get(get_notification_settings).put(update_notification_settings),
        )
        .route("/api/notifications/{id}/read", post(mark_notification_read))
        .route("/api/export/tasks", get(export_tasks))
        .merge(
            Router::new()
                .route(
                    "/api/tasks/{id}/attachments",
                    get(list_task_attachments).post(upload_task_attachment),
                )
                .route(
                    "/api/tasks/{id}/attachments/{attachment_id}",
                    delete(delete_task_attachment),
                )
                .route(
                    "/api/tasks/{id}/attachments/{attachment_id}/download",
                    get(download_task_attachment),
                )
                // Attachment uploads are allowed past the global 1 MiB body
                // limit; this raises the limit (plus multipart overhead) for
                // just these routes. DefaultBodyLimit overwrites the request
                // extension as it passes through each layer, so the
                // innermost (route-specific) layer wins over the global one.
                .layer(axum::extract::DefaultBodyLimit::max(
                    state.settings.attachment_max_bytes + 65_536,
                )),
        )
        .merge(
            Router::new()
                .route(
                    "/api/me/avatar",
                    post(profiles::upload_my_avatar).delete(profiles::delete_my_avatar),
                )
                // Profile photos get the same body-limit override as
                // attachments, scaled to the avatar cap.
                .layer(axum::extract::DefaultBodyLimit::max(
                    state.settings.avatar_max_bytes + 65_536,
                )),
        )
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            auth::require_auth,
        ));

    Ok(Router::new()
        .route("/api/health", get(health))
        .merge(public_routes)
        .merge(authenticated_routes)
        .layer(axum::extract::DefaultBodyLimit::max(1_048_576))
        .layer(middleware::from_fn(security_headers))
        .layer(TraceLayer::new_for_http())
        .layer(cors)
        .with_state(state))
}

async fn security_headers(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    response.headers_mut().insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    response
        .headers_mut()
        .insert("x-frame-options", HeaderValue::from_static("DENY"));
    response.headers_mut().insert(
        "referrer-policy",
        HeaderValue::from_static("strict-origin-when-cross-origin"),
    );
    response
}

async fn health(State(state): State<AppState>) -> Result<Json<serde_json::Value>, ApiError> {
    sqlx::query_scalar::<_, i64>("SELECT 1::BIGINT")
        .fetch_one(&state.pool)
        .await?;
    Ok(Json(json!({ "status": "ok" })))
}

#[derive(Serialize, FromRow, Clone)]
#[serde(rename_all = "camelCase")]
struct WorkspaceView {
    id: i64,
    name: String,
    role: String,
}

#[derive(FromRow)]
struct InvitationRecord {
    id: i64,
    workspace_id: i64,
    email: String,
    role: String,
    team_id: Option<i64>,
}

async fn workspaces_for_user(pool: &PgPool, user_id: i64) -> Result<Vec<WorkspaceView>, ApiError> {
    Ok(sqlx::query_as::<_, WorkspaceView>(
        "SELECT w.id, w.name, wm.role FROM workspaces w
         JOIN workspace_memberships wm ON wm.workspace_id = w.id
         WHERE wm.user_id = $1 ORDER BY w.created_at, w.id",
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?)
}

async fn workspace_for_user(
    pool: &PgPool,
    user_id: i64,
    workspace_id: i64,
) -> Result<WorkspaceView, ApiError> {
    sqlx::query_as::<_, WorkspaceView>(
        "SELECT w.id, w.name, wm.role FROM workspaces w
         JOIN workspace_memberships wm ON wm.workspace_id = w.id
         WHERE wm.user_id = $1 AND w.id = $2",
    )
    .bind(user_id)
    .bind(workspace_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| ApiError::forbidden("You do not have access to this workspace."))
}

#[cfg(test)]
mod tests {
    use super::workspace_for_user;
    use crate::db;

    #[tokio::test]
    async fn workspace_access_requires_a_membership() {
        let _ = dotenvy::dotenv();
        let database_url = std::env::var("DATABASE_URL")
            .expect("DATABASE_URL must point to the disposable CI test database");
        let pool = db::connect(&database_url).await.unwrap();
        let suffix = rand::random::<u64>();
        let owner_email = format!("owner-{suffix}@example.test");
        let other_email = format!("other-{suffix}@example.test");
        let owner_id = sqlx::query_scalar::<_, i64>(
            "INSERT INTO users (email, display_name, password_hash, password_salt)
             VALUES ($1, 'Workspace Owner', 'test-hash', 'test-salt') RETURNING id",
        )
        .bind(owner_email)
        .fetch_one(&pool)
        .await
        .unwrap();
        let other_user_id = sqlx::query_scalar::<_, i64>(
            "INSERT INTO users (email, display_name, password_hash, password_salt)
             VALUES ($1, 'Other User', 'test-hash', 'test-salt') RETURNING id",
        )
        .bind(other_email)
        .fetch_one(&pool)
        .await
        .unwrap();
        let workspace_id = sqlx::query_scalar::<_, i64>(
            "INSERT INTO workspaces (name, owner_user_id) VALUES ('Private workspace', $1) RETURNING id",
        )
        .bind(owner_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO workspace_memberships (workspace_id, user_id, role)
             VALUES ($1, $2, 'owner')",
        )
        .bind(workspace_id)
        .bind(owner_id)
        .execute(&pool)
        .await
        .unwrap();

        let owner_access = workspace_for_user(&pool, owner_id, workspace_id)
            .await
            .unwrap();
        assert_eq!(owner_access.id, workspace_id);
        assert!(
            workspace_for_user(&pool, other_user_id, workspace_id)
                .await
                .is_err()
        );
        sqlx::query("DELETE FROM workspaces WHERE id = $1")
            .bind(workspace_id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM users WHERE id = $1 OR id = $2")
            .bind(owner_id)
            .bind(other_user_id)
            .execute(&pool)
            .await
            .unwrap();
        pool.close().await;
    }

    #[test]
    fn csv_fields_quote_and_escape_only_when_needed() {
        use super::csv_field;
        assert_eq!(csv_field("plain value"), "plain value");
        assert_eq!(csv_field("a,b"), "\"a,b\"");
        assert_eq!(csv_field("say \"hi\""), "\"say \"\"hi\"\"\"");
        assert_eq!(csv_field("line\nbreak"), "\"line\nbreak\"");
        assert_eq!(csv_field("tab\tinside"), "tab\tinside");
    }

    #[test]
    fn wip_limit_validation_rejects_unknown_statuses_and_bad_ranges() {
        use std::collections::HashMap;

        use super::validated_wip_limits;
        let mut limits = HashMap::new();
        limits.insert("In Progress".to_owned(), Some(4));
        limits.insert("On Hold".to_owned(), None);
        let validated = validated_wip_limits(&limits).unwrap();
        // Sorted for a stable write order; nulls are legal (clear the column).
        assert_eq!(
            validated,
            vec![
                ("In Progress".to_owned(), Some(4)),
                ("On Hold".to_owned(), None),
            ]
        );

        limits.insert("Someday".to_owned(), Some(1));
        assert!(validated_wip_limits(&limits).is_err());
        limits.clear();
        limits.insert("Backlog".to_owned(), Some(0));
        assert!(validated_wip_limits(&limits).is_err());
        limits.insert("Backlog".to_owned(), Some(100));
        assert!(validated_wip_limits(&limits).is_err());
    }

    #[test]
    fn dependency_cycle_detection_catches_loops_in_both_directions() {
        use super::would_create_cycle;
        // Existing graph: A(1) blocks B(2), B(2) blocks C(3).
        let edges = vec![(1, 2), (2, 3)];
        // Adding C -> A closes the loop.
        assert!(would_create_cycle(&edges, 3, 1));
        // Adding B -> A closes it too (A is already blocked via B).
        assert!(would_create_cycle(&edges, 2, 1));
        // Adding A -> C is redundant but not a cycle.
        assert!(!would_create_cycle(&edges, 1, 3));
        // A fresh edge into the middle of the chain is fine.
        assert!(!would_create_cycle(&edges, 4, 1));
        assert!(!would_create_cycle(&edges, 1, 4));
        // Self-dependency is always rejected.
        assert!(would_create_cycle(&edges, 5, 5));
        // Empty graph can never cycle (except self).
        assert!(!would_create_cycle(&[], 1, 2));
    }

    #[test]
    fn attachment_filenames_are_sanitized() {
        use super::{attachment_extension, sanitize_attachment_filename};
        // Directory parts are stripped (browsers may send full paths).
        assert_eq!(
            sanitize_attachment_filename(r"C:\Users\me\report.pdf"),
            "report.pdf"
        );
        assert_eq!(sanitize_attachment_filename("/tmp/data.csv"), "data.csv");
        // Control characters are removed.
        assert_eq!(sanitize_attachment_filename("na\u{7}me.txt"), "name.txt");
        // Empty/garbage names fall back to a generic label.
        assert_eq!(sanitize_attachment_filename(""), "attachment");
        assert_eq!(
            sanitize_attachment_filename("   \u{1}\u{2}  "),
            "attachment"
        );
        // Extensions are reduced to safe lowercase alphanumerics, max 10 chars.
        assert_eq!(attachment_extension("photo.PNG"), "png");
        assert_eq!(attachment_extension("archive.tar.gz"), "gz");
        assert_eq!(attachment_extension("no-extension"), "bin");
        assert_eq!(attachment_extension("file.withered$ymbols"), "witheredym");
        assert_eq!(attachment_extension("way-long-extension-name"), "bin");
        assert_eq!(attachment_extension("file.verylongextension"), "verylongex");
    }

    #[test]
    fn percent_encoding_keeps_unreserved_and_escapes_the_rest() {
        use super::percent_encode;
        assert_eq!(percent_encode("report-2026.csv"), "report-2026.csv");
        assert_eq!(percent_encode("a b&c=d"), "a%20b%26c%3Dd");
        assert_eq!(percent_encode("café.pdf"), "caf%C3%A9.pdf");
        assert_eq!(percent_encode("日本.xlsx"), "%E6%97%A5%E6%9C%AC.xlsx");
    }

    #[test]
    fn mention_tokens_extracts_deduped_lowercase_tokens() {
        use super::mention_tokens;
        assert_eq!(
            mention_tokens("hey @alice and @ALICE! see @bob-smith. cc @carol"),
            vec![
                "alice".to_owned(),
                "bob-smith".to_owned(),
                "carol".to_owned()
            ]
        );
        assert_eq!(mention_tokens("no mentions here"), Vec::<String>::new());
        assert_eq!(
            mention_tokens("@x is a single character"),
            Vec::<String>::new()
        );
        assert_eq!(
            mention_tokens("@first.last, @next_one+tag"),
            vec!["first.last".to_owned(), "next_one+tag".to_owned()]
        );
    }

    #[test]
    fn time_entry_validation_rejects_bad_shapes_and_future_dates() {
        use super::validate_entry_date;
        let today = "2026-12-11";
        // Today itself and any past date are fine.
        assert!(validate_entry_date("2026-12-11", today).is_ok());
        assert!(validate_entry_date("2024-02-29", today).is_ok());
        // Future dates are rejected: v1 logs work that already happened.
        assert!(validate_entry_date("2026-12-12", today).is_err());
        // Shape problems.
        assert!(validate_entry_date("2026-1-1", today).is_err());
        assert!(validate_entry_date("26-12-11", today).is_err());
        assert!(validate_entry_date("2026-13-01", today).is_err());
        assert!(validate_entry_date("2026-12-00", today).is_err());
        assert!(validate_entry_date("2026-12-32", today).is_err());
        assert!(validate_entry_date("2026/12/11", today).is_err());
        assert!(validate_entry_date("2026-12-11 ", today).is_err());
        assert!(validate_entry_date("not-a-date", today).is_err());
    }

    #[test]
    fn time_entry_delete_allows_author_or_workspace_admins() {
        use super::can_delete_time_entry;
        // The author may always delete their own entry.
        assert!(can_delete_time_entry(7, 7, "member"));
        // Admins and owners may delete anyone's entry.
        assert!(can_delete_time_entry(7, 3, "admin"));
        assert!(can_delete_time_entry(7, 3, "owner"));
        // Plain members may not delete entries they did not write.
        assert!(!can_delete_time_entry(7, 3, "member"));
    }
}

async fn workspace_from_header(
    pool: &PgPool,
    user_id: i64,
    headers: &HeaderMap,
) -> Result<WorkspaceView, ApiError> {
    if let Some(raw_id) = headers.get("x-workspace-id") {
        let workspace_id = raw_id
            .to_str()
            .ok()
            .and_then(|value| value.parse::<i64>().ok())
            .filter(|value| *value > 0)
            .ok_or_else(|| ApiError::bad_request("Invalid workspace selection."))?;
        return workspace_for_user(pool, user_id, workspace_id).await;
    }
    workspaces_for_user(pool, user_id)
        .await?
        .into_iter()
        .next()
        .ok_or_else(|| ApiError::forbidden("You do not have access to this workspace."))
}

async fn workspace_from_path(
    pool: &PgPool,
    user_id: i64,
    workspace_id: i64,
) -> Result<WorkspaceView, ApiError> {
    workspace_for_user(pool, user_id, workspace_id).await
}

fn require_admin(workspace: &WorkspaceView) -> Result<(), ApiError> {
    if ["owner", "admin"].contains(&workspace.role.as_str()) {
        Ok(())
    } else {
        Err(ApiError::forbidden("Workspace admin access is required."))
    }
}

fn validate_sibling_name(name: &str) -> Result<(), ApiError> {
    let length = name.chars().count();
    if !(2..=80).contains(&length) {
        return Err(ApiError::bad_request("Team name must be 2–80 characters."));
    }
    Ok(())
}

fn normalize_email(email: &str) -> Option<String> {
    let email = email.trim().to_lowercase();
    let mut parts = email.split('@');
    let local = parts.next()?;
    let domain = parts.next()?;
    if parts.next().is_some()
        || local.is_empty()
        || !domain.contains('.')
        || domain.starts_with('.')
        || domain.ends_with('.')
        || email.len() > 254
        || email.chars().any(char::is_whitespace)
    {
        return None;
    }
    Some(email)
}

async fn auth_rate_limit(
    state: &AppState,
    headers: &HeaderMap,
    peer: SocketAddr,
) -> Result<(), ApiError> {
    let key = auth::proxy_client_key(headers, peer, state.settings.trust_proxy);
    state.check_auth_rate_limit(key)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegisterRequest {
    name: String,
    email: String,
    password: String,
    invite_token: Option<String>,
}

async fn register(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(input): Json<RegisterRequest>,
) -> Result<Response, ApiError> {
    auth_rate_limit(&state, &headers, peer).await?;
    let name = input.name.trim().to_owned();
    let email = normalize_email(&input.email)
        .ok_or_else(|| ApiError::bad_request("Enter a valid email address."))?;
    let name_length = name.chars().count();
    if !(2..=80).contains(&name_length) {
        return Err(ApiError::bad_request("Name must be 2–80 characters."));
    }
    if !(12..=128).contains(&input.password.len()) {
        return Err(ApiError::bad_request("Password must be 12–128 characters."));
    }
    if sqlx::query_scalar::<_, i64>("SELECT id FROM users WHERE email = $1")
        .bind(&email)
        .fetch_optional(&state.pool)
        .await?
        .is_some()
    {
        return Err(ApiError::conflict(
            "An account with this email already exists.",
        ));
    }

    let invitation = if let Some(token) = input
        .invite_token
        .as_deref()
        .filter(|token| !token.is_empty())
    {
        let invitation = sqlx::query_as::<_, InvitationRecord>(
            "SELECT id, workspace_id, email, role, team_id
             FROM workspace_invitations WHERE token_hash = $1 AND accepted_at IS NULL AND expires_at > $2",
        )
        .bind(auth::hash_token(token))
        .bind(auth::now_ms())
        .fetch_optional(&state.pool)
        .await?;
        let invitation = invitation
            .ok_or_else(|| ApiError::bad_request("This invitation is invalid or expired."))?;
        if !invitation.email.eq_ignore_ascii_case(&email) {
            return Err(ApiError::bad_request(
                "This invitation is addressed to another email.",
            ));
        }
        Some(invitation)
    } else {
        None
    };

    let password_hash = auth::hash_password_blocking(input.password).await?;
    let mut transaction = state.pool.begin().await?;
    let user_id = sqlx::query_scalar::<_, i64>(
        "INSERT INTO users (email, display_name, password_hash, password_salt, password_scheme)
         VALUES ($1, $2, $3, '', 'argon2id') RETURNING id",
    )
    .bind(&email)
    .bind(&name)
    .bind(password_hash)
    .fetch_one(&mut *transaction)
    .await
    .map_err(|error| {
        if error
            .as_database_error()
            .is_some_and(|database_error| database_error.is_unique_violation())
        {
            ApiError::conflict("An account with this email already exists.")
        } else {
            ApiError::from(error)
        }
    })?;
    let active_workspace_id;

    if let Some(invitation) = invitation {
        active_workspace_id = invitation.workspace_id;
        sqlx::query(
            "INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, $3)",
        )
        .bind(invitation.workspace_id)
        .bind(user_id)
        .bind(invitation.role)
        .execute(&mut *transaction)
        .await?;
        if let Some(team_id) = invitation.team_id {
            sqlx::query("INSERT INTO team_memberships (team_id, user_id, role) VALUES ($1, $2, 'member') ON CONFLICT (team_id, user_id) DO NOTHING")
                .bind(team_id)
                .bind(user_id)
                .execute(&mut *transaction)
                .await?;
        }
        sqlx::query("UPDATE workspace_invitations SET accepted_at = $1 WHERE id = $2")
            .bind(auth::now_ms())
            .bind(invitation.id)
            .execute(&mut *transaction)
            .await?;
    } else {
        let workspace_name = format!("{name}'s workspace");
        active_workspace_id = sqlx::query_scalar::<_, i64>(
            "INSERT INTO workspaces (name, owner_user_id) VALUES ($1, $2) RETURNING id",
        )
        .bind(workspace_name)
        .bind(user_id)
        .fetch_one(&mut *transaction)
        .await?;
        sqlx::query("INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')")
            .bind(active_workspace_id)
            .bind(user_id)
            .execute(&mut *transaction)
            .await?;
        let team_id = sqlx::query_scalar::<_, i64>(
            "INSERT INTO teams (workspace_id, name, created_by) VALUES ($1, 'General', $2) RETURNING id",
        )
        .bind(active_workspace_id)
        .bind(user_id)
        .fetch_one(&mut *transaction)
        .await?;
        sqlx::query(
            "INSERT INTO team_memberships (team_id, user_id, role) VALUES ($1, $2, 'lead')",
        )
        .bind(team_id)
        .bind(user_id)
        .execute(&mut *transaction)
        .await?;
        sqlx::query("INSERT INTO projects (name, description, workspace_id) VALUES ('My Tasks', 'Your personal task list', $1)")
            .bind(active_workspace_id)
            .execute(&mut *transaction)
            .await?;
    }
    transaction.commit().await?;

    let user = AuthUser {
        id: user_id,
        email,
        name,
        session_hash: String::new(),
        // A brand-new account never has an avatar yet.
        avatar_stored_name: None,
    };
    let workspaces = workspaces_for_user(&state.pool, user_id).await?;
    let token = auth::create_session(&state.pool, user_id).await?;
    Ok(session_response(
        json!({ "user": auth::UserView::from(&user), "workspaces": workspaces, "activeWorkspaceId": active_workspace_id }),
        &token,
        state.settings.production,
        StatusCode::CREATED,
    ))
}

#[derive(Deserialize)]
struct LoginRequest {
    email: String,
    password: String,
}

async fn login(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(input): Json<LoginRequest>,
) -> Result<Response, ApiError> {
    auth_rate_limit(&state, &headers, peer).await?;
    let email = normalize_email(&input.email)
        .ok_or_else(|| ApiError::unauthorized("Email or password is incorrect."))?;
    let user = sqlx::query_as::<_, UserRecord>(
        "SELECT id, email, display_name, password_hash, password_salt, password_scheme,
                avatar_stored_name
         FROM users WHERE email = $1",
    )
    .bind(email)
    .fetch_optional(&state.pool)
    .await?;
    let Some(user) = user else {
        return Err(ApiError::unauthorized("Email or password is incorrect."));
    };
    if !auth::verify_password_blocking(input.password.clone(), user.clone()).await? {
        return Err(ApiError::unauthorized("Email or password is incorrect."));
    }

    if user.password_scheme != "argon2id" {
        let replacement_hash = auth::hash_password_blocking(input.password).await?;
        sqlx::query("UPDATE users SET password_hash = $1, password_salt = '', password_scheme = 'argon2id' WHERE id = $2")
            .bind(replacement_hash)
            .bind(user.id)
            .execute(&state.pool)
            .await?;
    }

    let auth_user = AuthUser {
        id: user.id,
        email: user.email,
        name: user.display_name,
        session_hash: String::new(),
        avatar_stored_name: user.avatar_stored_name,
    };
    let workspaces = workspaces_for_user(&state.pool, auth_user.id).await?;
    let active_workspace_id = workspaces.first().map(|workspace| workspace.id);
    let token = auth::create_session(&state.pool, auth_user.id).await?;
    Ok(session_response(
        json!({ "user": auth::UserView::from(&auth_user), "workspaces": workspaces, "activeWorkspaceId": active_workspace_id }),
        &token,
        state.settings.production,
        StatusCode::OK,
    ))
}

fn session_response(
    payload: serde_json::Value,
    token: &str,
    production: bool,
    status: StatusCode,
) -> Response {
    let mut response = (status, Json(payload)).into_response();
    response
        .headers_mut()
        .insert(header::SET_COOKIE, auth::session_cookie(token, production));
    response
}

async fn me(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let workspaces = workspaces_for_user(&state.pool, user.id).await?;
    let active_workspace_id = workspaces.first().map(|workspace| workspace.id);
    Ok(Json(
        json!({ "user": auth::UserView::from(&user), "workspaces": workspaces, "activeWorkspaceId": active_workspace_id }),
    ))
}

async fn logout(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
) -> Result<Response, ApiError> {
    sqlx::query("DELETE FROM sessions WHERE token_hash = $1")
        .bind(user.session_hash)
        .execute(&state.pool)
        .await?;
    let mut response = StatusCode::NO_CONTENT.into_response();
    response.headers_mut().insert(
        header::SET_COOKIE,
        auth::expired_session_cookie(state.settings.production),
    );
    Ok(response)
}

#[derive(Deserialize)]
struct ForgotPasswordRequest {
    email: String,
}

/// Shared answer for password-reset requests so the endpoint never reveals
/// whether an account exists for the given address.
const RESET_REQUEST_MESSAGE: &str =
    "If an account exists for that email, a password reset link is on its way.";

async fn forgot_password(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(input): Json<ForgotPasswordRequest>,
) -> Result<Json<serde_json::Value>, ApiError> {
    auth_rate_limit(&state, &headers, peer).await?;
    if let Some(email) = normalize_email(&input.email) {
        let user = sqlx::query_as::<_, UserRecord>(
            "SELECT id, email, display_name, password_hash, password_salt, password_scheme,
                    avatar_stored_name
             FROM users WHERE email = $1",
        )
        .bind(&email)
        .fetch_optional(&state.pool)
        .await?;
        if let Some(user) = user {
            // Only one reset link is valid per account at a time.
            sqlx::query("DELETE FROM password_resets WHERE user_id = $1 AND used_at IS NULL")
                .bind(user.id)
                .execute(&state.pool)
                .await?;
            let mut random_bytes = [0_u8; 32];
            rand::rngs::OsRng.fill_bytes(&mut random_bytes);
            let token = URL_SAFE_NO_PAD.encode(random_bytes);
            sqlx::query(
                "INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES ($1, $2, $3)",
            )
            .bind(user.id)
            .bind(auth::hash_token(&token))
            .bind(auth::now_ms() + auth::PASSWORD_RESET_TTL_MS)
            .execute(&state.pool)
            .await?;
            if let Some(smtp) = state.settings.smtp.as_ref() {
                let app_origin = state.settings.app_origin.trim_end_matches('/');
                let reset_url = format!("{app_origin}/?reset={token}");
                if let Err(error) = crate::email::send_password_reset_email(
                    smtp,
                    &user.email,
                    &user.display_name,
                    &reset_url,
                )
                .await
                {
                    tracing::warn!(error = %error, "password reset email could not be sent");
                }
            } else {
                tracing::info!("SMTP is not configured; the password reset link was not emailed");
            }
        }
    }
    Ok(Json(json!({ "message": RESET_REQUEST_MESSAGE })))
}

#[derive(Deserialize)]
struct ResetPasswordRequest {
    token: String,
    password: String,
}

#[derive(FromRow)]
struct PasswordResetRecord {
    id: i64,
    user_id: i64,
}

async fn reset_password(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(input): Json<ResetPasswordRequest>,
) -> Result<Json<serde_json::Value>, ApiError> {
    auth_rate_limit(&state, &headers, peer).await?;
    if !(12..=128).contains(&input.password.len()) {
        return Err(ApiError::bad_request("Password must be 12–128 characters."));
    }
    let token = input.token.trim();
    let invalid = || ApiError::bad_request("This reset link is invalid or has expired.");
    if token.is_empty() {
        return Err(invalid());
    }
    let reset = sqlx::query_as::<_, PasswordResetRecord>(
        "SELECT id, user_id FROM password_resets
         WHERE token_hash = $1 AND used_at IS NULL AND expires_at > $2",
    )
    .bind(auth::hash_token(token))
    .bind(auth::now_ms())
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(invalid)?;

    let password_hash = auth::hash_password_blocking(input.password).await?;
    let mut transaction = state.pool.begin().await?;
    // Claim the token conditionally so concurrent requests cannot reuse it.
    let claimed =
        sqlx::query("UPDATE password_resets SET used_at = $1 WHERE id = $2 AND used_at IS NULL")
            .bind(auth::now_ms())
            .bind(reset.id)
            .execute(&mut *transaction)
            .await?;
    if claimed.rows_affected() == 0 {
        return Err(invalid());
    }
    sqlx::query("UPDATE users SET password_hash = $1, password_salt = '', password_scheme = 'argon2id' WHERE id = $2")
        .bind(password_hash)
        .bind(reset.user_id)
        .execute(&mut *transaction)
        .await?;
    // A completed reset signs the account out everywhere.
    sqlx::query("DELETE FROM sessions WHERE user_id = $1")
        .bind(reset.user_id)
        .execute(&mut *transaction)
        .await?;
    transaction.commit().await?;
    Ok(Json(
        json!({ "message": "Password updated. Sign in with your new password." }),
    ))
}

async fn list_workspaces(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
) -> Result<Json<Vec<WorkspaceView>>, ApiError> {
    Ok(Json(workspaces_for_user(&state.pool, user.id).await?))
}

#[derive(Deserialize)]
struct WorkspaceCreate {
    name: String,
}

async fn create_workspace(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    Json(input): Json<WorkspaceCreate>,
) -> Result<(StatusCode, Json<WorkspaceView>), ApiError> {
    let name = input.name.trim();
    if !(2..=80).contains(&name.chars().count()) {
        return Err(ApiError::bad_request(
            "Workspace name must be 2–80 characters.",
        ));
    }
    let mut transaction = state.pool.begin().await?;
    let workspace_id = sqlx::query_scalar::<_, i64>(
        "INSERT INTO workspaces (name, owner_user_id) VALUES ($1, $2) RETURNING id",
    )
    .bind(name)
    .bind(user.id)
    .fetch_one(&mut *transaction)
    .await?;
    sqlx::query(
        "INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
    )
    .bind(workspace_id)
    .bind(user.id)
    .execute(&mut *transaction)
    .await?;
    let team_id =
        sqlx::query_scalar::<_, i64>("INSERT INTO teams (workspace_id, name, created_by) VALUES ($1, 'General', $2) RETURNING id")
            .bind(workspace_id)
            .bind(user.id)
            .fetch_one(&mut *transaction)
            .await?;
    sqlx::query("INSERT INTO team_memberships (team_id, user_id, role) VALUES ($1, $2, 'lead')")
        .bind(team_id)
        .bind(user.id)
        .execute(&mut *transaction)
        .await?;
    sqlx::query("INSERT INTO projects (name, description, workspace_id) VALUES ('My Tasks', 'Workspace task list', $1)")
        .bind(workspace_id)
        .execute(&mut *transaction)
        .await?;
    transaction.commit().await?;
    let workspace = workspace_for_user(&state.pool, user.id, workspace_id).await?;
    Ok((StatusCode::CREATED, Json(workspace)))
}

#[derive(Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
struct MemberView {
    id: i64,
    name: String,
    email: String,
    role: String,
    avatar_url: Option<String>,
    joined_at: String,
}

async fn list_members(
    Path(workspace_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let workspace = workspace_from_path(&state.pool, user.id, workspace_id).await?;
    let members = sqlx::query_as::<_, MemberView>(
        "SELECT u.id, u.display_name AS name, u.email, wm.role,
                CASE WHEN u.avatar_stored_name IS NOT NULL THEN '/api/users/' || u.id || '/avatar' ELSE NULL END AS avatar_url,
                wm.created_at AS joined_at
         FROM workspace_memberships wm JOIN users u ON u.id = wm.user_id
         WHERE wm.workspace_id = $1
         ORDER BY CASE wm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, u.display_name",
    )
    .bind(workspace_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(json!({ "members": members, "role": workspace.role })))
}

#[derive(Deserialize)]
struct RoleUpdate {
    role: String,
}

async fn change_member_role(
    Path((workspace_id, user_id)): Path<(i64, i64)>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    Json(input): Json<RoleUpdate>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let workspace = workspace_from_path(&state.pool, user.id, workspace_id).await?;
    require_admin(&workspace)?;
    if !["member", "admin"].contains(&input.role.as_str()) {
        return Err(ApiError::bad_request("Choose member or admin access."));
    }
    let target = sqlx::query_scalar::<_, String>(
        "SELECT role FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2",
    )
    .bind(workspace_id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::not_found("Workspace member not found."))?;
    if target == "owner" {
        return Err(ApiError::bad_request(
            "The workspace owner role cannot be changed.",
        ));
    }
    if workspace.role == "admin" && target == "admin" {
        return Err(ApiError::forbidden("Admins cannot change another admin."));
    }
    sqlx::query(
        "UPDATE workspace_memberships SET role = $1 WHERE workspace_id = $2 AND user_id = $3",
    )
    .bind(&input.role)
    .bind(workspace_id)
    .bind(user_id)
    .execute(&state.pool)
    .await?;
    Ok(Json(json!({ "userId": user_id, "role": input.role })))
}

async fn remove_member(
    Path((workspace_id, user_id)): Path<(i64, i64)>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
) -> Result<StatusCode, ApiError> {
    let workspace = workspace_from_path(&state.pool, user.id, workspace_id).await?;
    require_admin(&workspace)?;
    let target = sqlx::query_scalar::<_, String>(
        "SELECT role FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2",
    )
    .bind(workspace_id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::not_found("Workspace member not found."))?;
    if target == "owner" {
        return Err(ApiError::bad_request(
            "The workspace owner cannot be removed.",
        ));
    }
    if workspace.role == "admin" && target == "admin" {
        return Err(ApiError::forbidden("Admins cannot remove another admin."));
    }
    let mut transaction = state.pool.begin().await?;
    sqlx::query(
        "DELETE FROM team_memberships WHERE user_id = $1 AND team_id IN
         (SELECT id FROM teams WHERE workspace_id = $2)",
    )
    .bind(user_id)
    .bind(workspace_id)
    .execute(&mut *transaction)
    .await?;
    sqlx::query("DELETE FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2")
        .bind(workspace_id)
        .bind(user_id)
        .execute(&mut *transaction)
        .await?;
    transaction.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
struct TeamRow {
    id: i64,
    name: String,
    parent_team_id: Option<i64>,
    created_at: String,
}

#[derive(Serialize, FromRow)]
struct OrgMember {
    id: i64,
    name: String,
    email: String,
    role: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TeamView {
    id: i64,
    name: String,
    parent_team_id: Option<i64>,
    created_at: String,
    members: Vec<OrgMember>,
}

async fn org_chart(
    Path(workspace_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>, ApiError> {
    workspace_from_path(&state.pool, user.id, workspace_id).await?;
    let teams = sqlx::query_as::<_, TeamRow>(
        "SELECT id, name, parent_team_id, created_at FROM teams
         WHERE workspace_id = $1 ORDER BY lower(name), id",
    )
    .bind(workspace_id)
    .fetch_all(&state.pool)
    .await?;
    let rows = sqlx::query_as::<_, (i64, i64, String, String, String)>(
        "SELECT tm.team_id, u.id, u.display_name, u.email, tm.role
         FROM team_memberships tm JOIN users u ON u.id = tm.user_id
         JOIN workspace_memberships wm ON wm.user_id = u.id AND wm.workspace_id = $1
         JOIN teams t ON t.id = tm.team_id AND t.workspace_id = $2
         ORDER BY lower(u.display_name)",
    )
    .bind(workspace_id)
    .bind(workspace_id)
    .fetch_all(&state.pool)
    .await?;
    let mut members_by_team: HashMap<i64, Vec<OrgMember>> = HashMap::new();
    for (team_id, id, name, email, role) in rows {
        members_by_team.entry(team_id).or_default().push(OrgMember {
            id,
            name,
            email,
            role,
        });
    }
    let teams = teams
        .into_iter()
        .map(|team| TeamView {
            id: team.id,
            name: team.name,
            parent_team_id: team.parent_team_id,
            created_at: team.created_at,
            members: members_by_team.remove(&team.id).unwrap_or_default(),
        })
        .collect::<Vec<_>>();
    Ok(Json(json!({ "teams": teams })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TeamCreate {
    name: String,
    parent_team_id: Option<i64>,
}

async fn team_parent_is_valid(
    pool: &PgPool,
    workspace_id: i64,
    parent_id: Option<i64>,
) -> Result<(), ApiError> {
    if let Some(parent_id) = parent_id {
        if sqlx::query_scalar::<_, i64>("SELECT id FROM teams WHERE id = $1 AND workspace_id = $2")
            .bind(parent_id)
            .bind(workspace_id)
            .fetch_optional(pool)
            .await?
            .is_none()
        {
            return Err(ApiError::bad_request(
                "Choose a parent team in this workspace.",
            ));
        }
    }
    Ok(())
}

async fn sibling_name_exists(
    pool: &PgPool,
    workspace_id: i64,
    parent_id: Option<i64>,
    name: &str,
    except_team: Option<i64>,
) -> Result<bool, ApiError> {
    Ok(sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(
           SELECT 1 FROM teams WHERE workspace_id = $1 AND lower(name) = lower($2)
             AND parent_team_id IS NOT DISTINCT FROM $3 AND ($4::BIGINT IS NULL OR id <> $5)
         )",
    )
    .bind(workspace_id)
    .bind(name)
    .bind(parent_id)
    .bind(except_team)
    .bind(except_team)
    .fetch_one(pool)
    .await?)
}

async fn create_team(
    Path(workspace_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    Json(input): Json<TeamCreate>,
) -> Result<(StatusCode, Json<TeamView>), ApiError> {
    let workspace = workspace_from_path(&state.pool, user.id, workspace_id).await?;
    require_admin(&workspace)?;
    let name = input.name.trim();
    validate_sibling_name(name)?;
    team_parent_is_valid(&state.pool, workspace_id, input.parent_team_id).await?;
    if sibling_name_exists(&state.pool, workspace_id, input.parent_team_id, name, None).await? {
        return Err(ApiError::conflict(
            "A team with that name already exists at this level.",
        ));
    }
    let team_id = sqlx::query_scalar::<_, i64>(
        "INSERT INTO teams (workspace_id, name, parent_team_id, created_by) VALUES ($1, $2, $3, $4) RETURNING id",
    )
    .bind(workspace_id)
    .bind(name)
    .bind(input.parent_team_id)
    .bind(user.id)
    .fetch_one(&state.pool)
    .await?;
    Ok((
        StatusCode::CREATED,
        Json(TeamView {
            id: team_id,
            name: name.to_owned(),
            parent_team_id: input.parent_team_id,
            created_at: String::new(),
            members: Vec::new(),
        }),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TeamUpdate {
    name: Option<String>,
    parent_team_id: Option<Option<i64>>,
}

async fn update_team(
    Path((workspace_id, team_id)): Path<(i64, i64)>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    Json(input): Json<TeamUpdate>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let workspace = workspace_from_path(&state.pool, user.id, workspace_id).await?;
    require_admin(&workspace)?;
    let existing = sqlx::query_as::<_, TeamRow>(
        "SELECT id, name, parent_team_id, created_at FROM teams WHERE id = $1 AND workspace_id = $2",
    )
    .bind(team_id)
    .bind(workspace_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::not_found("Team not found."))?;
    let name = input.name.as_deref().unwrap_or(&existing.name).trim();
    let parent_id = input.parent_team_id.unwrap_or(existing.parent_team_id);
    validate_sibling_name(name)?;
    team_parent_is_valid(&state.pool, workspace_id, parent_id).await?;
    if parent_id == Some(team_id) {
        return Err(ApiError::bad_request(
            "A team cannot be moved beneath itself or one of its own subteams.",
        ));
    }
    if let Some(parent_id) = parent_id {
        let has_cycle = sqlx::query_scalar::<_, bool>(
            "WITH RECURSIVE descendants(id) AS (
               SELECT id FROM teams WHERE parent_team_id = $1 AND workspace_id = $2
               UNION ALL
               SELECT t.id FROM teams t JOIN descendants d ON t.parent_team_id = d.id WHERE t.workspace_id = $3
             ) SELECT EXISTS(SELECT 1 FROM descendants WHERE id = $4)",
        )
        .bind(team_id)
        .bind(workspace_id)
        .bind(workspace_id)
        .bind(parent_id)
        .fetch_one(&state.pool)
        .await?;
        if has_cycle {
            return Err(ApiError::bad_request(
                "A team cannot be moved beneath itself or one of its own subteams.",
            ));
        }
    }
    if sibling_name_exists(&state.pool, workspace_id, parent_id, name, Some(team_id)).await? {
        return Err(ApiError::conflict(
            "A team with that name already exists at this level.",
        ));
    }
    sqlx::query(
        "UPDATE teams SET name = $1, parent_team_id = $2 WHERE id = $3 AND workspace_id = $4",
    )
    .bind(name)
    .bind(parent_id)
    .bind(team_id)
    .bind(workspace_id)
    .execute(&state.pool)
    .await?;
    Ok(Json(
        json!({ "id": team_id, "name": name, "parentTeamId": parent_id }),
    ))
}

async fn delete_team(
    Path((workspace_id, team_id)): Path<(i64, i64)>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
) -> Result<StatusCode, ApiError> {
    let workspace = workspace_from_path(&state.pool, user.id, workspace_id).await?;
    require_admin(&workspace)?;
    if sqlx::query_scalar::<_, i64>("SELECT id FROM teams WHERE id = $1 AND workspace_id = $2")
        .bind(team_id)
        .bind(workspace_id)
        .fetch_optional(&state.pool)
        .await?
        .is_none()
    {
        return Err(ApiError::not_found("Team not found."));
    }
    if sqlx::query_scalar::<_, i64>("SELECT id FROM teams WHERE parent_team_id = $1 LIMIT 1")
        .bind(team_id)
        .fetch_optional(&state.pool)
        .await?
        .is_some()
    {
        return Err(ApiError::conflict(
            "Move or remove its subteams before deleting this team.",
        ));
    }
    if sqlx::query_scalar::<_, i64>(
        "SELECT user_id FROM team_memberships WHERE team_id = $1 LIMIT 1",
    )
    .bind(team_id)
    .fetch_optional(&state.pool)
    .await?
    .is_some()
    {
        return Err(ApiError::conflict(
            "Move or remove its members before deleting this team.",
        ));
    }
    if sqlx::query_scalar::<_, i64>(
        "SELECT id FROM workspace_invitations WHERE team_id = $1 AND accepted_at IS NULL LIMIT 1",
    )
    .bind(team_id)
    .fetch_optional(&state.pool)
    .await?
    .is_some()
    {
        return Err(ApiError::conflict(
            "Revoke pending invitations to this team before deleting it.",
        ));
    }
    sqlx::query("DELETE FROM teams WHERE id = $1 AND workspace_id = $2")
        .bind(team_id)
        .bind(workspace_id)
        .execute(&state.pool)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TeamMemberInput {
    user_id: i64,
    role: String,
}

async fn add_team_member(
    Path((workspace_id, team_id)): Path<(i64, i64)>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    Json(input): Json<TeamMemberInput>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let workspace = workspace_from_path(&state.pool, user.id, workspace_id).await?;
    require_admin(&workspace)?;
    if !["lead", "member"].contains(&input.role.as_str()) {
        return Err(ApiError::bad_request("Choose member or team lead."));
    }
    if sqlx::query_scalar::<_, i64>("SELECT id FROM teams WHERE id = $1 AND workspace_id = $2")
        .bind(team_id)
        .bind(workspace_id)
        .fetch_optional(&state.pool)
        .await?
        .is_none()
    {
        return Err(ApiError::not_found("Team not found."));
    }
    if sqlx::query_scalar::<_, i64>(
        "SELECT user_id FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2",
    )
    .bind(workspace_id)
    .bind(input.user_id)
    .fetch_optional(&state.pool)
    .await?
    .is_none()
    {
        return Err(ApiError::bad_request("Choose a member of this workspace."));
    }
    sqlx::query(
        "INSERT INTO team_memberships (team_id, user_id, role) VALUES ($1, $2, $3)
         ON CONFLICT(team_id, user_id) DO UPDATE SET role = excluded.role",
    )
    .bind(team_id)
    .bind(input.user_id)
    .bind(&input.role)
    .execute(&state.pool)
    .await?;
    Ok(Json(
        json!({ "teamId": team_id, "userId": input.user_id, "role": input.role }),
    ))
}

async fn remove_team_member(
    Path((workspace_id, team_id, user_id)): Path<(i64, i64, i64)>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
) -> Result<StatusCode, ApiError> {
    let workspace = workspace_from_path(&state.pool, user.id, workspace_id).await?;
    require_admin(&workspace)?;
    if sqlx::query_scalar::<_, i64>("SELECT id FROM teams WHERE id = $1 AND workspace_id = $2")
        .bind(team_id)
        .bind(workspace_id)
        .fetch_optional(&state.pool)
        .await?
        .is_none()
    {
        return Err(ApiError::not_found("Team not found."));
    }
    sqlx::query("DELETE FROM team_memberships WHERE team_id = $1 AND user_id = $2")
        .bind(team_id)
        .bind(user_id)
        .execute(&state.pool)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InviteInput {
    email: String,
    role: Option<String>,
    team_id: Option<i64>,
}

#[derive(Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
struct InvitationView {
    id: i64,
    email: String,
    role: String,
    team_id: Option<i64>,
    team_name: Option<String>,
    expires_at: i64,
    created_at: String,
}

async fn list_invitations(
    Path(workspace_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let workspace = workspace_from_path(&state.pool, user.id, workspace_id).await?;
    require_admin(&workspace)?;
    let invitations = sqlx::query_as::<_, InvitationView>(
        "SELECT i.id, i.email, i.role, i.team_id, t.name AS team_name,
         i.expires_at, i.created_at
         FROM workspace_invitations i LEFT JOIN teams t ON t.id = i.team_id
         WHERE i.workspace_id = $1 AND i.accepted_at IS NULL AND i.expires_at > $2
         ORDER BY i.created_at DESC",
    )
    .bind(workspace_id)
    .bind(auth::now_ms())
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(json!({ "invitations": invitations })))
}

async fn revoke_invitation(
    Path((workspace_id, invitation_id)): Path<(i64, i64)>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
) -> Result<StatusCode, ApiError> {
    let workspace = workspace_from_path(&state.pool, user.id, workspace_id).await?;
    require_admin(&workspace)?;
    let result = sqlx::query(
        "DELETE FROM workspace_invitations WHERE id = $1 AND workspace_id = $2 AND accepted_at IS NULL",
    )
    .bind(invitation_id)
    .bind(workspace_id)
    .execute(&state.pool)
    .await?;
    if result.rows_affected() == 0 {
        return Err(ApiError::not_found("Pending invitation not found."));
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn create_invitation(
    Path(workspace_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    Json(input): Json<InviteInput>,
) -> Result<(StatusCode, Json<serde_json::Value>), ApiError> {
    let workspace = workspace_from_path(&state.pool, user.id, workspace_id).await?;
    require_admin(&workspace)?;
    let email = normalize_email(&input.email)
        .ok_or_else(|| ApiError::bad_request("Enter a valid email address."))?;
    let role = input.role.unwrap_or_else(|| "member".to_owned());
    if !["member", "admin"].contains(&role.as_str()) {
        return Err(ApiError::bad_request("Choose member or admin access."));
    }
    if let Some(team_id) = input.team_id {
        if sqlx::query_scalar::<_, i64>("SELECT id FROM teams WHERE id = $1 AND workspace_id = $2")
            .bind(team_id)
            .bind(workspace_id)
            .fetch_optional(&state.pool)
            .await?
            .is_none()
        {
            return Err(ApiError::bad_request("Choose a team in this workspace."));
        }
    }
    if sqlx::query_scalar::<_, i64>(
        "SELECT user_id FROM workspace_memberships
         WHERE workspace_id = $1 AND user_id = (SELECT id FROM users WHERE email = $2)",
    )
    .bind(workspace_id)
    .bind(&email)
    .fetch_optional(&state.pool)
    .await?
    .is_some()
    {
        return Err(ApiError::conflict(
            "This person is already a workspace member.",
        ));
    }
    if sqlx::query_scalar::<_, i64>(
        "SELECT id FROM workspace_invitations WHERE workspace_id = $1 AND email = $2
         AND team_id IS NOT DISTINCT FROM $3 AND accepted_at IS NULL AND expires_at > $4 LIMIT 1",
    )
    .bind(workspace_id)
    .bind(&email)
    .bind(input.team_id)
    .bind(auth::now_ms())
    .fetch_optional(&state.pool)
    .await?
    .is_some()
    {
        return Err(ApiError::conflict(
            "There is already a pending invitation for this person and team.",
        ));
    }

    let mut random_bytes = [0_u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut random_bytes);
    let token = URL_SAFE_NO_PAD.encode(random_bytes);
    let expires_at = auth::now_ms() + INVITE_TTL_MS;
    let invitation_id = sqlx::query_scalar::<_, i64>(
        "INSERT INTO workspace_invitations (workspace_id, email, role, team_id, token_hash, invited_by, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
    )
    .bind(workspace_id)
    .bind(&email)
    .bind(&role)
    .bind(input.team_id)
    .bind(auth::hash_token(&token))
    .bind(user.id)
    .bind(expires_at)
    .fetch_one(&state.pool)
    .await?;
    let app_origin = state.settings.app_origin.trim_end_matches('/');
    let invite_url = format!("{app_origin}/?invite={token}");

    // Deliver by email when SMTP is configured; the invite URL stays in the
    // response either way, and send failures are logged, not fatal.
    let mut email_sent = false;
    if let Some(smtp) = state.settings.smtp.as_ref() {
        match crate::email::send_invitation_email(
            smtp,
            &email,
            &user.name,
            &workspace.name,
            &role,
            &invite_url,
        )
        .await
        {
            Ok(()) => email_sent = true,
            Err(error) => tracing::warn!(error = %error, "invitation email could not be sent"),
        }
    }

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "id": invitation_id,
            "email": email,
            "role": role,
            "teamId": input.team_id,
            "inviteUrl": invite_url,
            "expiresAt": expires_at,
            "emailSent": email_sent,
        })),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiTokenInput {
    name: String,
}

#[derive(Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
struct ApiTokenView {
    id: i64,
    name: String,
    token_prefix: String,
    created_at: String,
    last_used_at: Option<String>,
}

async fn list_api_tokens(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let tokens = sqlx::query_as::<_, ApiTokenView>(
        "SELECT id, name, token_prefix, created_at, last_used_at
         FROM api_tokens WHERE user_id = $1 ORDER BY id",
    )
    .bind(user.id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(json!({ "tokens": tokens })))
}

async fn create_api_token(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    Json(input): Json<ApiTokenInput>,
) -> Result<(StatusCode, Json<serde_json::Value>), ApiError> {
    let name = input.name.trim();
    if name.is_empty() || name.chars().count() > 60 {
        return Err(ApiError::bad_request("Token name must be 1–60 characters."));
    }
    let token = auth::generate_api_token();
    let prefix = auth::api_token_display_prefix(&token);
    let (token_id, created_at) = sqlx::query_as::<_, (i64, String)>(
        "INSERT INTO api_tokens (user_id, name, token_prefix, token_hash)
         VALUES ($1, $2, $3, $4) RETURNING id, created_at",
    )
    .bind(user.id)
    .bind(name)
    .bind(&prefix)
    .bind(auth::hash_token(&token))
    .fetch_one(&state.pool)
    .await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "id": token_id,
            "name": name,
            "tokenPrefix": prefix,
            "token": token,
            "createdAt": created_at,
        })),
    ))
}

async fn revoke_api_token(
    Path(token_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
) -> Result<StatusCode, ApiError> {
    let result = sqlx::query("DELETE FROM api_tokens WHERE id = $1 AND user_id = $2")
        .bind(token_id)
        .bind(user.id)
        .execute(&state.pool)
        .await?;
    if result.rows_affected() == 0 {
        return Err(ApiError::not_found("API token not found."));
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AcceptInvitationInput {
    invite_token: String,
}

async fn accept_invitation(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    Json(input): Json<AcceptInvitationInput>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let invitation = sqlx::query_as::<_, InvitationRecord>(
        "SELECT id, workspace_id, email, role, team_id
         FROM workspace_invitations WHERE token_hash = $1 AND accepted_at IS NULL AND expires_at > $2",
    )
    .bind(auth::hash_token(&input.invite_token))
    .bind(auth::now_ms())
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::bad_request("This invitation is invalid or expired."))?;
    if !invitation.email.eq_ignore_ascii_case(&user.email) {
        return Err(ApiError::bad_request(
            "This invitation is addressed to another email.",
        ));
    }
    let mut transaction = state.pool.begin().await?;
    sqlx::query(
        "INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, $3)
         ON CONFLICT(workspace_id, user_id) DO NOTHING",
    )
    .bind(invitation.workspace_id)
    .bind(user.id)
    .bind(&invitation.role)
    .execute(&mut *transaction)
    .await?;
    if let Some(team_id) = invitation.team_id {
        sqlx::query("INSERT INTO team_memberships (team_id, user_id, role) VALUES ($1, $2, 'member') ON CONFLICT (team_id, user_id) DO NOTHING")
            .bind(team_id)
            .bind(user.id)
            .execute(&mut *transaction)
            .await?;
    }
    sqlx::query("UPDATE workspace_invitations SET accepted_at = $1 WHERE id = $2")
        .bind(auth::now_ms())
        .bind(invitation.id)
        .execute(&mut *transaction)
        .await?;
    transaction.commit().await?;

    let workspaces = workspaces_for_user(&state.pool, user.id).await?;
    Ok(Json(json!({
        "user": auth::UserView::from(&user),
        "workspaces": workspaces,
        "activeWorkspaceId": invitation.workspace_id,
    })))
}

#[derive(Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
struct ProjectView {
    id: i64,
    name: String,
    description: Option<String>,
    created_at: String,
}

async fn list_projects(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<ProjectView>>, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    let projects = sqlx::query_as::<_, ProjectView>(
        "SELECT id, name, description, created_at FROM projects WHERE workspace_id = $1 ORDER BY name",
    )
    .bind(workspace.id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(projects))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectCreate {
    name: String,
    description: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectUpdate {
    name: Option<String>,
    description: Option<String>,
}

fn validate_project_name(name: &str) -> Result<(), ApiError> {
    if !(2..=80).contains(&name.chars().count()) {
        return Err(ApiError::bad_request(
            "Project name must be 2–80 characters.",
        ));
    }
    Ok(())
}

fn validate_project_description(description: &str) -> Result<(), ApiError> {
    if description.chars().count() > 2_000 {
        return Err(ApiError::bad_request(
            "Project description must be 2,000 characters or fewer.",
        ));
    }
    Ok(())
}

async fn get_project(
    pool: &PgPool,
    project_id: i64,
    workspace_id: i64,
) -> Result<ProjectView, ApiError> {
    sqlx::query_as::<_, ProjectView>(
        "SELECT id, name, COALESCE(description, '') AS description, created_at FROM projects
         WHERE id = $1 AND workspace_id = $2",
    )
    .bind(project_id)
    .bind(workspace_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| ApiError::not_found("Project not found."))
}

async fn create_project(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<ProjectCreate>,
) -> Result<(StatusCode, Json<ProjectView>), ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    let name = input.name.trim().to_owned();
    validate_project_name(&name)?;
    let description = input.description.unwrap_or_default();
    validate_project_description(&description)?;
    let project_id = sqlx::query_scalar::<_, i64>(
        "INSERT INTO projects (name, description, workspace_id) VALUES ($1, $2, $3) RETURNING id",
    )
    .bind(name)
    .bind(description)
    .bind(workspace.id)
    .fetch_one(&state.pool)
    .await?;
    let project = get_project(&state.pool, project_id, workspace.id).await?;
    Ok((StatusCode::CREATED, Json(project)))
}

async fn update_project(
    Path(project_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<ProjectUpdate>,
) -> Result<Json<ProjectView>, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    let existing = get_project(&state.pool, project_id, workspace.id).await?;
    let name = input.name.map(|value| value.trim().to_owned());
    let name = match &name {
        Some(name) => name.clone(),
        None => existing.name.clone(),
    };
    validate_project_name(&name)?;
    let description = match input.description {
        Some(description) => description,
        None => existing.description.clone().unwrap_or_default(),
    };
    validate_project_description(&description)?;
    sqlx::query(
        "UPDATE projects SET name = $1, description = $2 WHERE id = $3 AND workspace_id = $4",
    )
    .bind(name)
    .bind(description)
    .bind(project_id)
    .bind(workspace.id)
    .execute(&state.pool)
    .await?;
    Ok(Json(
        get_project(&state.pool, project_id, workspace.id).await?,
    ))
}

async fn delete_project(
    Path(project_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<StatusCode, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    let result = sqlx::query("DELETE FROM projects WHERE id = $1 AND workspace_id = $2")
        .bind(project_id)
        .bind(workspace.id)
        .execute(&state.pool)
        .await?;
    if result.rows_affected() == 0 {
        return Err(ApiError::not_found("Project not found."));
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, FromRow, Clone)]
#[serde(rename_all = "camelCase")]
struct TaskView {
    id: i64,
    title: String,
    description: String,
    status: String,
    priority: String,
    issue_type: String,
    due_date: Option<String>,
    created_at: String,
    updated_at: String,
    project_id: Option<i64>,
    workspace_id: Option<i64>,
    assignee_id: Option<i64>,
    assignee_name: Option<String>,
    assignee_avatar_url: Option<String>,
    labels: String,
    comment_count: i64,
    attachment_count: i64,
    parent_task_id: Option<i64>,
    subtask_count: i64,
    subtask_done_count: i64,
    sprint_id: Option<i64>,
    rank: i32,
    blocked_count: i64,
    blocking_count: i64,
    total_minutes: i64,
}

const TASK_SELECT_SQL: &str = "SELECT t.id, t.title, COALESCE(t.description, '') AS description, t.status, t.priority, t.issue_type, t.due_date,
         t.created_at, t.updated_at, t.project_id, t.workspace_id, t.assignee_id,
         u.display_name AS assignee_name,
         CASE WHEN u.avatar_stored_name IS NOT NULL THEN '/api/users/' || t.assignee_id || '/avatar' ELSE NULL END AS assignee_avatar_url,
         COALESCE((SELECT string_agg(tl.label, ',' ORDER BY tl.label) FROM task_labels tl WHERE tl.task_id = t.id), '') AS labels,
         (SELECT COUNT(*) FROM task_comments tc WHERE tc.task_id = t.id) AS comment_count,
         (SELECT COUNT(*) FROM task_attachments ta WHERE ta.task_id = t.id) AS attachment_count,
         t.parent_task_id,
         (SELECT COUNT(*) FROM tasks c WHERE c.parent_task_id = t.id) AS subtask_count,
         (SELECT COUNT(*) FROM tasks c WHERE c.parent_task_id = t.id AND c.status = 'Done Complete') AS subtask_done_count,
         t.sprint_id,
         t.rank,
         (SELECT COUNT(*) FROM task_dependencies d JOIN tasks b ON b.id = d.blocker_task_id
           WHERE d.blocked_task_id = t.id AND b.status NOT IN ('Done Complete', 'Done Cancelled')) AS blocked_count,
         (SELECT COUNT(*) FROM task_dependencies d JOIN tasks b ON b.id = d.blocked_task_id
           WHERE d.blocker_task_id = t.id AND b.status NOT IN ('Done Complete', 'Done Cancelled')) AS blocking_count,
         (SELECT COALESCE(SUM(te.minutes), 0) FROM task_time_entries te WHERE te.task_id = t.id) AS total_minutes
         FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TaskQuery {
    limit: Option<String>,
    cursor: Option<String>,
}

async fn list_tasks(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<TaskQuery>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    let limit = query
        .limit
        .as_deref()
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(100)
        .clamp(1, 100);
    let cursor = query
        .cursor
        .as_deref()
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(0)
        .max(0);
    let rows = sqlx::query_as::<_, TaskView>(&format!(
        "{TASK_SELECT_SQL} WHERE t.workspace_id = $1 AND t.id > $2 ORDER BY t.id LIMIT $3"
    ))
    .bind(workspace.id)
    .bind(cursor)
    .bind(limit + 1)
    .fetch_all(&state.pool)
    .await?;
    let has_more = rows.len() as i64 > limit;
    let items = rows.into_iter().take(limit as usize).collect::<Vec<_>>();
    let next_cursor = if has_more {
        items.last().map(|task| task.id)
    } else {
        None
    };
    let total = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM tasks WHERE workspace_id = $1")
        .bind(workspace.id)
        .fetch_one(&state.pool)
        .await?;
    Ok(Json(
        json!({ "items": items, "nextCursor": next_cursor, "total": total }),
    ))
}

fn deserialize_optional_id<'de, D>(deserializer: D) -> Result<Option<i64>, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Option::<serde_json::Value>::deserialize(deserializer)?;
    match value {
        None | Some(serde_json::Value::Null) => Ok(None),
        Some(serde_json::Value::Number(number)) => number
            .as_i64()
            .map(Some)
            .ok_or_else(|| serde::de::Error::custom("expected an integer identifier")),
        Some(serde_json::Value::String(value)) => value
            .parse::<i64>()
            .map(Some)
            .map_err(serde::de::Error::custom),
        _ => Err(serde::de::Error::custom("expected an integer identifier")),
    }
}

fn deserialize_nullable_string<'de, D>(deserializer: D) -> Result<Option<Option<String>>, D::Error>
where
    D: Deserializer<'de>,
{
    // Deserialized only when the field is present, so `None` here means an
    // explicit JSON null (clear the value), not an omitted field.
    Ok(Some(Option::<String>::deserialize(deserializer)?))
}

fn deserialize_nullable_id<'de, D>(deserializer: D) -> Result<Option<Option<i64>>, D::Error>
where
    D: Deserializer<'de>,
{
    // Deserialized only when the field is present: outer `None` = omitted
    // (keep the stored value), `Some(None)` = explicit null (clear it).
    let value = serde_json::Value::deserialize(deserializer)?;
    match value {
        serde_json::Value::Null => Ok(Some(None)),
        serde_json::Value::Number(number) => number
            .as_i64()
            .ok_or_else(|| serde::de::Error::custom("expected an integer identifier"))
            .map(Some)
            .map(Some),
        serde_json::Value::String(value) => value
            .parse::<i64>()
            .map_err(serde::de::Error::custom)
            .map(Some)
            .map(Some),
        _ => Err(serde::de::Error::custom("expected an integer identifier")),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TaskCreate {
    title: Option<String>,
    description: Option<String>,
    status: Option<String>,
    priority: Option<String>,
    due_date: Option<String>,
    #[serde(default, deserialize_with = "deserialize_optional_id")]
    project_id: Option<i64>,
    #[serde(default, deserialize_with = "deserialize_optional_id")]
    assignee_id: Option<i64>,
    issue_type: Option<String>,
    labels: Option<Vec<String>>,
    #[serde(default, deserialize_with = "deserialize_nullable_id")]
    parent_task_id: Option<Option<i64>>,
    #[serde(default, deserialize_with = "deserialize_nullable_id")]
    sprint_id: Option<Option<i64>>,
}

const TASK_STATUSES: [&str; 6] = [
    "Backlog",
    "Waiting for Development",
    "In Progress",
    "On Hold",
    "Done Complete",
    "Done Cancelled",
];
const TASK_PRIORITIES: [&str; 6] = ["Lowest", "Low", "Medium", "High", "Highest", "Urgent"];
const TASK_ISSUE_TYPES: [&str; 4] = ["Task", "Bug", "Story", "Epic"];

fn normalize_labels(labels: Vec<String>) -> Result<Vec<String>, ApiError> {
    let mut seen = HashSet::new();
    let mut normalized = Vec::new();
    for raw in labels {
        let label = raw.trim().to_owned();
        if label.is_empty() {
            continue;
        }
        if label.chars().count() > 32 {
            return Err(ApiError::bad_request(
                "Labels must be 32 characters or fewer.",
            ));
        }
        if seen.insert(label.to_lowercase()) {
            normalized.push(label);
            if normalized.len() > 10 {
                return Err(ApiError::bad_request("A task can have at most 10 labels."));
            }
        }
    }
    Ok(normalized)
}

async fn activity_user_name(pool: &PgPool, user_id: Option<i64>) -> String {
    match user_id {
        Some(id) => {
            let name =
                sqlx::query_scalar::<_, String>("SELECT display_name FROM users WHERE id = $1")
                    .bind(id)
                    .fetch_optional(pool)
                    .await;
            name.ok().flatten().unwrap_or_else(|| "a member".to_owned())
        }
        None => "Unassigned".to_owned(),
    }
}

fn truncate_activity_text(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        text.to_owned()
    } else {
        let mut truncated: String = text.chars().take(max_chars.saturating_sub(1)).collect();
        truncated.push('…');
        truncated
    }
}

async fn get_task_route(
    Path(task_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<TaskView>, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    let task = get_task(&state.pool, task_id, workspace.id).await?;
    Ok(Json(task))
}

async fn validate_parent_task(
    pool: &PgPool,
    workspace_id: i64,
    parent_task_id: i64,
    excluding_task_id: Option<i64>,
) -> Result<(), ApiError> {
    if excluding_task_id == Some(parent_task_id) {
        return Err(ApiError::bad_request("A task cannot be its own parent."));
    }
    let parent = sqlx::query_scalar::<_, Option<i64>>(
        "SELECT parent_task_id FROM tasks WHERE id = $1 AND workspace_id = $2",
    )
    .bind(parent_task_id)
    .bind(workspace_id)
    .fetch_optional(pool)
    .await?;
    match parent {
        None => {
            return Err(ApiError::bad_request(
                "The selected parent task is not in this workspace.",
            ));
        }
        Some(existing_parent) => {
            if existing_parent.is_some() {
                return Err(ApiError::bad_request(
                    "Subtasks cannot have their own subtasks.",
                ));
            }
        }
    }
    Ok(())
}

async fn task_parent_label(pool: &PgPool, task_id: Option<i64>) -> String {
    match task_id {
        Some(id) => sqlx::query_scalar::<_, String>("SELECT title FROM tasks WHERE id = $1")
            .bind(id)
            .fetch_optional(pool)
            .await
            .ok()
            .flatten()
            .map(|title| format!("\"{}\"", truncate_activity_text(&title, 40)))
            .unwrap_or_else(|| "none".to_owned()),
        None => "none".to_owned(),
    }
}

async fn get_task(pool: &PgPool, task_id: i64, workspace_id: i64) -> Result<TaskView, ApiError> {
    sqlx::query_as::<_, TaskView>(&format!(
        "{TASK_SELECT_SQL} WHERE t.id = $1 AND t.workspace_id = $2"
    ))
    .bind(task_id)
    .bind(workspace_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| ApiError::not_found("Task not found."))
}

async fn create_task(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<TaskCreate>,
) -> Result<(StatusCode, Json<TaskView>), ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    let title = input.title.unwrap_or_default().trim().to_owned();
    let description = input.description.unwrap_or_default();
    let status = input.status.unwrap_or_else(|| "Backlog".to_owned());
    let priority = input.priority.unwrap_or_else(|| "Medium".to_owned());
    if title.is_empty() {
        return Err(ApiError::bad_request("Task title is required."));
    }
    if description.chars().count() > 10_000 {
        return Err(ApiError::bad_request(
            "Task description must be 10,000 characters or fewer.",
        ));
    }
    if !TASK_STATUSES.contains(&status.as_str()) {
        return Err(ApiError::bad_request("Invalid task status."));
    }
    if !TASK_PRIORITIES.contains(&priority.as_str()) {
        return Err(ApiError::bad_request("Invalid task priority."));
    }
    let issue_type = input.issue_type.unwrap_or_else(|| "Task".to_owned());
    if !TASK_ISSUE_TYPES.contains(&issue_type.as_str()) {
        return Err(ApiError::bad_request("Invalid task issue type."));
    }
    let labels = normalize_labels(input.labels.unwrap_or_default())?;
    if let Some(assignee_id) = input.assignee_id {
        let is_member = sqlx::query_scalar::<_, i64>(
            "SELECT user_id FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2",
        )
        .bind(workspace.id)
        .bind(assignee_id)
        .fetch_optional(&state.pool)
        .await?;
        if is_member.is_none() {
            return Err(ApiError::bad_request(
                "The selected assignee is not a member of this workspace.",
            ));
        }
    }
    if let Some(project_id) = input.project_id {
        if sqlx::query_scalar::<_, i64>(
            "SELECT id FROM projects WHERE id = $1 AND workspace_id = $2",
        )
        .bind(project_id)
        .bind(workspace.id)
        .fetch_optional(&state.pool)
        .await?
        .is_none()
        {
            return Err(ApiError::bad_request(
                "The selected project is not in this workspace.",
            ));
        }
    }
    let parent_task_id = input.parent_task_id.flatten();
    if let Some(parent_id) = parent_task_id {
        validate_parent_task(&state.pool, workspace.id, parent_id, None).await?;
    }
    let sprint_id = input.sprint_id.flatten();
    if let Some(sprint) = sprint_id {
        validate_sprint_membership(&state.pool, workspace.id, sprint).await?;
    }
    // Precompute the assignment notification; the creator never notifies themselves.
    let assignment_notification = if let Some(assignee_id) = input.assignee_id {
        if assignee_id != user.id {
            let actor_name = activity_user_name(&state.pool, Some(user.id)).await;
            Some((
                assignee_id,
                format!(
                    "{} assigned you \"{}\"",
                    actor_name,
                    truncate_activity_text(&title, 80)
                ),
            ))
        } else {
            None
        }
    } else {
        None
    };
    let created_detail = format!("Created as {issue_type} ({priority})");
    // New tasks join the end of their column: rank = column max + 1.
    let task_id = sqlx::query_scalar::<_, i64>(
        "INSERT INTO tasks (project_id, workspace_id, title, description, status, priority, due_date, assignee_id, issue_type, parent_task_id, sprint_id, rank)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
                 COALESCE((SELECT MAX(rank) + 1 FROM tasks WHERE workspace_id = $2 AND status = $5), 1))
         RETURNING id",
    )
    .bind(input.project_id)
    .bind(workspace.id)
    .bind(title)
    .bind(description)
    .bind(status)
    .bind(priority)
    .bind(input.due_date)
    .bind(input.assignee_id)
    .bind(issue_type)
    .bind(parent_task_id)
    .bind(sprint_id)
    .fetch_one(&state.pool)
    .await?;
    for label in &labels {
        sqlx::query("INSERT INTO task_labels (task_id, label) VALUES ($1, $2)")
            .bind(task_id)
            .bind(label)
            .execute(&state.pool)
            .await?;
    }
    sqlx::query(
        "INSERT INTO task_activity (task_id, workspace_id, actor_id, action, detail)
         VALUES ($1, $2, $3, 'created', $4)",
    )
    .bind(task_id)
    .bind(workspace.id)
    .bind(user.id)
    .bind(created_detail)
    .execute(&state.pool)
    .await?;
    if let Some((assignee_id, summary)) = assignment_notification {
        push_notification(
            &state,
            assignee_id,
            user.id,
            workspace.id,
            task_id,
            "assignment",
            &summary,
        )
        .await;
    }
    let task = get_task(&state.pool, task_id, workspace.id).await?;
    Ok((StatusCode::CREATED, Json(task)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TaskUpdate {
    title: Option<String>,
    description: Option<String>,
    status: Option<String>,
    priority: Option<String>,
    #[serde(default, deserialize_with = "deserialize_nullable_string")]
    due_date: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_nullable_id")]
    assignee_id: Option<Option<i64>>,
    issue_type: Option<String>,
    labels: Option<Vec<String>>,
    #[serde(default, deserialize_with = "deserialize_nullable_id")]
    parent_task_id: Option<Option<i64>>,
    #[serde(default, deserialize_with = "deserialize_nullable_id")]
    sprint_id: Option<Option<i64>>,
}

async fn update_task(
    Path(task_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<TaskUpdate>,
) -> Result<Json<TaskView>, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    let existing = get_task(&state.pool, task_id, workspace.id).await?;
    let mut changes: Vec<String> = Vec::new();
    if let Some(new_title) = input.title.as_deref().map(str::trim) {
        if new_title != existing.title {
            changes.push(format!(
                "title: \"{}\" → \"{}\"",
                truncate_activity_text(&existing.title, 60),
                truncate_activity_text(new_title, 60)
            ));
        }
    }
    if let Some(new_description) = input.description.as_deref() {
        if new_description != existing.description {
            changes.push("description updated".to_owned());
        }
    }
    if let Some(new_status) = input.status.as_deref() {
        if new_status != existing.status {
            changes.push(format!("status: {} → {}", existing.status, new_status));
        }
    }
    if let Some(new_priority) = input.priority.as_deref() {
        if new_priority != existing.priority {
            changes.push(format!(
                "priority: {} → {}",
                existing.priority, new_priority
            ));
        }
    }
    if let Some(due_date) = input.due_date.as_ref() {
        if due_date.as_deref() != existing.due_date.as_deref() {
            changes.push(format!(
                "due date: {} → {}",
                existing.due_date.as_deref().unwrap_or("none"),
                due_date.as_deref().unwrap_or("none")
            ));
        }
    }
    if let Some(new_issue_type) = input.issue_type.as_deref() {
        if new_issue_type != existing.issue_type {
            changes.push(format!(
                "issue type: {} → {}",
                existing.issue_type, new_issue_type
            ));
        }
    }
    let assignee_id = match input.assignee_id {
        Some(assignee) => assignee,
        None => existing.assignee_id,
    };
    if assignee_id != existing.assignee_id {
        let old_name = activity_user_name(&state.pool, existing.assignee_id).await;
        let new_name = activity_user_name(&state.pool, assignee_id).await;
        changes.push(format!("assignee: {} → {}", old_name, new_name));
    }
    let normalized_labels = match input.labels {
        Some(labels) => Some(normalize_labels(labels)?),
        None => None,
    };
    if let Some(new_labels) = normalized_labels.as_ref() {
        let old_labels: Vec<String> = existing
            .labels
            .split(',')
            .map(str::trim)
            .filter(|label| !label.is_empty())
            .map(str::to_owned)
            .collect();
        if old_labels.as_slice() != new_labels.as_slice() {
            let render = |labels: &[String]| {
                if labels.is_empty() {
                    "none".to_owned()
                } else {
                    labels.join(", ")
                }
            };
            changes.push(format!(
                "labels: {} → {}",
                render(&old_labels),
                render(new_labels)
            ));
        }
    }
    let parent_task_id = match input.parent_task_id {
        Some(parent) => parent,
        None => existing.parent_task_id,
    };
    if parent_task_id != existing.parent_task_id {
        if let Some(new_parent) = parent_task_id {
            if new_parent == task_id {
                return Err(ApiError::bad_request("A task cannot be its own parent."));
            }
            if existing.subtask_count > 0 {
                return Err(ApiError::bad_request(
                    "Tasks that already have subtasks cannot become subtasks.",
                ));
            }
            validate_parent_task(&state.pool, workspace.id, new_parent, Some(task_id)).await?;
        }
        let old_label = task_parent_label(&state.pool, existing.parent_task_id).await;
        let new_label = task_parent_label(&state.pool, parent_task_id).await;
        changes.push(format!("parent task: {} → {}", old_label, new_label));
    }
    let sprint_id = match input.sprint_id {
        Some(sprint) => sprint,
        None => existing.sprint_id,
    };
    if let Some(sprint) = sprint_id {
        validate_sprint_membership(&state.pool, workspace.id, sprint).await?;
    }
    let title = input.title.unwrap_or(existing.title).trim().to_owned();
    let description = input.description.unwrap_or(existing.description);
    let status = input.status.unwrap_or_else(|| existing.status.clone());
    let priority = input.priority.unwrap_or(existing.priority);
    let due_date = input.due_date.unwrap_or(existing.due_date);
    let issue_type = input.issue_type.unwrap_or(existing.issue_type);
    if title.is_empty() {
        return Err(ApiError::bad_request("Task title is required."));
    }
    if description.chars().count() > 10_000 {
        return Err(ApiError::bad_request(
            "Task description must be 10,000 characters or fewer.",
        ));
    }
    if !TASK_STATUSES.contains(&status.as_str()) {
        return Err(ApiError::bad_request("Invalid task status."));
    }
    if !TASK_PRIORITIES.contains(&priority.as_str()) {
        return Err(ApiError::bad_request("Invalid task priority."));
    }
    if !TASK_ISSUE_TYPES.contains(&issue_type.as_str()) {
        return Err(ApiError::bad_request("Invalid task issue type."));
    }
    if let Some(assignee_id) = assignee_id {
        let is_member = sqlx::query_scalar::<_, i64>(
            "SELECT user_id FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2",
        )
        .bind(workspace.id)
        .bind(assignee_id)
        .fetch_optional(&state.pool)
        .await?;
        if is_member.is_none() {
            return Err(ApiError::bad_request(
                "The selected assignee is not a member of this workspace.",
            ));
        }
    }
    // Precompute the assignment notification for a newly assigned member.
    let assignment_notification = if let Some(new_assignee) = assignee_id {
        if new_assignee != user.id && assignee_id != existing.assignee_id {
            let actor_name = activity_user_name(&state.pool, Some(user.id)).await;
            Some((
                new_assignee,
                format!(
                    "{} assigned you \"{}\"",
                    actor_name,
                    truncate_activity_text(&title, 80)
                ),
            ))
        } else {
            None
        }
    } else {
        None
    };
    // A status change moves the task to the end of the target column, matching
    // task creation and the drag-reorder endpoint; other edits keep the rank.
    let next_rank = if status != existing.status {
        sqlx::query_scalar::<_, i32>(
            "SELECT COALESCE(MAX(rank), 0) + 1 FROM tasks WHERE workspace_id = $1 AND status = $2",
        )
        .bind(workspace.id)
        .bind(&status)
        .fetch_one(&state.pool)
        .await?
    } else {
        existing.rank
    };
    let mut transaction = state.pool.begin().await?;
    sqlx::query(
        "UPDATE tasks SET title = $1, description = $2, status = $3, priority = $4, due_date = $5, assignee_id = $6, issue_type = $7, parent_task_id = $8, sprint_id = $9, rank = $12,
         updated_at = to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
         WHERE id = $10 AND workspace_id = $11",
    )
    .bind(title)
    .bind(description)
    .bind(status)
    .bind(priority)
    .bind(due_date)
    .bind(assignee_id)
    .bind(issue_type)
    .bind(parent_task_id)
    .bind(sprint_id)
    .bind(task_id)
    .bind(workspace.id)
    .bind(next_rank)
    .execute(&mut *transaction)
    .await?;
    if let Some(labels) = normalized_labels {
        sqlx::query("DELETE FROM task_labels WHERE task_id = $1")
            .bind(task_id)
            .execute(&mut *transaction)
            .await?;
        for label in &labels {
            sqlx::query("INSERT INTO task_labels (task_id, label) VALUES ($1, $2)")
                .bind(task_id)
                .bind(label)
                .execute(&mut *transaction)
                .await?;
        }
    }
    if !changes.is_empty() {
        let detail = truncate_activity_text(&changes.join("; "), 1_000);
        sqlx::query(
            "INSERT INTO task_activity (task_id, workspace_id, actor_id, action, detail)
             VALUES ($1, $2, $3, 'updated', $4)",
        )
        .bind(task_id)
        .bind(workspace.id)
        .bind(user.id)
        .bind(detail)
        .execute(&mut *transaction)
        .await?;
    }
    transaction.commit().await?;
    if let Some((new_assignee, summary)) = assignment_notification {
        push_notification(
            &state,
            new_assignee,
            user.id,
            workspace.id,
            task_id,
            "assignment",
            &summary,
        )
        .await;
    }
    Ok(Json(get_task(&state.pool, task_id, workspace.id).await?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TaskPositionInput {
    status: Option<String>,
    #[serde(default, deserialize_with = "deserialize_nullable_id")]
    before_id: Option<Option<i64>>,
}

/// Manual board ordering (drag-and-drop): moves a task into `status` (default:
/// its current column) at the position identified by `beforeId` — the card it
/// should land directly above; `null` appends to the end of the column. The
/// whole target column is renumbered (rank = position + 1) afterwards. Gaps in
/// rank are fine — only relative order matters.
async fn reorder_task(
    Path(task_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<TaskPositionInput>,
) -> Result<Json<TaskView>, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    let existing = get_task(&state.pool, task_id, workspace.id).await?;
    let status = input.status.unwrap_or_else(|| existing.status.clone());
    if !TASK_STATUSES.contains(&status.as_str()) {
        return Err(ApiError::bad_request("Invalid task status."));
    }
    // The target column in current board order, excluding the dragged card.
    let column_ids: Vec<i64> = sqlx::query_scalar(
        "SELECT id FROM tasks WHERE workspace_id = $1 AND status = $2 AND id <> $3 ORDER BY rank, id",
    )
    .bind(workspace.id)
    .bind(&status)
    .bind(task_id)
    .fetch_all(&state.pool)
    .await?;
    let insert_at = match input.before_id.flatten() {
        Some(before) if before == task_id => {
            return Err(ApiError::bad_request(
                "A task cannot be dropped onto itself.",
            ));
        }
        Some(before) => column_ids
            .iter()
            .position(|id| *id == before)
            .ok_or_else(|| {
                ApiError::bad_request(
                    "The card before the drop position is not in the target column.",
                )
            })?,
        None => column_ids.len(),
    };
    let mut new_order = column_ids;
    new_order.insert(insert_at, task_id);

    let mut transaction = state.pool.begin().await?;
    for (position, id) in new_order.iter().enumerate() {
        let rank = position as i32 + 1;
        if *id == task_id {
            sqlx::query(
                "UPDATE tasks SET status = $1, rank = $2, updated_at = to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
                 WHERE id = $3 AND workspace_id = $4",
            )
            .bind(&status)
            .bind(rank)
            .bind(task_id)
            .bind(workspace.id)
            .execute(&mut *transaction)
            .await?;
        } else {
            // Renumber neighbors without touching their updated_at — a drag is
            // not an edit of those tasks.
            sqlx::query("UPDATE tasks SET rank = $1 WHERE id = $2 AND workspace_id = $3")
                .bind(rank)
                .bind(id)
                .bind(workspace.id)
                .execute(&mut *transaction)
                .await?;
        }
    }
    if status != existing.status {
        let detail =
            truncate_activity_text(&format!("status: {} → {}", existing.status, status), 1_000);
        sqlx::query(
            "INSERT INTO task_activity (task_id, workspace_id, actor_id, action, detail)
             VALUES ($1, $2, $3, 'updated', $4)",
        )
        .bind(task_id)
        .bind(workspace.id)
        .bind(user.id)
        .bind(detail)
        .execute(&mut *transaction)
        .await?;
    }
    transaction.commit().await?;
    Ok(Json(get_task(&state.pool, task_id, workspace.id).await?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WipLimitsInput {
    // i32 to match the column_limits.wip_limit INTEGER (INT4) column — sqlx
    // cannot decode INT4 into i64.
    limits: HashMap<String, Option<i32>>,
}

/// Validates the whole WIP-limits set before anything is written: every key
/// must be a known task status and every non-null limit a whole number in
/// 1..=99. Returns (status, limit) pairs in a stable (sorted) order.
fn validated_wip_limits(
    limits: &HashMap<String, Option<i32>>,
) -> Result<Vec<(String, Option<i32>)>, ApiError> {
    let mut pairs: Vec<(String, Option<i32>)> = limits
        .iter()
        .map(|(status, limit)| (status.clone(), *limit))
        .collect();
    pairs.sort_by(|left, right| left.0.cmp(&right.0));
    for (status, limit) in &pairs {
        if !TASK_STATUSES.contains(&status.as_str()) {
            return Err(ApiError::bad_request("Invalid task status."));
        }
        if let Some(value) = limit {
            if !(1..=99).contains(value) {
                return Err(ApiError::bad_request(
                    "WIP limits are whole numbers between 1 and 99.",
                ));
            }
        }
    }
    Ok(pairs)
}

async fn fetch_wip_limits(
    pool: &PgPool,
    workspace_id: i64,
) -> Result<HashMap<String, i32>, ApiError> {
    let rows: Vec<(String, i32)> =
        sqlx::query_as("SELECT status, wip_limit FROM column_limits WHERE workspace_id = $1")
            .bind(workspace_id)
            .fetch_all(pool)
            .await?;
    Ok(rows.into_iter().collect())
}

/// WIP limits for the active workspace: `{ "limits": { "<status>": n } }`.
/// Columns without a row carry no limit.
async fn list_wip_limits(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    let limits = fetch_wip_limits(&state.pool, workspace.id).await?;
    Ok(Json(json!({ "limits": limits })))
}

/// Replaces the whole WIP-limits set in one transaction: a null limit clears
/// the column, an integer (1–99) sets it. The updated set is returned.
async fn update_wip_limits(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<WipLimitsInput>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    let pairs = validated_wip_limits(&input.limits)?;
    let mut transaction = state.pool.begin().await?;
    for (status, limit) in pairs {
        match limit {
            Some(value) => {
                sqlx::query(
                    "INSERT INTO column_limits (workspace_id, status, wip_limit) VALUES ($1, $2, $3)
                     ON CONFLICT (workspace_id, status) DO UPDATE SET wip_limit = excluded.wip_limit",
                )
                .bind(workspace.id)
                .bind(&status)
                .bind(value)
                .execute(&mut *transaction)
                .await?;
            }
            None => {
                sqlx::query("DELETE FROM column_limits WHERE workspace_id = $1 AND status = $2")
                    .bind(workspace.id)
                    .bind(&status)
                    .execute(&mut *transaction)
                    .await?;
            }
        }
    }
    transaction.commit().await?;
    let limits = fetch_wip_limits(&state.pool, workspace.id).await?;
    Ok(Json(json!({ "limits": limits })))
}

async fn delete_task(
    Path(task_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<StatusCode, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    // The foreign keys cascade-delete attachment rows (and subtasks) with the
    // task, but the files on disk would be orphaned — collect their names first.
    let stored_names: Vec<String> = sqlx::query_scalar(
        "WITH RECURSIVE task_tree AS (
             SELECT id FROM tasks WHERE id = $1 AND workspace_id = $2
             UNION ALL
             SELECT child.id FROM tasks child JOIN task_tree parent ON child.parent_task_id = parent.id
         )
         SELECT a.stored_name FROM task_attachments a
         WHERE a.task_id IN (SELECT id FROM task_tree)",
    )
    .bind(task_id)
    .bind(workspace.id)
    .fetch_all(&state.pool)
    .await?;
    let result = sqlx::query("DELETE FROM tasks WHERE id = $1 AND workspace_id = $2")
        .bind(task_id)
        .bind(workspace.id)
        .execute(&state.pool)
        .await?;
    if result.rows_affected() == 0 {
        return Err(ApiError::not_found("Task not found."));
    }
    let directory = std::path::Path::new(&state.settings.attachments_dir);
    for stored_name in stored_names {
        match tokio::fs::remove_file(directory.join(&stored_name)).await {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                tracing::warn!(
                    error = %error,
                    stored_name = %stored_name,
                    "attachment file could not be removed after task delete"
                );
            }
        }
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
struct DependencyView {
    id: i64,
    task_id: i64,
    title: String,
    status: String,
    assignee_name: Option<String>,
    done: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskDependenciesView {
    blocked_by: Vec<DependencyView>,
    blocking: Vec<DependencyView>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DependencyCreate {
    blocker_task_id: i64,
}

const DEPENDENCY_BLOCKED_BY_SQL: &str = "SELECT d.id, t.id AS task_id, t.title, t.status,
         u.display_name AS assignee_name,
         t.status IN ('Done Complete', 'Done Cancelled') AS done
         FROM task_dependencies d
         JOIN tasks t ON t.id = d.blocker_task_id
         LEFT JOIN users u ON u.id = t.assignee_id
         WHERE d.blocked_task_id = $1 ORDER BY d.id";

const DEPENDENCY_BLOCKING_SQL: &str = "SELECT d.id, t.id AS task_id, t.title, t.status,
         u.display_name AS assignee_name,
         t.status IN ('Done Complete', 'Done Cancelled') AS done
         FROM task_dependencies d
         JOIN tasks t ON t.id = d.blocked_task_id
         LEFT JOIN users u ON u.id = t.assignee_id
         WHERE d.blocker_task_id = $1 ORDER BY d.id";

/// Returns true when adding a `blocker -> blocked` edge would close a cycle in
/// the dependency graph. A cycle exists only if `blocked` can already reach
/// `blocker` by following existing edges (each edge is a (blocker, blocked)
/// pair). Pure so it can be unit-tested without a database.
fn would_create_cycle(edges: &[(i64, i64)], blocker: i64, blocked: i64) -> bool {
    if blocker == blocked {
        return true;
    }
    let mut stack = vec![blocked];
    let mut visited: Vec<i64> = Vec::new();
    while let Some(current) = stack.pop() {
        if current == blocker {
            return true;
        }
        if visited.contains(&current) {
            continue;
        }
        visited.push(current);
        for &(from, to) in edges {
            if from == current {
                stack.push(to);
            }
        }
    }
    false
}

async fn dependency_view(pool: &PgPool, task_id: i64) -> Result<TaskDependenciesView, ApiError> {
    let blocked_by = sqlx::query_as::<_, DependencyView>(DEPENDENCY_BLOCKED_BY_SQL)
        .bind(task_id)
        .fetch_all(pool)
        .await?;
    let blocking = sqlx::query_as::<_, DependencyView>(DEPENDENCY_BLOCKING_SQL)
        .bind(task_id)
        .fetch_all(pool)
        .await?;
    Ok(TaskDependenciesView {
        blocked_by,
        blocking,
    })
}

async fn list_task_dependencies(
    Path(task_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<TaskDependenciesView>, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    ensure_task_in_workspace(&state.pool, task_id, workspace.id).await?;
    Ok(Json(dependency_view(&state.pool, task_id).await?))
}

async fn add_task_dependency(
    Path(task_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<DependencyCreate>,
) -> Result<(StatusCode, Json<TaskDependenciesView>), ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    let task = get_task(&state.pool, task_id, workspace.id).await?;
    if input.blocker_task_id == task_id {
        return Err(ApiError::bad_request("A task cannot block itself."));
    }
    // Distinguish "no such task" from "task in another workspace" so the UI
    // can give a precise message when the task picker finds something odd.
    let blocker_workspace: Option<i64> =
        sqlx::query_scalar("SELECT workspace_id FROM tasks WHERE id = $1")
            .bind(input.blocker_task_id)
            .fetch_optional(&state.pool)
            .await?;
    match blocker_workspace {
        None => return Err(ApiError::not_found("Blocker task not found.")),
        Some(ws) if ws != workspace.id => {
            return Err(ApiError::bad_request(
                "The blocker task must be in the same workspace.",
            ));
        }
        _ => {}
    }
    let blocker_title: String = sqlx::query_scalar("SELECT title FROM tasks WHERE id = $1")
        .bind(input.blocker_task_id)
        .fetch_one(&state.pool)
        .await?;
    let duplicate = sqlx::query_scalar::<_, i64>(
        "SELECT id FROM task_dependencies WHERE blocker_task_id = $1 AND blocked_task_id = $2",
    )
    .bind(input.blocker_task_id)
    .bind(task_id)
    .fetch_optional(&state.pool)
    .await?;
    if duplicate.is_some() {
        return Err(ApiError::bad_request("This dependency already exists."));
    }
    // Cycle check over the whole workspace graph: the new edge closes a loop
    // only if the blocked task can already reach the blocker.
    let edges: Vec<(i64, i64)> = sqlx::query_as(
        "SELECT d.blocker_task_id, d.blocked_task_id FROM task_dependencies d
         JOIN tasks t ON t.id = d.blocked_task_id
         WHERE t.workspace_id = $1",
    )
    .bind(workspace.id)
    .fetch_all(&state.pool)
    .await?;
    if would_create_cycle(&edges, input.blocker_task_id, task_id) {
        return Err(ApiError::bad_request(
            "Adding this dependency would create a cycle (a task cannot block, directly or indirectly, something that blocks it).",
        ));
    }
    let mut transaction = state.pool.begin().await?;
    sqlx::query("INSERT INTO task_dependencies (blocker_task_id, blocked_task_id) VALUES ($1, $2)")
        .bind(input.blocker_task_id)
        .bind(task_id)
        .execute(&mut *transaction)
        .await?;
    let blocked_detail =
        truncate_activity_text(&format!("is now blocked by \"{}\"", blocker_title), 1_000);
    sqlx::query(
        "INSERT INTO task_activity (task_id, workspace_id, actor_id, action, detail)
         VALUES ($1, $2, $3, 'updated', $4)",
    )
    .bind(task_id)
    .bind(workspace.id)
    .bind(user.id)
    .bind(blocked_detail)
    .execute(&mut *transaction)
    .await?;
    let blocking_detail = truncate_activity_text(
        &format!("\"{}\" is now blocked by this task", task.title),
        1_000,
    );
    sqlx::query(
        "INSERT INTO task_activity (task_id, workspace_id, actor_id, action, detail)
         VALUES ($1, $2, $3, 'updated', $4)",
    )
    .bind(input.blocker_task_id)
    .bind(workspace.id)
    .bind(user.id)
    .bind(blocking_detail)
    .execute(&mut *transaction)
    .await?;
    transaction.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(dependency_view(&state.pool, task_id).await?),
    ))
}

async fn delete_task_dependency(
    Path((task_id, dep_id)): Path<(i64, i64)>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<StatusCode, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    ensure_task_in_workspace(&state.pool, task_id, workspace.id).await?;
    // Any workspace member may remove a dependency touching a task they can
    // see; the row must connect the URL task to something in this workspace.
    let dep: Option<(i64, i64, String, String)> = sqlx::query_as(
        "SELECT d.blocker_task_id, d.blocked_task_id, b.title, t.title
         FROM task_dependencies d
         JOIN tasks b ON b.id = d.blocker_task_id
         JOIN tasks t ON t.id = d.blocked_task_id
         WHERE d.id = $1 AND (d.blocker_task_id = $2 OR d.blocked_task_id = $2)",
    )
    .bind(dep_id)
    .bind(task_id)
    .fetch_optional(&state.pool)
    .await?;
    let Some((blocker_id, blocked_id, blocker_title, blocked_title)) = dep else {
        return Err(ApiError::not_found("Dependency not found."));
    };
    let mut transaction = state.pool.begin().await?;
    sqlx::query("DELETE FROM task_dependencies WHERE id = $1")
        .bind(dep_id)
        .execute(&mut *transaction)
        .await?;
    // Log the removal on both sides of the link.
    let (this_id, this_detail) = if blocker_id == task_id {
        (
            blocked_id,
            format!("\"{}\" is no longer blocked by this task", blocked_title),
        )
    } else {
        (
            blocker_id,
            format!("is no longer blocked by \"{}\"", blocker_title),
        )
    };
    let other_detail = if blocker_id == task_id {
        format!("is no longer blocked by \"{}\"", blocker_title)
    } else {
        format!("\"{}\" is no longer blocked by this task", blocked_title)
    };
    for (logged_task_id, detail) in [(task_id, this_detail), (this_id, other_detail)] {
        sqlx::query(
            "INSERT INTO task_activity (task_id, workspace_id, actor_id, action, detail)
             VALUES ($1, $2, $3, 'updated', $4)",
        )
        .bind(logged_task_id)
        .bind(workspace.id)
        .bind(user.id)
        .bind(truncate_activity_text(&detail, 1_000))
        .execute(&mut *transaction)
        .await?;
    }
    transaction.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
struct TimeEntryView {
    id: i64,
    task_id: i64,
    user_id: i64,
    user_name: String,
    user_avatar_url: Option<String>,
    entry_date: String,
    minutes: i32,
    note: String,
    created_at: String,
}

const TIME_ENTRY_SELECT_SQL: &str = "SELECT e.id, e.task_id, e.user_id, u.display_name AS user_name,
         CASE WHEN u.avatar_stored_name IS NOT NULL THEN '/api/users/' || e.user_id || '/avatar' ELSE NULL END AS user_avatar_url,
         e.entry_date, e.minutes, e.note, e.created_at
         FROM task_time_entries e JOIN users u ON u.id = e.user_id";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TimeEntryCreate {
    entry_date: Option<String>,
    minutes: i32,
    note: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskTimeEntriesView {
    total_minutes: i64,
    entries: Vec<TimeEntryView>,
}

/// Validates a time-entry date: `YYYY-MM-DD` (via the shared `is_iso_date`)
/// and not after `today` (both are fixed-width UTC strings, so `>` compares
/// chronologically). v1 logs work that already happened, so future dates are
/// rejected. Pure so it can be unit-tested without a database.
fn validate_entry_date(raw: &str, today: &str) -> Result<(), &'static str> {
    if !is_iso_date(raw) {
        return Err("Entry date must be a real YYYY-MM-DD calendar date.");
    }
    if raw > today {
        return Err("Entry date cannot be in the future.");
    }
    Ok(())
}

/// Time entries can be removed by their author, or by a workspace
/// admin/owner on the author's behalf. Pure so it can be unit-tested
/// without a database.
fn can_delete_time_entry(entry_user_id: i64, caller_user_id: i64, caller_role: &str) -> bool {
    entry_user_id == caller_user_id || caller_role == "admin" || caller_role == "owner"
}

async fn list_task_time_entries(
    Path(task_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<TaskTimeEntriesView>, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    ensure_task_in_workspace(&state.pool, task_id, workspace.id).await?;
    let entries = sqlx::query_as::<_, TimeEntryView>(&format!(
        "{TIME_ENTRY_SELECT_SQL} WHERE e.task_id = $1 ORDER BY e.entry_date DESC, e.id DESC"
    ))
    .bind(task_id)
    .fetch_all(&state.pool)
    .await?;
    let total_minutes: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(minutes), 0) FROM task_time_entries WHERE task_id = $1",
    )
    .bind(task_id)
    .fetch_one(&state.pool)
    .await?;
    Ok(Json(TaskTimeEntriesView {
        total_minutes,
        entries,
    }))
}

async fn create_task_time_entry(
    Path(task_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<TimeEntryCreate>,
) -> Result<(StatusCode, Json<TimeEntryView>), ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    // Also validates that the task exists in the caller's workspace.
    get_task(&state.pool, task_id, workspace.id).await?;
    if !(1..=1440).contains(&input.minutes) {
        return Err(ApiError::bad_request(
            "Minutes must be between 1 and 1440 (one full day).",
        ));
    }
    let note = input.note.unwrap_or_default();
    if note.chars().count() > 500 {
        return Err(ApiError::bad_request(
            "Note must be at most 500 characters.",
        ));
    }
    // "Today" comes from the database so every date decision uses the same
    // UTC clock (the backend has no chrono dependency).
    let today: String =
        sqlx::query_scalar("SELECT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD')")
            .fetch_one(&state.pool)
            .await?;
    let entry_date = match input.entry_date {
        Some(raw) => {
            validate_entry_date(&raw, &today).map_err(ApiError::bad_request)?;
            raw
        }
        None => today,
    };
    let entry_id: i64 = sqlx::query_scalar(
        "INSERT INTO task_time_entries (task_id, user_id, entry_date, minutes, note)
         VALUES ($1, $2, $3, $4, $5) RETURNING id",
    )
    .bind(task_id)
    .bind(user.id)
    .bind(entry_date)
    .bind(input.minutes)
    .bind(note)
    .fetch_one(&state.pool)
    .await?;
    let entry =
        sqlx::query_as::<_, TimeEntryView>(&format!("{TIME_ENTRY_SELECT_SQL} WHERE e.id = $1"))
            .bind(entry_id)
            .fetch_one(&state.pool)
            .await?;
    Ok((StatusCode::CREATED, Json(entry)))
}

async fn delete_time_entry(
    Path(entry_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
) -> Result<StatusCode, ApiError> {
    // No X-Workspace-ID needed: the entry's task says which workspace to
    // check membership against.
    let entry: Option<(i64, Option<i64>)> = sqlx::query_as(
        "SELECT e.user_id, t.workspace_id FROM task_time_entries e
         JOIN tasks t ON t.id = e.task_id WHERE e.id = $1",
    )
    .bind(entry_id)
    .fetch_optional(&state.pool)
    .await?;
    let Some((entry_user_id, task_workspace_id)) = entry else {
        return Err(ApiError::not_found("Time entry not found."));
    };
    let workspace_id =
        task_workspace_id.ok_or_else(|| ApiError::not_found("Time entry not found."))?;
    let workspace = workspace_for_user(&state.pool, user.id, workspace_id).await?;
    if !can_delete_time_entry(entry_user_id, user.id, &workspace.role) {
        return Err(ApiError::forbidden(
            "Only the entry's author or a workspace admin can delete a time entry.",
        ));
    }
    sqlx::query("DELETE FROM task_time_entries WHERE id = $1")
        .bind(entry_id)
        .execute(&state.pool)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
struct MyTimeEntryView {
    id: i64,
    task_id: i64,
    task_title: String,
    task_status: String,
    entry_date: String,
    minutes: i32,
    note: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MyTimeQuery {
    since: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MyTimeEntriesView {
    total_minutes: i64,
    entries: Vec<MyTimeEntryView>,
}

const MY_TIME_ENTRY_SELECT_SQL: &str =
    "SELECT e.id, e.task_id, t.title AS task_title, t.status AS task_status,
         e.entry_date, e.minutes, e.note
         FROM task_time_entries e JOIN tasks t ON t.id = e.task_id";

/// The caller's own time entries in the selected workspace, newest first.
/// Optional `?since=YYYY-MM-DD` filters by entry date (used by the My Work
/// "logged this week" tile); without it, everything is returned.
async fn list_my_time_entries(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<MyTimeQuery>,
) -> Result<Json<MyTimeEntriesView>, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    let since = match &query.since {
        Some(raw) if !is_iso_date(raw) => {
            return Err(ApiError::bad_request(
                "The since parameter must be a YYYY-MM-DD date.",
            ));
        }
        // An effectively-zero lower bound keeps a single query path; ISO
        // dates compare chronologically as strings, so it matches everything.
        other => other.clone().unwrap_or_else(|| "0001-01-01".to_owned()),
    };
    let entries = sqlx::query_as::<_, MyTimeEntryView>(&format!(
        "{MY_TIME_ENTRY_SELECT_SQL}
         WHERE t.workspace_id = $1 AND e.user_id = $2 AND e.entry_date >= $3
         ORDER BY e.entry_date DESC, e.id DESC"
    ))
    .bind(workspace.id)
    .bind(user.id)
    .bind(&since)
    .fetch_all(&state.pool)
    .await?;
    let total_minutes: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(e.minutes), 0) FROM task_time_entries e
         JOIN tasks t ON t.id = e.task_id
         WHERE t.workspace_id = $1 AND e.user_id = $2 AND e.entry_date >= $3",
    )
    .bind(workspace.id)
    .bind(user.id)
    .bind(&since)
    .fetch_one(&state.pool)
    .await?;
    Ok(Json(MyTimeEntriesView {
        total_minutes,
        entries,
    }))
}

#[derive(Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
struct CommentView {
    id: i64,
    body: String,
    author_id: i64,
    author_name: String,
    author_avatar_url: Option<String>,
    created_at: String,
}

#[derive(Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
struct ActivityView {
    id: i64,
    actor_id: Option<i64>,
    actor_name: Option<String>,
    actor_avatar_url: Option<String>,
    action: String,
    detail: String,
    created_at: String,
}

#[derive(Deserialize)]
struct CommentCreate {
    body: String,
}

async fn ensure_task_in_workspace(
    pool: &PgPool,
    task_id: i64,
    workspace_id: i64,
) -> Result<(), ApiError> {
    let exists =
        sqlx::query_scalar::<_, i64>("SELECT id FROM tasks WHERE id = $1 AND workspace_id = $2")
            .bind(task_id)
            .bind(workspace_id)
            .fetch_optional(pool)
            .await?;
    if exists.is_none() {
        return Err(ApiError::not_found("Task not found."));
    }
    Ok(())
}

async fn list_task_comments(
    Path(task_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<CommentView>>, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    ensure_task_in_workspace(&state.pool, task_id, workspace.id).await?;
    let comments = sqlx::query_as::<_, CommentView>(
        "SELECT c.id, c.body, c.author_id, u.display_name AS author_name,
                CASE WHEN u.avatar_stored_name IS NOT NULL THEN '/api/users/' || u.id || '/avatar' ELSE NULL END AS author_avatar_url,
                c.created_at
         FROM task_comments c JOIN users u ON u.id = c.author_id
         WHERE c.task_id = $1 ORDER BY c.id",
    )
    .bind(task_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(comments))
}

async fn create_task_comment(
    Path(task_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<CommentCreate>,
) -> Result<(StatusCode, Json<CommentView>), ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    ensure_task_in_workspace(&state.pool, task_id, workspace.id).await?;
    let body = input.body.trim();
    if body.is_empty() || body.chars().count() > 5_000 {
        return Err(ApiError::bad_request("Comment must be 1–5,000 characters."));
    }
    let mut transaction = state.pool.begin().await?;
    let comment_id = sqlx::query_scalar::<_, i64>(
        "INSERT INTO task_comments (task_id, workspace_id, author_id, body)
         VALUES ($1, $2, $3, $4) RETURNING id",
    )
    .bind(task_id)
    .bind(workspace.id)
    .bind(user.id)
    .bind(body)
    .fetch_one(&mut *transaction)
    .await?;
    sqlx::query(
        "INSERT INTO task_activity (task_id, workspace_id, actor_id, action, detail)
         VALUES ($1, $2, $3, 'commented', 'Added a comment')",
    )
    .bind(task_id)
    .bind(workspace.id)
    .bind(user.id)
    .execute(&mut *transaction)
    .await?;
    transaction.commit().await?;
    // Notify the assignee and any @mentioned members; mentions take precedence
    // over the plain comment notification for the same person.
    let task_context = sqlx::query_as::<_, (Option<i64>, String)>(
        "SELECT assignee_id, title FROM tasks WHERE id = $1",
    )
    .bind(task_id)
    .fetch_optional(&state.pool)
    .await?;
    if let Some((task_assignee, task_title)) = task_context {
        let actor_name = activity_user_name(&state.pool, Some(user.id)).await;
        let title_excerpt = truncate_activity_text(&task_title, 80);
        let mentions = mention_tokens(body);
        let members = sqlx::query_as::<_, (i64, String, String)>(
            "SELECT m.user_id, u.display_name, u.email
             FROM workspace_memberships m JOIN users u ON u.id = m.user_id
             WHERE m.workspace_id = $1",
        )
        .bind(workspace.id)
        .fetch_all(&state.pool)
        .await?;
        for (member_id, display_name, email) in members {
            if member_id == user.id {
                continue;
            }
            let local_part = email.split('@').next().unwrap_or_default().to_lowercase();
            let name_words: Vec<String> = display_name
                .to_lowercase()
                .split(|character: char| !character.is_alphanumeric())
                .filter(|word| !word.is_empty())
                .map(str::to_owned)
                .collect();
            let mentioned = mentions
                .iter()
                .any(|token| name_words.iter().any(|word| word == token) || local_part == *token);
            if mentioned {
                push_notification(
                    &state,
                    member_id,
                    user.id,
                    workspace.id,
                    task_id,
                    "mention",
                    &format!(
                        "{} mentioned you in a comment on \"{}\"",
                        actor_name, title_excerpt
                    ),
                )
                .await;
            } else if Some(member_id) == task_assignee {
                push_notification(
                    &state,
                    member_id,
                    user.id,
                    workspace.id,
                    task_id,
                    "comment",
                    &format!("{} commented on \"{}\"", actor_name, title_excerpt),
                )
                .await;
            }
        }
    }
    let comment = sqlx::query_as::<_, CommentView>(
        "SELECT c.id, c.body, c.author_id, u.display_name AS author_name,
                CASE WHEN u.avatar_stored_name IS NOT NULL THEN '/api/users/' || u.id || '/avatar' ELSE NULL END AS author_avatar_url,
                c.created_at
         FROM task_comments c JOIN users u ON u.id = c.author_id
         WHERE c.id = $1",
    )
    .bind(comment_id)
    .fetch_one(&state.pool)
    .await?;
    Ok((StatusCode::CREATED, Json(comment)))
}

async fn list_task_subtasks(
    Path(task_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<TaskView>>, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    ensure_task_in_workspace(&state.pool, task_id, workspace.id).await?;
    let subtasks = sqlx::query_as::<_, TaskView>(&format!(
        "{TASK_SELECT_SQL} WHERE t.parent_task_id = $1 ORDER BY t.id"
    ))
    .bind(task_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(subtasks))
}

async fn list_task_activity(
    Path(task_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<ActivityView>>, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    ensure_task_in_workspace(&state.pool, task_id, workspace.id).await?;
    let activity = sqlx::query_as::<_, ActivityView>(
        "SELECT a.id, a.actor_id, u.display_name AS actor_name,
                CASE WHEN u.avatar_stored_name IS NOT NULL THEN '/api/users/' || a.actor_id || '/avatar' ELSE NULL END AS actor_avatar_url,
                a.action, a.detail, a.created_at
         FROM task_activity a LEFT JOIN users u ON u.id = a.actor_id
         WHERE a.task_id = $1 ORDER BY a.id DESC LIMIT 100",
    )
    .bind(task_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(activity))
}

#[derive(FromRow)]
struct ExportTaskRow {
    id: i64,
    title: String,
    description: String,
    status: String,
    priority: String,
    issue_type: String,
    due_date: Option<String>,
    created_at: String,
    updated_at: String,
    project_name: Option<String>,
    assignee_name: Option<String>,
    labels: String,
    sprint_name: Option<String>,
    comment_count: i64,
    subtask_count: i64,
    parent_task_id: Option<i64>,
}

const EXPORT_TASK_SELECT_SQL: &str = "SELECT t.id, t.title, COALESCE(t.description, '') AS description, t.status, t.priority, t.issue_type,
         t.due_date, t.created_at, t.updated_at,
         p.name AS project_name, u.display_name AS assignee_name,
         COALESCE((SELECT string_agg(tl.label, ',' ORDER BY tl.label) FROM task_labels tl WHERE tl.task_id = t.id), '') AS labels,
         s.name AS sprint_name,
         (SELECT COUNT(*) FROM task_comments tc WHERE tc.task_id = t.id) AS comment_count,
         (SELECT COUNT(*) FROM tasks c WHERE c.parent_task_id = t.id) AS subtask_count,
         t.parent_task_id
         FROM tasks t
         LEFT JOIN projects p ON p.id = t.project_id
         LEFT JOIN users u ON u.id = t.assignee_id
         LEFT JOIN sprints s ON s.id = t.sprint_id";

/// Quotes a CSV field only when required, doubling embedded quotes.
fn csv_field(value: &str) -> String {
    if value.contains(['"', ',', '\n', '\r']) {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_owned()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportQuery {
    format: Option<String>,
}

async fn export_tasks(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<ExportQuery>,
) -> Result<Response, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    let format = query
        .format
        .as_deref()
        .unwrap_or("csv")
        .to_ascii_lowercase();
    if !["csv", "json"].contains(&format.as_str()) {
        return Err(ApiError::bad_request(
            "Choose the csv or json export format.",
        ));
    }
    let rows = sqlx::query_as::<_, ExportTaskRow>(&format!(
        "{EXPORT_TASK_SELECT_SQL} WHERE t.workspace_id = $1 ORDER BY t.id LIMIT 5000"
    ))
    .bind(workspace.id)
    .fetch_all(&state.pool)
    .await?;

    if format == "json" {
        let exported_at = sqlx::query_scalar::<_, String>(
            "SELECT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')",
        )
        .fetch_one(&state.pool)
        .await?;
        let tasks = rows
            .iter()
            .map(|row| {
                json!({
                    "id": row.id,
                    "title": row.title,
                    "description": row.description,
                    "status": row.status,
                    "priority": row.priority,
                    "issueType": row.issue_type,
                    "dueDate": row.due_date,
                    "createdAt": row.created_at,
                    "updatedAt": row.updated_at,
                    "project": row.project_name,
                    "assignee": row.assignee_name,
                    "labels": row.labels,
                    "sprint": row.sprint_name,
                    "commentCount": row.comment_count,
                    "subtaskCount": row.subtask_count,
                    "parentTaskId": row.parent_task_id,
                })
            })
            .collect::<Vec<_>>();
        return Ok((
            StatusCode::OK,
            Json(json!({ "exportedAt": exported_at, "count": tasks.len(), "tasks": tasks })),
        )
            .into_response());
    }

    // A UTF-8 BOM keeps Excel from mangling non-ASCII titles and labels.
    let mut csv = "\u{feff}".to_owned();
    csv.push_str("id,title,description,status,priority,issueType,dueDate,createdAt,updatedAt,project,assignee,labels,sprint,commentCount,subtaskCount,parentTaskId\n");
    for row in &rows {
        csv.push_str(
            &[
                row.id.to_string(),
                csv_field(&row.title),
                csv_field(&row.description),
                csv_field(&row.status),
                csv_field(&row.priority),
                csv_field(&row.issue_type),
                csv_field(row.due_date.as_deref().unwrap_or("")),
                csv_field(&row.created_at),
                csv_field(&row.updated_at),
                csv_field(row.project_name.as_deref().unwrap_or("")),
                csv_field(row.assignee_name.as_deref().unwrap_or("")),
                csv_field(&row.labels),
                csv_field(row.sprint_name.as_deref().unwrap_or("")),
                row.comment_count.to_string(),
                row.subtask_count.to_string(),
                row.parent_task_id
                    .map_or(String::new(), |id| id.to_string()),
            ]
            .join(","),
        );
        csv.push('\n');
    }
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "text/csv; charset=utf-8"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"cftasktracker-tasks.csv\"",
            ),
        ],
        csv,
    )
        .into_response())
}

#[derive(Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
struct AttachmentView {
    id: i64,
    task_id: i64,
    original_filename: String,
    content_type: String,
    size_bytes: i64,
    uploader_id: i64,
    uploader_name: String,
    created_at: String,
}

#[derive(FromRow)]
struct AttachmentRecord {
    uploader_id: i64,
    stored_name: String,
    original_filename: String,
    content_type: String,
}

const ATTACHMENT_SELECT_SQL: &str = "SELECT a.id, a.task_id, a.original_filename, a.content_type, a.size_bytes, a.uploader_id, u.display_name AS uploader_name, a.created_at
         FROM task_attachments a JOIN users u ON u.id = a.uploader_id";

/// Keeps only the file name (no directory parts), strips control characters,
/// and caps the length; falls back to a generic name when nothing survives.
fn sanitize_attachment_filename(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("attachment");
    let cleaned: String = base
        .chars()
        .filter(|character| !character.is_control())
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return "attachment".to_owned();
    }
    truncate_activity_text(trimmed, 200)
}

/// Extracts a safe file extension (alphanumeric, lowercased, max 10 chars).
fn attachment_extension(filename: &str) -> String {
    let extension = filename
        .rsplit_once('.')
        .map(|(_, extension)| extension)
        .unwrap_or_default();
    let cleaned: String = extension
        .chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .take(10)
        .collect();
    if cleaned.is_empty() {
        "bin".to_owned()
    } else {
        cleaned.to_lowercase()
    }
}

/// RFC 5987 percent-encoding for the `filename*` parameter of Content-Disposition.
fn percent_encode(input: &str) -> String {
    let mut encoded = String::new();
    for byte in input.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                encoded.push(byte as char)
            }
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}

async fn list_task_attachments(
    Path(task_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<AttachmentView>>, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    ensure_task_in_workspace(&state.pool, task_id, workspace.id).await?;
    let attachments = sqlx::query_as::<_, AttachmentView>(&format!(
        "{ATTACHMENT_SELECT_SQL} WHERE a.task_id = $1 ORDER BY a.id"
    ))
    .bind(task_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(attachments))
}

async fn upload_task_attachment(
    Path(task_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> Result<(StatusCode, Json<AttachmentView>), ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    ensure_task_in_workspace(&state.pool, task_id, workspace.id).await?;
    let max_bytes = state.settings.attachment_max_bytes;

    // One file per request: the first field named "file" wins.
    let mut upload: Option<(String, Vec<u8>, String)> = None;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|_| ApiError::bad_request("Invalid multipart upload."))?
    {
        if field.name() != Some("file") {
            continue;
        }
        let original_filename =
            sanitize_attachment_filename(field.file_name().unwrap_or("attachment"));
        let content_type = field
            .content_type()
            .unwrap_or("application/octet-stream")
            .to_owned();
        let mut bytes: Vec<u8> = Vec::new();
        let mut field = field;
        loop {
            match field.chunk().await {
                Ok(Some(chunk)) => {
                    bytes.extend_from_slice(&chunk);
                    if bytes.len() > max_bytes {
                        return Err(ApiError::new(
                            StatusCode::PAYLOAD_TOO_LARGE,
                            "This attachment exceeds the configured size limit.",
                        ));
                    }
                }
                Ok(None) => break,
                Err(_) => {
                    return Err(ApiError::bad_request("Could not read the uploaded file."));
                }
            }
        }
        upload = Some((original_filename, bytes, content_type));
        break;
    }
    let Some((original_filename, bytes, content_type)) = upload else {
        return Err(ApiError::bad_request("Choose a file to upload."));
    };

    let mut random_bytes = [0_u8; 8];
    rand::rngs::OsRng.fill_bytes(&mut random_bytes);
    let stored_name = format!(
        "{}-{}.{}",
        auth::now_ms(),
        hex::encode(random_bytes),
        attachment_extension(&original_filename)
    );
    let directory = std::path::Path::new(&state.settings.attachments_dir);
    tokio::fs::create_dir_all(directory)
        .await
        .map_err(|error| {
            tracing::error!(error = %error, "attachment directory could not be created");
            ApiError::internal()
        })?;
    let path = directory.join(&stored_name);
    tokio::fs::write(&path, &bytes).await.map_err(|error| {
        tracing::error!(error = %error, "attachment file could not be written");
        ApiError::internal()
    })?;

    let inserted = sqlx::query_scalar::<_, i64>(
        "INSERT INTO task_attachments (task_id, workspace_id, uploader_id, original_filename, stored_name, content_type, size_bytes)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
    )
    .bind(task_id)
    .bind(workspace.id)
    .bind(user.id)
    .bind(&original_filename)
    .bind(&stored_name)
    .bind(&content_type)
    .bind(bytes.len() as i64)
    .fetch_one(&state.pool)
    .await;
    let attachment_id = match inserted {
        Ok(id) => id,
        Err(error) => {
            // Do not leave an orphaned file behind when the row cannot be stored.
            let _ = tokio::fs::remove_file(&path).await;
            return Err(ApiError::from(error));
        }
    };
    sqlx::query(
        "INSERT INTO task_activity (task_id, workspace_id, actor_id, action, detail)
         VALUES ($1, $2, $3, 'updated', $4)",
    )
    .bind(task_id)
    .bind(workspace.id)
    .bind(user.id)
    .bind(format!("Attached \"{original_filename}\""))
    .execute(&state.pool)
    .await?;

    let attachment =
        sqlx::query_as::<_, AttachmentView>(&format!("{ATTACHMENT_SELECT_SQL} WHERE a.id = $1"))
            .bind(attachment_id)
            .fetch_one(&state.pool)
            .await?;
    Ok((StatusCode::CREATED, Json(attachment)))
}

async fn delete_task_attachment(
    Path((task_id, attachment_id)): Path<(i64, i64)>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<StatusCode, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    ensure_task_in_workspace(&state.pool, task_id, workspace.id).await?;
    let attachment = sqlx::query_as::<_, AttachmentRecord>(
        "SELECT uploader_id, stored_name, original_filename, content_type
         FROM task_attachments WHERE id = $1 AND task_id = $2 AND workspace_id = $3",
    )
    .bind(attachment_id)
    .bind(task_id)
    .bind(workspace.id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::not_found("Attachment not found."))?;
    // Uploaders may remove their own files; anyone else needs workspace admin.
    if attachment.uploader_id != user.id {
        require_admin(&workspace)?;
    }
    sqlx::query("DELETE FROM task_attachments WHERE id = $1")
        .bind(attachment_id)
        .execute(&state.pool)
        .await?;
    let path = std::path::Path::new(&state.settings.attachments_dir).join(&attachment.stored_name);
    if let Err(error) = tokio::fs::remove_file(&path).await {
        tracing::warn!(error = %error, "attachment file could not be removed from disk");
    }
    sqlx::query(
        "INSERT INTO task_activity (task_id, workspace_id, actor_id, action, detail)
         VALUES ($1, $2, $3, 'updated', $4)",
    )
    .bind(task_id)
    .bind(workspace.id)
    .bind(user.id)
    .bind(format!(
        "Removed attachment \"{}\"",
        truncate_activity_text(&attachment.original_filename, 180)
    ))
    .execute(&state.pool)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn download_task_attachment(
    Path((task_id, attachment_id)): Path<(i64, i64)>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    ensure_task_in_workspace(&state.pool, task_id, workspace.id).await?;
    let attachment = sqlx::query_as::<_, AttachmentRecord>(
        "SELECT uploader_id, stored_name, original_filename, content_type
         FROM task_attachments WHERE id = $1 AND task_id = $2 AND workspace_id = $3",
    )
    .bind(attachment_id)
    .bind(task_id)
    .bind(workspace.id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::not_found("Attachment not found."))?;
    let path = std::path::Path::new(&state.settings.attachments_dir).join(&attachment.stored_name);
    let bytes = tokio::fs::read(&path)
        .await
        .map_err(|error| {
            tracing::error!(error = %error, path = %path.display(), "attachment file could not be read");
            ApiError::not_found("This attachment file is missing from storage.")
        })?;
    // An ASCII fallback keeps old clients happy; filename* carries the real name.
    let ascii_fallback: String = attachment
        .original_filename
        .chars()
        .map(|character| {
            if character.is_ascii_graphic() || character == ' ' {
                character
            } else {
                '_'
            }
        })
        .collect();
    let disposition = format!(
        "attachment; filename=\"{}\"; filename*=UTF-8''{}",
        ascii_fallback,
        percent_encode(&attachment.original_filename)
    );
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, attachment.content_type.as_str()),
            (header::CONTENT_DISPOSITION, disposition.as_str()),
        ],
        bytes,
    )
        .into_response())
}

#[derive(Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
struct NotificationView {
    id: i64,
    kind: String,
    summary: String,
    task_id: i64,
    read_at: Option<i64>,
    created_at: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NotificationList {
    items: Vec<NotificationView>,
    unread_count: i64,
}

/// Stores one notification and pushes it to the recipient's live SSE streams.
/// Delivery is best-effort and never fails the originating request (a lost
/// notification must not block a comment). Kinds the recipient disabled in
/// their notification settings are skipped before the INSERT.
async fn push_notification(
    state: &AppState,
    user_id: i64,
    actor_id: i64,
    workspace_id: i64,
    task_id: i64,
    kind: &str,
    summary: &str,
) {
    if !notification_kind_enabled(state, user_id, kind).await {
        return;
    }
    match sqlx::query_as::<_, NotificationView>(
        "INSERT INTO notifications (user_id, actor_id, workspace_id, task_id, kind, summary)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, kind, summary, task_id, read_at, created_at",
    )
    .bind(user_id)
    .bind(actor_id)
    .bind(workspace_id)
    .bind(task_id)
    .bind(kind)
    .bind(summary)
    .fetch_one(&state.pool)
    .await
    {
        Ok(notification) => {
            // No subscribers (or a full queue) just means nobody is listening
            // live — the stored row is still picked up by the next fetch.
            let _ = state.notifications.send(NotificationEvent {
                user_id,
                id: notification.id,
                kind: notification.kind,
                summary: notification.summary,
                task_id: notification.task_id,
                created_at: notification.created_at,
            });
        }
        Err(error) => {
            tracing::warn!(error = %error, kind, "notification could not be stored");
        }
    }
}

/// False only when the recipient explicitly disabled this kind; a missing
/// key, null, or an unreadable settings row all read as enabled.
async fn notification_kind_enabled(state: &AppState, user_id: i64, kind: &str) -> bool {
    match sqlx::query_scalar::<_, String>(
        "SELECT notification_settings::text FROM users WHERE id = $1",
    )
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await
    {
        Ok(Some(raw)) => serde_json::from_str::<Value>(&raw)
            .ok()
            .and_then(|settings| settings.get(kind).and_then(Value::as_bool))
            .unwrap_or(true),
        Ok(None) | Err(_) => true,
    }
}

/// Extracts deduplicated lowercase @mention tokens from a comment body.
/// Tokens keep letters, digits, and `. _ - +`; single-character tokens are
/// ignored (too ambiguous to match a person).
fn mention_tokens(body: &str) -> Vec<String> {
    let mut tokens: Vec<String> = Vec::new();
    for raw in body.split_whitespace() {
        let Some(after_at) = raw.strip_prefix('@') else {
            continue;
        };
        let captured: String = after_at
            .chars()
            .take_while(|character| {
                character.is_alphanumeric() || matches!(character, '.' | '_' | '-' | '+')
            })
            .collect();
        let token = captured
            .trim_end_matches(|character: char| !character.is_alphanumeric())
            .to_lowercase();
        if token.chars().count() >= 2 && !tokens.contains(&token) {
            tokens.push(token);
        }
    }
    tokens
}

async fn list_notifications(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
) -> Result<Json<NotificationList>, ApiError> {
    let items = sqlx::query_as::<_, NotificationView>(
        "SELECT id, kind, summary, task_id, read_at, created_at
         FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 50",
    )
    .bind(user.id)
    .fetch_all(&state.pool)
    .await?;
    let unread_count = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND read_at IS NULL",
    )
    .bind(user.id)
    .fetch_one(&state.pool)
    .await?;
    Ok(Json(NotificationList {
        items,
        unread_count,
    }))
}

async fn mark_all_notifications_read(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
) -> Result<StatusCode, ApiError> {
    sqlx::query("UPDATE notifications SET read_at = $1 WHERE user_id = $2 AND read_at IS NULL")
        .bind(auth::now_ms())
        .bind(user.id)
        .execute(&state.pool)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn mark_notification_read(
    Path(notification_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
) -> Result<StatusCode, ApiError> {
    let updated = sqlx::query(
        "UPDATE notifications SET read_at = $1 WHERE id = $2 AND user_id = $3 AND read_at IS NULL",
    )
    .bind(auth::now_ms())
    .bind(notification_id)
    .bind(user.id)
    .execute(&state.pool)
    .await?;
    if updated.rows_affected() == 0 {
        // Either it is already read or it belongs to someone else.
        return Err(ApiError::not_found("Notification not found."));
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Live notification stream (SSE), replacing the frontend's 60s poll. Every
/// event is a wake-up signal — the client refetches the list on any
/// `notification` event — so a lagged receiver still resyncs via a bare
/// refresh ping, and the keep-alive keeps proxies from closing the stream.
async fn stream_notifications(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let user_id = user.id;
    let receiver = state.subscribe_notifications();
    let stream = BroadcastStream::new(receiver).filter_map(move |received| {
        match received {
            Ok(event) if event.user_id == user_id => Some(Ok(Event::default()
                .event("notification")
                .json_data(&event)
                .unwrap_or_default())),
            Ok(_) => None,
            // A lagged receiver missed events but still resyncs via the
            // refresh ping; a closed channel simply ends the stream.
            Err(BroadcastStreamRecvError::Lagged(_)) => Some(Ok(Event::default()
                .event("notification")
                .data(r#"{"refresh":true}"#))),
        }
    });
    Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("ping"),
    )
}

const NOTIFICATION_KINDS: [&str; 3] = ["assignment", "comment", "mention"];

/// Current per-kind settings for a user: every kind starts enabled and
/// stored boolean values overlay them (missing keys stay enabled).
async fn load_notification_settings(pool: &PgPool, user_id: i64) -> Result<Value, ApiError> {
    let mut settings = json!({
        "assignment": true,
        "comment": true,
        "mention": true,
    });
    let raw = sqlx::query_scalar::<_, String>(
        "SELECT notification_settings::text FROM users WHERE id = $1",
    )
    .bind(user_id)
    .fetch_optional(pool)
    .await?;
    if let Some(raw) = raw {
        if let Some(stored) = serde_json::from_str::<Value>(&raw)
            .ok()
            .and_then(|value| value.as_object().cloned())
        {
            if let Some(target) = settings.as_object_mut() {
                for (kind, value) in stored {
                    if NOTIFICATION_KINDS.contains(&kind.as_str()) {
                        target.insert(kind, value);
                    }
                }
            }
        }
    }
    Ok(settings)
}

async fn get_notification_settings(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(json!({
        "settings": load_notification_settings(&state.pool, user.id).await?,
    })))
}

#[derive(Deserialize)]
struct UpdateNotificationSettings {
    settings: HashMap<String, bool>,
}

async fn update_notification_settings(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    Json(body): Json<UpdateNotificationSettings>,
) -> Result<Json<Value>, ApiError> {
    if body
        .settings
        .keys()
        .any(|kind| !NOTIFICATION_KINDS.contains(&kind.as_str()))
    {
        return Err(ApiError::bad_request("Unknown notification kind."));
    }
    let mut merged = load_notification_settings(&state.pool, user.id).await?;
    if let (Some(target), Some(incoming)) = (
        merged.as_object_mut(),
        serde_json::to_value(&body.settings)
            .ok()
            .and_then(|value| value.as_object().cloned()),
    ) {
        for (kind, value) in incoming {
            target.insert(kind, value);
        }
    }
    sqlx::query("UPDATE users SET notification_settings = $1::jsonb WHERE id = $2")
        .bind(merged.to_string())
        .bind(user.id)
        .execute(&state.pool)
        .await?;
    Ok(Json(json!({ "settings": merged })))
}

#[derive(Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
struct SprintView {
    id: i64,
    name: String,
    goal: String,
    starts_on: Option<String>,
    ends_on: Option<String>,
    status: String,
    created_at: String,
    task_count: i64,
    done_count: i64,
}

const SPRINT_SELECT_SQL: &str = "SELECT s.id, s.name, s.goal, s.starts_on, s.ends_on, s.status, s.created_at,
         (SELECT COUNT(*) FROM tasks t WHERE t.sprint_id = s.id) AS task_count,
         (SELECT COUNT(*) FROM tasks t WHERE t.sprint_id = s.id AND t.status = 'Done Complete') AS done_count
         FROM sprints s";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SprintInput {
    name: Option<String>,
    goal: Option<String>,
    #[serde(default, deserialize_with = "deserialize_nullable_string")]
    starts_on: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_nullable_string")]
    ends_on: Option<Option<String>>,
    status: Option<String>,
}

const SPRINT_STATUSES: [&str; 3] = ["planning", "active", "completed"];

fn is_iso_date(value: &str) -> bool {
    let mut parts = value.split('-');
    let (Some(year), Some(month), Some(day)) = (parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    parts.next().is_none()
        && year.len() == 4
        && month.len() == 2
        && day.len() == 2
        && [year, month, day]
            .iter()
            .all(|part| part.bytes().all(|byte| byte.is_ascii_digit()))
        && month
            .parse::<u32>()
            .is_ok_and(|value| (1..=12).contains(&value))
        && day
            .parse::<u32>()
            .is_ok_and(|value| (1..=31).contains(&value))
}

fn validate_sprint_window(starts_on: Option<&str>, ends_on: Option<&str>) -> Result<(), ApiError> {
    if let Some(starts_on) = starts_on {
        if !is_iso_date(starts_on) {
            return Err(ApiError::bad_request(
                "Sprint start date must use the YYYY-MM-DD format.",
            ));
        }
    }
    if let Some(ends_on) = ends_on {
        if !is_iso_date(ends_on) {
            return Err(ApiError::bad_request(
                "Sprint end date must use the YYYY-MM-DD format.",
            ));
        }
    }
    if let (Some(starts_on), Some(ends_on)) = (starts_on, ends_on) {
        if starts_on > ends_on {
            return Err(ApiError::bad_request(
                "Sprint end date must not be before the start date.",
            ));
        }
    }
    Ok(())
}

async fn validate_sprint_membership(
    pool: &PgPool,
    workspace_id: i64,
    sprint_id: i64,
) -> Result<(), ApiError> {
    let exists =
        sqlx::query_scalar::<_, i64>("SELECT id FROM sprints WHERE id = $1 AND workspace_id = $2")
            .bind(sprint_id)
            .bind(workspace_id)
            .fetch_optional(pool)
            .await?;
    if exists.is_none() {
        return Err(ApiError::bad_request(
            "The selected sprint is not in this workspace.",
        ));
    }
    Ok(())
}

async fn get_sprint(
    pool: &PgPool,
    sprint_id: i64,
    workspace_id: i64,
) -> Result<SprintView, ApiError> {
    sqlx::query_as::<_, SprintView>(&format!(
        "{SPRINT_SELECT_SQL} WHERE s.id = $1 AND s.workspace_id = $2"
    ))
    .bind(sprint_id)
    .bind(workspace_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| ApiError::not_found("Sprint not found."))
}

async fn list_sprints(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<SprintView>>, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    let sprints = sqlx::query_as::<_, SprintView>(&format!(
        "{SPRINT_SELECT_SQL} WHERE s.workspace_id = $1 ORDER BY s.id"
    ))
    .bind(workspace.id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(sprints))
}

async fn create_sprint(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<SprintInput>,
) -> Result<(StatusCode, Json<SprintView>), ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    let name = input.name.unwrap_or_default().trim().to_owned();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(ApiError::bad_request(
            "Sprint name must be 1–80 characters.",
        ));
    }
    let goal = input.goal.unwrap_or_default();
    if goal.chars().count() > 2_000 {
        return Err(ApiError::bad_request(
            "Sprint goal must be 2,000 characters or fewer.",
        ));
    }
    let starts_on = input.starts_on.flatten();
    let ends_on = input.ends_on.flatten();
    validate_sprint_window(starts_on.as_deref(), ends_on.as_deref())?;
    let sprint_id = sqlx::query_scalar::<_, i64>(
        "INSERT INTO sprints (workspace_id, name, goal, starts_on, ends_on)
         VALUES ($1, $2, $3, $4, $5) RETURNING id",
    )
    .bind(workspace.id)
    .bind(name)
    .bind(goal)
    .bind(starts_on)
    .bind(ends_on)
    .fetch_one(&state.pool)
    .await?;
    let sprint = get_sprint(&state.pool, sprint_id, workspace.id).await?;
    Ok((StatusCode::CREATED, Json(sprint)))
}

async fn delete_sprint(
    Path(sprint_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<StatusCode, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    let result = sqlx::query("DELETE FROM sprints WHERE id = $1 AND workspace_id = $2")
        .bind(sprint_id)
        .bind(workspace.id)
        .execute(&state.pool)
        .await?;
    if result.rows_affected() == 0 {
        return Err(ApiError::not_found("Sprint not found."));
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn update_sprint(
    Path(sprint_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<SprintInput>,
) -> Result<Json<SprintView>, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    let existing = get_sprint(&state.pool, sprint_id, workspace.id).await?;
    let name = input
        .name
        .unwrap_or_else(|| existing.name.clone())
        .trim()
        .to_owned();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(ApiError::bad_request(
            "Sprint name must be 1–80 characters.",
        ));
    }
    let goal = match input.goal {
        Some(goal) => goal,
        None => existing.goal.clone(),
    };
    if goal.chars().count() > 2_000 {
        return Err(ApiError::bad_request(
            "Sprint goal must be 2,000 characters or fewer.",
        ));
    }
    let starts_on = match input.starts_on {
        Some(starts) => starts,
        None => existing.starts_on,
    };
    let ends_on = match input.ends_on {
        Some(ends) => ends,
        None => existing.ends_on,
    };
    validate_sprint_window(starts_on.as_deref(), ends_on.as_deref())?;
    let status = input.status.unwrap_or(existing.status);
    if !SPRINT_STATUSES.contains(&status.as_str()) {
        return Err(ApiError::bad_request("Invalid sprint status."));
    }
    sqlx::query(
        "UPDATE sprints SET name = $1, goal = $2, starts_on = $3, ends_on = $4, status = $5
         WHERE id = $6 AND workspace_id = $7",
    )
    .bind(name)
    .bind(goal)
    .bind(starts_on)
    .bind(ends_on)
    .bind(status)
    .bind(sprint_id)
    .bind(workspace.id)
    .execute(&state.pool)
    .await?;
    let sprint = get_sprint(&state.pool, sprint_id, workspace.id).await?;
    Ok(Json(sprint))
}

async fn sprint_burndown(
    Path(sprint_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    let sprint = get_sprint(&state.pool, sprint_id, workspace.id).await?;
    let Some(starts_on) = sprint.starts_on.clone() else {
        return Ok(Json(
            json!({ "scope": sprint.task_count, "startsOn": null, "endsOn": null, "days": [] }),
        ));
    };
    let Some(ends_on) = sprint.ends_on.clone() else {
        return Ok(Json(
            json!({ "scope": sprint.task_count, "startsOn": starts_on, "endsOn": null, "days": [] }),
        ));
    };
    let day_rows = sqlx::query_scalar::<_, String>(
        "SELECT to_char(day, 'YYYY-MM-DD')
         FROM generate_series($1::date, LEAST($2::date, $1::date + 180), '1 day') AS day",
    )
    .bind(&starts_on)
    .bind(&ends_on)
    .fetch_all(&state.pool)
    .await?;
    // Completion day per sprint task: the first "Done Complete" transition
    // logged in the activity history, falling back to updated_at when no
    // transition was recorded (e.g. completed before Phase 3 shipped).
    let mut completed_days: Vec<String> = sqlx::query_scalar::<_, String>(
        "SELECT DISTINCT ON (a.task_id) substr(a.created_at, 1, 10)
         FROM task_activity a JOIN tasks t ON t.id = a.task_id
         WHERE t.sprint_id = $1 AND a.action = 'updated' AND a.detail LIKE '%→ Done Complete%'
         ORDER BY a.task_id, a.id",
    )
    .bind(sprint_id)
    .fetch_all(&state.pool)
    .await?;
    let fallback_days = sqlx::query_scalar::<_, String>(
        "SELECT substr(t.updated_at, 1, 10)
         FROM tasks t
         WHERE t.sprint_id = $1 AND t.status = 'Done Complete'
           AND NOT EXISTS (
               SELECT 1 FROM task_activity a
               WHERE a.task_id = t.id AND a.action = 'updated' AND a.detail LIKE '%→ Done Complete%'
           )",
    )
    .bind(sprint_id)
    .fetch_all(&state.pool)
    .await?;
    completed_days.extend(fallback_days);
    completed_days.sort();
    let scope = sprint.task_count;
    let total_days = day_rows.len();
    let mut days = Vec::new();
    for (index, day) in day_rows.iter().enumerate() {
        let completed = completed_days
            .iter()
            .filter(|done| done.as_str() <= day.as_str())
            .count() as i64;
        let remaining = (scope - completed).max(0);
        let ideal = if total_days > 1 {
            let span = (total_days - 1) as f64;
            (((scope as f64) * (span - index as f64) / span) * 10.0).round() / 10.0
        } else {
            0.0
        };
        days.push(json!({ "date": day, "ideal": ideal, "remaining": remaining }));
    }
    Ok(Json(
        json!({ "scope": scope, "startsOn": starts_on, "endsOn": ends_on, "days": days }),
    ))
}

// Phase 15: read-only workspace insights. Shared completion-day CTE — the
// first "Done Complete" transition in the activity history, falling back to
// updated_at (same convention as sprint_burndown) — so throughput and cycle
// time agree on when a task was finished. $1 is always workspace_id.
// Each UNION branch is parenthesized: a SELECT carrying its own ORDER BY
// cannot sit directly before UNION ALL in PostgreSQL.
const INSIGHTS_DONE_CTE: &str = "WITH done AS (
    (SELECT DISTINCT ON (a.task_id) a.task_id, substr(a.created_at, 1, 10) AS done_day
     FROM task_activity a JOIN tasks t ON t.id = a.task_id
     WHERE t.workspace_id = $1 AND a.action = 'updated' AND a.detail LIKE '%→ Done Complete%'
     ORDER BY a.task_id, a.id)
    UNION ALL
    (SELECT t.id, substr(t.updated_at, 1, 10)
     FROM tasks t
     WHERE t.workspace_id = $1 AND t.status = 'Done Complete'
       AND NOT EXISTS (
           SELECT 1 FROM task_activity a
           WHERE a.task_id = t.id AND a.action = 'updated' AND a.detail LIKE '%→ Done Complete%'
       ))
)";

async fn insights_summary(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let workspace = workspace_from_header(&state.pool, user.id, &headers).await?;
    let (total, open, in_progress, overdue) = sqlx::query_as::<_, (i64, i64, i64, i64)>(
        "SELECT count(*),
                count(*) FILTER (WHERE status NOT IN ('Done Complete', 'Done Cancelled')),
                count(*) FILTER (WHERE status = 'In Progress'),
                count(*) FILTER (WHERE status NOT IN ('Done Complete', 'Done Cancelled')
                                    AND due_date IS NOT NULL
                                    AND due_date < to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD'))
         FROM tasks WHERE workspace_id = $1",
    )
    .bind(workspace.id)
    .fetch_optional(&state.pool)
    .await?
    .unwrap_or((0, 0, 0, 0));
    let status_rows = sqlx::query_as::<_, (String, i64)>(
        "SELECT status, count(*) FROM tasks WHERE workspace_id = $1 GROUP BY status",
    )
    .bind(workspace.id)
    .fetch_all(&state.pool)
    .await?;
    let mut status_counts: HashMap<String, i64> = HashMap::new();
    for (status, count) in status_rows {
        status_counts.insert(status, count);
    }
    // Known statuses first in column order (zeros included), any unexpected
    // status appended alphabetically so nothing vanishes from the chart.
    let mut status_distribution: Vec<serde_json::Value> = TASK_STATUSES
        .iter()
        .map(|status| {
            json!({ "status": status, "count": status_counts.get(*status).copied().unwrap_or(0) })
        })
        .collect();
    let mut extra_statuses: Vec<(String, i64)> = status_counts
        .into_iter()
        .filter(|(status, _)| !TASK_STATUSES.contains(&status.as_str()))
        .collect();
    extra_statuses.sort();
    status_distribution.extend(
        extra_statuses
            .into_iter()
            .map(|(status, count)| json!({ "status": status, "count": count })),
    );
    // The 12 Monday-start weeks ending with the current one (UTC), matching
    // the weekStartUtc() boundary the frontend uses for time tracking.
    let week_rows = sqlx::query_scalar::<_, String>(
        "SELECT to_char(ws, 'YYYY-MM-DD')
         FROM generate_series(
             date_trunc('week', CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 77,
             date_trunc('week', CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date,
             '1 week') AS ws",
    )
    .fetch_all(&state.pool)
    .await?;
    let completed_rows = sqlx::query_as::<_, (String, i64)>(&format!(
        "{INSIGHTS_DONE_CTE}
         SELECT to_char(date_trunc('week', done_day::date), 'YYYY-MM-DD'), count(*)
         FROM done
         WHERE done_day >= to_char(date_trunc('week', CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 77, 'YYYY-MM-DD')
         GROUP BY 1"
    ))
    .bind(workspace.id)
    .fetch_all(&state.pool)
    .await?;
    let created_rows = sqlx::query_as::<_, (String, i64)>(
        "SELECT to_char(date_trunc('week', substr(created_at, 1, 10)::date), 'YYYY-MM-DD'), count(*)
         FROM tasks
         WHERE workspace_id = $1
           AND substr(created_at, 1, 10) >= to_char(date_trunc('week', CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 77, 'YYYY-MM-DD')
         GROUP BY 1",
    )
    .bind(workspace.id)
    .fetch_all(&state.pool)
    .await?;
    let (avg_days, median_days, sample) = sqlx::query_as::<_, (Option<f64>, Option<f64>, i64)>(
        &format!(
            "{INSIGHTS_DONE_CTE}
             SELECT avg(days)::float8,
                    percentile_cont(0.5) WITHIN GROUP (ORDER BY days)::float8,
                    count(*)
             FROM (
                 SELECT (done.done_day::date - substr(t.created_at, 1, 10)::date) AS days
                 FROM done JOIN tasks t ON t.id = done.task_id
                 WHERE done.done_day >= to_char(date_trunc('week', CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 77, 'YYYY-MM-DD')
             ) spans"
        ),
    )
    .bind(workspace.id)
    .fetch_optional(&state.pool)
    .await?
    .unwrap_or((None, None, 0));
    let mut completed_map: HashMap<String, i64> = HashMap::new();
    for (week, count) in completed_rows {
        *completed_map.entry(week).or_insert(0) += count;
    }
    let mut created_map: HashMap<String, i64> = HashMap::new();
    for (week, count) in created_rows {
        *created_map.entry(week).or_insert(0) += count;
    }
    let weeks: Vec<serde_json::Value> = week_rows
        .iter()
        .map(|week| {
            json!({
                "weekStart": week,
                "completed": completed_map.get(week).copied().unwrap_or(0),
                "created": created_map.get(week).copied().unwrap_or(0),
            })
        })
        .collect();
    let round1 = |value: Option<f64>| value.map(|v| (v * 10.0).round() / 10.0);
    Ok(Json(json!({
        "totals": {
            "total": total,
            "open": open,
            "inProgress": in_progress,
            "overdue": overdue,
        },
        "statusDistribution": status_distribution,
        "weeks": weeks,
        "cycleTime": {
            "avgDays": round1(avg_days),
            "medianDays": round1(median_days),
            "sample": sample,
        },
    })))
}
