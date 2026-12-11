use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex},
    time::Duration,
};

use serde::Serialize;
use sqlx::PgPool;
use tokio::{sync::broadcast, time::Instant};

use crate::{config::Settings, error::ApiError};

/// One live notification pushed to every SSE stream of its recipient. The
/// frontend treats any `notification` event as a wake-up signal and refetches
/// the list, so this only needs to carry enough to filter by recipient.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationEvent {
    pub user_id: i64,
    pub id: i64,
    pub kind: String,
    pub summary: String,
    pub task_id: i64,
    pub created_at: String,
}

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub settings: Settings,
    auth_attempts: Arc<Mutex<HashMap<String, VecDeque<Instant>>>>,
    pub notifications: broadcast::Sender<NotificationEvent>,
}

impl AppState {
    pub fn new(pool: PgPool, settings: Settings) -> Self {
        let (notifications, _) = broadcast::channel(64);
        Self {
            pool,
            settings,
            auth_attempts: Arc::default(),
            notifications,
        }
    }

    pub fn subscribe_notifications(&self) -> broadcast::Receiver<NotificationEvent> {
        self.notifications.subscribe()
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
