use axum::{
    Json,
    extract::{Extension, Multipart, Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use std::error::Error as _;

use crate::{
    auth::{self, AuthUser, avatar_url},
    error::ApiError,
    state::AppState,
};

// Constructed by hand in the handlers (the links come from a second query),
// so this is deliberately not a FromRow type.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserProfileView {
    pub id: i64,
    pub name: String,
    pub email: String,
    pub bio: String,
    pub avatar_url: Option<String>,
    pub links: Vec<UserLinkView>,
}

#[derive(Serialize, FromRow, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UserLinkView {
    pub id: i64,
    pub platform: String,
    pub url: String,
    pub position: i32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileUpdateRequest {
    pub name: Option<String>,
    pub bio: Option<String>,
    pub links: Option<Vec<UserLinkInput>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserLinkInput {
    pub platform: String,
    pub url: String,
}

const PROFILE_BIO_MAX_CHARS: usize = 500;
const USER_LINK_MAX_COUNT: usize = 8;
const USER_LINK_URL_MAX_CHARS: usize = 300;
const VALID_SOCIAL_PLATFORMS: &[&str] =
    &["website", "github", "linkedin", "x", "mastodon", "youtube"];

/// Validates display name (2–80 characters)
fn validated_display_name(name: &str) -> Result<String, ApiError> {
    let trimmed = name.trim();
    let length = trimmed.chars().count();
    if !(2..=80).contains(&length) {
        return Err(ApiError::bad_request("Name must be 2–80 characters."));
    }
    Ok(trimmed.to_owned())
}

/// Validates bio length (≤500 characters)
fn validated_bio(bio: &str) -> Result<String, ApiError> {
    let trimmed = bio.trim();
    if trimmed.chars().count() > PROFILE_BIO_MAX_CHARS {
        return Err(ApiError::bad_request(
            "Bio must be 500 characters or fewer.",
        ));
    }
    Ok(trimmed.to_owned())
}

/// Validates social link platform
fn validated_platform(platform: &str) -> Result<String, ApiError> {
    let normalized = platform.trim().to_lowercase();
    if !VALID_SOCIAL_PLATFORMS.contains(&normalized.as_str()) {
        return Err(ApiError::bad_request(
            "Invalid social platform. Choose from: website, github, linkedin, x, mastodon, youtube.",
        ));
    }
    Ok(normalized)
}

/// Validates social link URL (http/https, ≤300 chars)
fn validated_url(url: &str) -> Result<String, ApiError> {
    let trimmed = url.trim();
    if trimmed.chars().count() > USER_LINK_URL_MAX_CHARS {
        return Err(ApiError::bad_request(
            "Link URL must be 300 characters or fewer.",
        ));
    }
    if !(trimmed.starts_with("http://") || trimmed.starts_with("https://")) {
        return Err(ApiError::bad_request(
            "Link URL must start with http:// or https://.",
        ));
    }
    Ok(trimmed.to_owned())
}

/// Validates and deduplicates social links (max 8, unique platforms)
fn validated_links(links: &[UserLinkInput]) -> Result<Vec<UserLinkInput>, ApiError> {
    if links.len() > USER_LINK_MAX_COUNT {
        return Err(ApiError::bad_request(
            "You can have at most 8 social links.",
        ));
    }

    let mut seen_platforms = std::collections::HashSet::new();
    let mut validated = Vec::new();

    for link in links {
        let platform = validated_platform(&link.platform)?;
        let url = validated_url(&link.url)?;

        if !seen_platforms.insert(platform.clone()) {
            return Err(ApiError::bad_request("Each platform can only appear once."));
        }

        validated.push(UserLinkInput { platform, url });
    }

    Ok(validated)
}

/// Magic-byte image sniffing: returns (content_type, extension) or None
fn sniff_image_format(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.len() < 12 {
        return None;
    }

    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some(("image/png", "png"));
    }

    // JPEG: FF D8 FF
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some(("image/jpeg", "jpg"));
    }

    // GIF: 47 49 46 38
    if bytes.starts_with(&[0x47, 0x49, 0x46, 0x38]) {
        return Some(("image/gif", "gif"));
    }

    // WebP: 52 49 46 46 ... 57 45 42 50
    if bytes.starts_with(&[0x52, 0x49, 0x46, 0x46]) && &bytes[8..12] == b"WEBP" {
        return Some(("image/webp", "webp"));
    }

    None
}

