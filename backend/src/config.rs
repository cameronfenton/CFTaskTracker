use std::env;

use anyhow::{Context, Result};

#[derive(Clone, Debug)]
pub struct Settings {
    pub port: u16,
    pub database_url: String,
    pub app_origin: String,
    pub production: bool,
    pub trust_proxy: bool,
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

        Ok(Self {
            port,
            database_url,
            app_origin,
            production,
            trust_proxy,
        })
    }
}
