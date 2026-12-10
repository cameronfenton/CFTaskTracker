use std::env;

use anyhow::{Context, Result};

#[derive(Clone, Debug)]
pub struct SmtpSettings {
    pub host: String,
    pub port: u16,
    pub username: Option<String>,
    pub password: Option<String>,
    pub from: String,
    pub starttls: bool,
}

#[derive(Clone, Debug)]
pub struct Settings {
    pub port: u16,
    pub database_url: String,
    pub app_origin: String,
    pub production: bool,
    pub trust_proxy: bool,
    pub smtp: Option<SmtpSettings>,
    /// Directory task attachment files are stored in (relative to the API's
    /// working directory unless an absolute path is configured).
    pub attachments_dir: String,
    /// Largest accepted attachment, in bytes.
    pub attachment_max_bytes: usize,
    /// Directory profile photo files are stored in (same pattern as attachments).
    pub avatars_dir: String,
    /// Largest accepted profile photo, in bytes.
    pub avatar_max_bytes: usize,
}

impl Settings {
    pub fn from_env() -> Result<Self> {
        let port = env::var("PORT")
            .unwrap_or_else(|_| "5002".to_owned())
            .parse::<u16>()
            .context("PORT must be a valid TCP port")?;
        let database_url = env::var("DATABASE_URL")
            .context("DATABASE_URL must contain a PostgreSQL connection URL")?;
        let app_origin =
            env::var("APP_ORIGIN").unwrap_or_else(|_| "http://localhost:3000".to_owned());
        let production = env::var("APP_ENV")
            .map(|value| value.eq_ignore_ascii_case("production"))
            .unwrap_or(false);
        let trust_proxy = env::var("TRUST_PROXY")
            .map(|value| value.eq_ignore_ascii_case("true"))
            .unwrap_or(false);

        // Invitation email is optional: SMTP is only active when SMTP_HOST is set.
        let smtp = match env::var("SMTP_HOST")
            .ok()
            .filter(|host| !host.trim().is_empty())
        {
            Some(host) => {
                let port = env::var("SMTP_PORT")
                    .unwrap_or_else(|_| "587".to_owned())
                    .parse::<u16>()
                    .context("SMTP_PORT must be a valid TCP port")?;
                let username = env::var("SMTP_USERNAME")
                    .ok()
                    .filter(|value| !value.trim().is_empty());
                let password = env::var("SMTP_PASSWORD")
                    .ok()
                    .filter(|value| !value.trim().is_empty());
                let from = env::var("SMTP_FROM")
                    .ok()
                    .filter(|value| !value.trim().is_empty())
                    .or_else(|| username.clone())
                    .context("SMTP_FROM (or SMTP_USERNAME) must be set when SMTP_HOST is set")?;
                let starttls = env::var("SMTP_STARTTLS")
                    .map(|value| !value.eq_ignore_ascii_case("false"))
                    .unwrap_or(true);
                Some(SmtpSettings {
                    host: host.trim().to_owned(),
                    port,
                    username,
                    password,
                    from: from.trim().to_owned(),
                    starttls,
                })
            }
            None => None,
        };

        let attachments_dir = env::var("ATTACHMENTS_DIR")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "attachments".to_owned());
        let attachment_max_bytes = env::var("ATTACHMENT_MAX_BYTES")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .map(|value| {
                value
                    .trim()
                    .parse::<usize>()
                    .context("ATTACHMENT_MAX_BYTES must be a positive number of bytes")
            })
            .transpose()?
            .unwrap_or(10 * 1024 * 1024);
        if attachment_max_bytes == 0 {
            anyhow::bail!("ATTACHMENT_MAX_BYTES must be a positive number of bytes");
        }

        let avatars_dir = env::var("AVATARS_DIR")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "avatars".to_owned());
        let avatar_max_bytes = env::var("AVATAR_MAX_BYTES")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .map(|value| {
                value
                    .trim()
                    .parse::<usize>()
                    .context("AVATAR_MAX_BYTES must be a positive number of bytes")
            })
            .transpose()?
            .unwrap_or(2 * 1024 * 1024);
        if avatar_max_bytes == 0 {
            anyhow::bail!("AVATAR_MAX_BYTES must be a positive number of bytes");
        }

        Ok(Self {
            port,
            database_url,
            app_origin,
            production,
            trust_proxy,
            smtp,
            attachments_dir,
            attachment_max_bytes,
            avatars_dir,
            avatar_max_bytes,
        })
    }
}
