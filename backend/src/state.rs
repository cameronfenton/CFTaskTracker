use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex},
    time::Duration,
};

use sqlx::PgPool;
use tokio::time::Instant;

use crate::{config::Settings, error::ApiError};

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub settings: Settings,
    auth_attempts: Arc<Mutex<HashMap<String, VecDeque<Instant>>>>,
}

impl AppState {
    pub fn new(pool: PgPool, settings: Settings) -> Self {
        Self {
            pool,
            settings,
            auth_attempts: Arc::default(),
        }
    }

    pub fn check_auth_rate_limit(&self, key: String) -> Result<(), ApiError> {
        let now = Instant::now();
        let window = Duration::from_secs(15 * 60);
        let mut attempts = self
            .auth_attempts
            .lock()
            .map_err(|_| ApiError::internal())?;
        let recent = attempts.entry(key).or_default();
        recent.retain(|stamp| now.duration_since(*stamp) < window);
        if recent.len() >= 12 {
            return Err(ApiError::new(
                axum::http::StatusCode::TOO_MANY_REQUESTS,
                "Too many sign-in attempts. Try again in a few minutes.",
            ));
        }
        recent.push_back(now);
        if attempts.len() > 10_000 {
            attempts.retain(|_, stamps| {
                stamps
                    .iter()
                    .any(|stamp| now.duration_since(*stamp) < window)
            });
        }
        Ok(())
    }
}