/// Gets a user's profile (email only visible to self)
pub async fn get_user_profile(
    Path(user_id): Path<i64>,
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
) -> Result<Json<UserProfileView>, ApiError> {
    let profile = sqlx::query_as::<_, (i64, String, String, String, Option<String>)>(
        "SELECT id, display_name, email, bio, avatar_stored_name FROM users WHERE id = $1",
    )
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::not_found("User not found."))?;

    let links = sqlx::query_as::<_, UserLinkView>(
        "SELECT id, platform, url, position FROM user_links WHERE user_id = $1 ORDER BY position, id",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await?;

    let is_self = user_id == user.id;

    Ok(Json(UserProfileView {
        id: profile.0,
        name: profile.1,
        email: if is_self { profile.2 } else { String::new() },
        bio: profile.3,
        avatar_url: profile.4.map(|_| avatar_url(user_id)),
        links,
    }))
}

/// Updates the current user's profile
pub async fn update_my_profile(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    Json(input): Json<ProfileUpdateRequest>,
) -> Result<Json<UserProfileView>, ApiError> {
    let name = if let Some(new_name) = input.name {
        validated_display_name(&new_name)?
    } else {
        user.name.clone()
    };

    let bio = if let Some(new_bio) = input.bio {
        validated_bio(&new_bio)?
    } else {
        sqlx::query_scalar::<_, String>("SELECT bio FROM users WHERE id = $1")
            .bind(user.id)
            .fetch_one(&state.pool)
            .await?
    };

    let mut transaction = state.pool.begin().await?;

    sqlx::query("UPDATE users SET display_name = $1, bio = $2 WHERE id = $3")
        .bind(&name)
        .bind(&bio)
        .bind(user.id)
        .execute(&mut *transaction)
        .await?;

    if let Some(links) = input.links {
        let validated = validated_links(&links)?;

        sqlx::query("DELETE FROM user_links WHERE user_id = $1")
            .bind(user.id)
            .execute(&mut *transaction)
            .await?;

        for (position, link) in validated.iter().enumerate() {
            sqlx::query(
                "INSERT INTO user_links (user_id, platform, url, position) VALUES ($1, $2, $3, $4)",
            )
            .bind(user.id)
            .bind(&link.platform)
            .bind(&link.url)
            .bind(position as i32)
            .execute(&mut *transaction)
            .await?;
        }
    }

    transaction.commit().await?;

    get_user_profile(Path(user.id), Extension(user), State(state)).await
}

