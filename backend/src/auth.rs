use argon2::{
    Argon2,
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString, rand_core::OsRng},
};
use axum::{
    extract::{Request, State},
    http::{HeaderMap, HeaderValue, header},
    middleware::Next,
    response::Response,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rand::RngCore;
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::{FromRow, PgPool};
use subtle::ConstantTimeEq;

use crate::{error::ApiError, state::AppState};

pub const SESSION_COOKIE: &str = "cf_session";
pub const SESSION_TTL_MS: i64 = 30 * 24 * 60 * 60 * 1000;
pub const INVITE_TTL_MS: i64 = 7 * 24 * 60 * 60 * 1000;
pub const PASSWORD_RESET_TTL_MS: i64 = 60 * 60 * 1000;

#[derive(Clone, Debug)]
pub struct AuthUser {
    pub id: i64,
    pub email: String,
    pub name: String,
    pub session_hash: String,
    pub avatar_stored_name: Option<String>,
}

#[derive(FromRow, Clone)]
pub struct UserRecord {
    pub id: i64,
    pub email: String,
    pub display_name: String,
    pub password_hash: String,
    pub password_salt: String,
    pub password_scheme: String,
    pub avatar_stored_name: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserView {
    pub id: i64,
    pub email: String,
    pub name: String,
    pub avatar_url: Option<String>,
}

impl From<&AuthUser> for UserView {
    fn from(user: &AuthUser) -> Self {
        Self {
            id: user.id,
            email: user.email.clone(),
            name: user.name.clone(),
            avatar_url: user.avatar_stored_name.clone().map(|_| avatar_url(user.id)),
        }
    }
}

/// Public URL path that serves a user's current profile photo (if any).
pub fn avatar_url(user_id: i64) -> String {
    format!("/api/users/{user_id}/avatar")
}

#[derive(FromRow)]
struct AuthRow {
    id: i64,
    email: String,
    display_name: String,
    token_hash: String,
    avatar_stored_name: Option<String>,
}

pub async fn require_auth(
    State(state): State<AppState>,
    request: Request,
    next: Next,
) -> Result<Response, ApiError> {
    // Personal access tokens take precedence over session cookies when present.
    if let Some(token) = read_api_token(request.headers()) {
        let mut request = request;
        let row = sqlx::query_as::<_, AuthRow>(
            "SELECT u.id, u.email, u.display_name, t.token_hash,
                    u.avatar_stored_name
             FROM api_tokens t JOIN users u ON u.id = t.user_id
             WHERE t.token_hash = $1",
        )
        .bind(hash_token(&token))
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| ApiError::unauthorized("This API token is invalid or has been revoked."))?;
        sqlx::query(
            "UPDATE api_tokens SET last_used_at = to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
             WHERE token_hash = $1",
        )
        .bind(&row.token_hash)
        .execute(&state.pool)
        .await?;
        request.extensions_mut().insert(AuthUser {
            id: row.id,
            email: row.email,
            name: row.display_name,
            // No session backs a PAT; logout only clears cookie sessions.
            session_hash: String::new(),
            avatar_stored_name: row.avatar_stored_name,
        });
        return Ok(next.run(request).await);
    }

    let mut request = request;
    let token = read_session_cookie(request.headers())
        .ok_or_else(|| ApiError::unauthorized("Sign in to continue."))?;
    let row = sqlx::query_as::<_, AuthRow>(
        "SELECT u.id, u.email, u.display_name, s.token_hash,
                u.avatar_stored_name
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.expires_at > $2",
    )
    .bind(hash_token(&token))
    .bind(now_ms())
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::unauthorized("Your session has expired. Sign in again."))?;

    request.extensions_mut().insert(AuthUser {
        id: row.id,
        email: row.email,
        name: row.display_name,
        session_hash: row.token_hash,
        avatar_stored_name: row.avatar_stored_name,
    });
    Ok(next.run(request).await)
}

pub const API_TOKEN_PREFIX: &str = "cft_";

/// Generates a fresh personal access token. Only its hash is ever stored.
pub fn generate_api_token() -> String {
    let mut bytes = [0_u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    format!("{API_TOKEN_PREFIX}{}", URL_SAFE_NO_PAD.encode(bytes))
}

/// The short display prefix stored alongside the hash (e.g. `cft_3xQ…`).
pub fn api_token_display_prefix(token: &str) -> String {
    token
        .chars()
        .take(API_TOKEN_PREFIX.chars().count() + 4)
        .collect()
}

pub fn read_api_token(headers: &HeaderMap) -> Option<String> {
    if let Some(value) = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split_once(' '))
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
        .map(|(_, token)| token.trim())
        .filter(|token| !token.is_empty())
    {
        return Some(value.to_owned());
    }
    headers
        .get("x-api-token")
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|token| !token.is_empty())
        .map(str::to_owned)
}

pub fn read_session_cookie(headers: &HeaderMap) -> Option<String> {
    headers
        .get(header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .filter_map(|part| part.trim().split_once('='))
        .find_map(|(name, value)| (name == SESSION_COOKIE).then(|| value.to_owned()))
}

pub fn hash_token(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis().min(i64::MAX as u128) as i64)
        .unwrap_or_default()
}