/// Uploads or updates the current user's avatar
pub async fn upload_my_avatar(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> Result<Json<UserProfileView>, ApiError> {
    let max_bytes = state.settings.avatar_max_bytes;

    // The route's body limit (avatar cap + 64 KiB of multipart overhead) is
    // enforced mid-stream by the framework, which fails the read with a
    // generic error. Checking the declared length up front turns the common
    // oversize case into a clean 413. Multipart must stay the last extractor.
    let body_limit = max_bytes + 65_536;
    if headers
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<usize>().ok())
        .is_some_and(|length| length > body_limit)
    {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "This image exceeds the configured size limit.",
        ));
    }

    let mut upload: Option<(Vec<u8>, &'static str, &'static str)> = None;
    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|_| ApiError::bad_request("Invalid multipart upload."))?
    {
        if field.name() != Some("file") {
            continue;
        }

        let mut bytes: Vec<u8> = Vec::new();
        loop {
            match field.chunk().await {
                Ok(Some(chunk)) => {
                    bytes.extend_from_slice(&chunk);
                    if bytes.len() > max_bytes {
                        return Err(ApiError::new(
                            StatusCode::PAYLOAD_TOO_LARGE,
                            "This image exceeds the configured size limit.",
                        ));
                    }
                }
                Ok(None) => break,
                Err(error) => {
                    // The framework's body limiter (http_body_util::Limited)
                    // fails the stream when a frame crosses the route limit;
                    // multer boxes it as a stream-read failure. Surface that
                    // as 413 instead of a generic read error. The limiter's
                    // error type is not nameable from here, so match on the
                    // message it renders.
                    let mut cause = error.source();
                    let mut exceeded_limit = false;
                    while let Some(cause_error) = cause {
                        if cause_error.to_string().contains("length limit exceeded") {
                            exceeded_limit = true;
                            break;
                        }
                        cause = cause_error.source();
                    }
                    return Err(if exceeded_limit {
                        ApiError::new(
                            StatusCode::PAYLOAD_TOO_LARGE,
                            "This image exceeds the configured size limit.",
                        )
                    } else {
                        ApiError::bad_request("Could not read the uploaded file.")
                    });
                }
            }
        }

        // Validate image format using magic bytes
        let (content_type, extension) = sniff_image_format(&bytes).ok_or_else(|| {
            ApiError::bad_request("File must be a valid PNG, JPEG, WebP, or GIF image.")
        })?;

        upload = Some((bytes, content_type, extension));
        break;
    }

    let Some((bytes, content_type, extension)) = upload else {
        return Err(ApiError::bad_request("Choose an image to upload."));
    };

    // Get existing avatar to delete old file if replacing
    let existing = sqlx::query_scalar::<_, Option<String>>(
        "SELECT avatar_stored_name FROM users WHERE id = $1",
    )
    .bind(user.id)
    .fetch_one(&state.pool)
    .await?;

    let mut random_bytes = [0_u8; 8];
    rand::rngs::OsRng.fill_bytes(&mut random_bytes);
    let stored_name = format!(
        "{}-{}.{}",
        auth::now_ms(),
        hex::encode(random_bytes),
        extension
    );

    let directory = std::path::Path::new(&state.settings.avatars_dir);
    tokio::fs::create_dir_all(directory)
        .await
        .map_err(|error| {
            tracing::error!(error = %error, "avatar directory could not be created");
            ApiError::internal()
        })?;

    let path = directory.join(&stored_name);
    tokio::fs::write(&path, &bytes).await.map_err(|error| {
        tracing::error!(error = %error, "avatar file could not be written");
        ApiError::internal()
    })?;

    let mut transaction = state.pool.begin().await?;

    sqlx::query("UPDATE users SET avatar_stored_name = $1, avatar_content_type = $2 WHERE id = $3")
        .bind(&stored_name)
        .bind(content_type)
        .bind(user.id)
        .execute(&mut *transaction)
        .await?;

    transaction.commit().await?;

    // Delete old avatar file if replacing
    if let Some(old_stored_name) = existing {
        let old_path = directory.join(&old_stored_name);
        match tokio::fs::remove_file(&old_path).await {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                tracing::warn!(
                    error = %error,
                    stored_name = %old_stored_name,
                    "avatar file could not be removed after replacement"
                );
            }
        }
    }

    get_user_profile(Path(user.id), Extension(user), State(state)).await
}

/// Deletes the current user's avatar
pub async fn delete_my_avatar(
    Extension(user): Extension<AuthUser>,
    State(state): State<AppState>,
) -> Result<Json<UserProfileView>, ApiError> {
    let existing = sqlx::query_scalar::<_, Option<String>>(
        "SELECT avatar_stored_name FROM users WHERE id = $1",
    )
    .bind(user.id)
    .fetch_one(&state.pool)
    .await?;

    let mut transaction = state.pool.begin().await?;

    sqlx::query(
        "UPDATE users SET avatar_stored_name = NULL, avatar_content_type = NULL WHERE id = $1",
    )
    .bind(user.id)
    .execute(&mut *transaction)
    .await?;

    transaction.commit().await?;

    // Delete avatar file
    if let Some(stored_name) = existing {
        let path = std::path::Path::new(&state.settings.avatars_dir).join(&stored_name);
        match tokio::fs::remove_file(&path).await {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                tracing::warn!(
                    error = %error,
                    stored_name = %stored_name,
                    "avatar file could not be removed after delete"
                );
            }
        }
    }

    get_user_profile(Path(user.id), Extension(user), State(state)).await
}

/// Serves a user's avatar image
pub async fn get_user_avatar(
    Path(user_id): Path<i64>,
    State(state): State<AppState>,
) -> Result<Response, ApiError> {
    let avatar = sqlx::query_as::<_, (Option<String>, Option<String>)>(
        "SELECT avatar_stored_name, avatar_content_type FROM users WHERE id = $1",
    )
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::not_found("User not found."))?;

    let (Some(stored_name), Some(content_type)) = avatar else {
        return Err(ApiError::not_found("Avatar not found."));
    };

    let path = std::path::Path::new(&state.settings.avatars_dir).join(&stored_name);
    let bytes = tokio::fs::read(&path).await.map_err(|error| {
        tracing::error!(error = %error, path = %path.display(), "avatar file could not be read");
        ApiError::not_found("This avatar file is missing from storage.")
    })?;

    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, content_type.as_str()),
            (header::CACHE_CONTROL, "private, max-age=3600"),
        ],
        bytes,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn display_name_validation_rejects_short_or_long_names() {
        assert!(validated_display_name("A").is_err());
        assert!(validated_display_name("A".repeat(81).as_str()).is_err());
        assert!(validated_display_name("Valid Name").is_ok());
    }

    #[test]
    fn bio_validation_respects_length_limit() {
        let short_bio = "Short bio";
        assert!(validated_bio(short_bio).is_ok());

        let long_bio = "x".repeat(501);
        assert!(validated_bio(&long_bio).is_err());

        let max_bio = "x".repeat(500);
        assert!(validated_bio(&max_bio).is_ok());
    }

    #[test]
    fn platform_validation_enforces_allowlist() {
        assert!(validated_platform("github").is_ok());
        assert!(validated_platform("GITHUB").is_ok());
        assert!(validated_platform("invalid-platform").is_err());
    }

    #[test]
    fn url_validation_requires_http_and_length_limit() {
        assert!(validated_url("https://example.com").is_ok());
        assert!(validated_url("http://example.com").is_ok());
        assert!(validated_url("ftp://example.com").is_err());
        assert!(validated_url(&format!("https://{}", "x".repeat(300))).is_err());
    }

    #[test]
    fn link_validation_enforces_unique_platforms_and_count() {
        let links = vec![
            UserLinkInput {
                platform: "github".to_string(),
                url: "https://github.com/user".to_string(),
            },
            UserLinkInput {
                platform: "linkedin".to_string(),
                url: "https://linkedin.com/in/user".to_string(),
            },
        ];
        assert!(validated_links(&links).is_ok());

        let duplicate_links = vec![
            UserLinkInput {
                platform: "github".to_string(),
                url: "https://github.com/user1".to_string(),
            },
            UserLinkInput {
                platform: "github".to_string(),
                url: "https://github.com/user2".to_string(),
            },
        ];
        assert!(validated_links(&duplicate_links).is_err());

        let too_many_links: Vec<UserLinkInput> = (0..9)
            .map(|i| UserLinkInput {
                platform: format!("platform{}", i),
                url: format!("https://example{}.com", i),
            })
            .collect();
        assert!(validated_links(&too_many_links).is_err());
    }

    #[test]
    fn magic_byte_sniffing_detects_supported_formats() {
        // PNG
        let png = [
            0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D,
        ];
        assert_eq!(sniff_image_format(&png), Some(("image/png", "png")));

        // JPEG
        let jpeg = [
            0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        ];
        assert_eq!(sniff_image_format(&jpeg), Some(("image/jpeg", "jpg")));

        // GIF
        let gif = [
            0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        ];
        assert_eq!(sniff_image_format(&gif), Some(("image/gif", "gif")));

        // WebP
        let mut webp = [0u8; 12];
        webp[0..4].copy_from_slice(b"RIFF");
        webp[8..12].copy_from_slice(b"WEBP");
        assert_eq!(sniff_image_format(&webp), Some(("image/webp", "webp")));

        // Invalid
        let invalid = [
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        ];
        assert_eq!(sniff_image_format(&invalid), None);
    }
}