pub async fn create_session(pool: &PgPool, user_id: i64) -> Result<String, ApiError> {
    sqlx::query("DELETE FROM sessions WHERE expires_at <= $1")
        .bind(now_ms())
        .execute(pool)
        .await?;

    let mut bytes = [0_u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    let token = URL_SAFE_NO_PAD.encode(bytes);
    sqlx::query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)")
        .bind(hash_token(&token))
        .bind(user_id)
        .bind(now_ms() + SESSION_TTL_MS)
        .execute(pool)
        .await?;
    Ok(token)
}

pub fn session_cookie(token: &str, production: bool) -> HeaderValue {
    let secure = if production { "; Secure" } else { "" };
    HeaderValue::from_str(&format!(
        "{SESSION_COOKIE}={token}; HttpOnly; Path=/; SameSite=Lax; Max-Age={}{secure}",
        SESSION_TTL_MS / 1000,
    ))
    .expect("generated session cookie is a valid header")
}

pub fn expired_session_cookie(production: bool) -> HeaderValue {
    let secure = if production { "; Secure" } else { "" };
    HeaderValue::from_str(&format!(
        "{SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0{secure}"
    ))
    .expect("session clear cookie is a valid header")
}

pub fn hash_password(password: &str) -> Result<String, String> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|hash| hash.to_string())
        .map_err(|error| error.to_string())
}

pub fn verify_password(password: &str, user: &UserRecord) -> bool {
    if user.password_scheme == "argon2id" {
        return PasswordHash::new(&user.password_hash)
            .ok()
            .is_some_and(|hash| {
                Argon2::default()
                    .verify_password(password.as_bytes(), &hash)
                    .is_ok()
            });
    }

    // Existing Node accounts use scrypt N=16384, r=8, p=1 and a 64-byte key.
    let Ok(expected) = hex::decode(&user.password_hash) else {
        return false;
    };
    let Ok(params) = scrypt::Params::new(14, 8, 1) else {
        return false;
    };
    let mut actual = [0_u8; 64];
    if scrypt::scrypt(
        password.as_bytes(),
        user.password_salt.as_bytes(),
        &params,
        &mut actual,
    )
    .is_err()
    {
        return false;
    }
    bool::from(actual.as_slice().ct_eq(expected.as_slice()))
}

pub async fn hash_password_blocking(password: String) -> Result<String, ApiError> {
    tokio::task::spawn_blocking(move || hash_password(&password))
        .await
        .map_err(|error| {
            tracing::error!(error = %error, "password hashing task failed");
            ApiError::internal()
        })?
        .map_err(|error| {
            tracing::error!(error, "password hashing failed");
            ApiError::internal()
        })
}

pub async fn verify_password_blocking(
    password: String,
    user: UserRecord,
) -> Result<bool, ApiError> {
    tokio::task::spawn_blocking(move || verify_password(&password, &user))
        .await
        .map_err(|error| {
            tracing::error!(error = %error, "password verification task failed");
            ApiError::internal()
        })
}

pub fn proxy_client_key(
    headers: &HeaderMap,
    peer: std::net::SocketAddr,
    trust_proxy: bool,
) -> String {
    if trust_proxy {
        if let Some(forwarded) = headers
            .get("x-forwarded-for")
            .and_then(|value| value.to_str().ok())
        {
            if let Some(client_ip) = forwarded
                .split(',')
                .next()
                .map(str::trim)
                .filter(|value| !value.is_empty())
            {
                return client_ip.to_owned();
            }
        }
    }
    peer.ip().to_string()
}

#[cfg(test)]
mod tests {
    use super::{UserRecord, hash_password, verify_password};
    use scrypt::{Params, scrypt};

    fn user(password_scheme: &str, password_hash: String, password_salt: &str) -> UserRecord {
        UserRecord {
            id: 1,
            email: "person@example.test".to_owned(),
            display_name: "Test Person".to_owned(),
            password_hash,
            password_salt: password_salt.to_owned(),
            password_scheme: password_scheme.to_owned(),
            avatar_stored_name: None,
        }
    }

    #[test]
    fn argon2id_password_hash_accepts_only_the_correct_password() {
        let password = "a-long-test-password";
        let record = user("argon2id", hash_password(password).unwrap(), "");

        assert!(verify_password(password, &record));
        assert!(!verify_password("a-different-password", &record));
    }

    #[test]
    fn legacy_scrypt_password_hash_remains_compatible() {
        let password = "legacy-account-password";
        let salt = "legacy-node-salt";
        let params = Params::new(14, 8, 1).unwrap();
        let mut derived_key = [0_u8; 64];
        scrypt(
            password.as_bytes(),
            salt.as_bytes(),
            &params,
            &mut derived_key,
        )
        .unwrap();
        let record = user("scrypt", hex::encode(derived_key), salt);

        assert!(verify_password(password, &record));
        assert!(!verify_password("wrong-password", &record));
    }
}
