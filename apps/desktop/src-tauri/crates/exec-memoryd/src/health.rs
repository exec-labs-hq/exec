//! Health status tracking for exec-memoryd.

use exec_memory_protocol::types::ServiceHealth;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::Arc;

#[derive(Clone, Debug)]
pub struct HealthTracker {
    state: Arc<AtomicU8>,
    owner_token: Option<String>,
}

const HEALTH_READY: u8 = 0;
const HEALTH_SYNCING: u8 = 1;
const HEALTH_DEGRADED: u8 = 2;
const HEALTH_UNAVAILABLE: u8 = 3;

impl Default for HealthTracker {
    fn default() -> Self {
        Self::new()
    }
}

impl HealthTracker {
    pub fn new() -> Self {
        Self {
            state: Arc::new(AtomicU8::new(HEALTH_READY)),
            owner_token: None,
        }
    }

    pub fn with_owner_token(mut self, token: Option<String>) -> Self {
        self.owner_token = token;
        self
    }
    pub fn check_owner(&self, token: &str) -> bool {
        !token.is_empty() && self.owner_token.as_deref() == Some(token)
    }

    pub fn get(&self) -> ServiceHealth {
        match self.state.load(Ordering::Relaxed) {
            HEALTH_READY => ServiceHealth::Ready,
            HEALTH_SYNCING => ServiceHealth::Syncing,
            HEALTH_DEGRADED => ServiceHealth::Degraded,
            _ => ServiceHealth::Unavailable,
        }
    }

    pub fn set(&self, health: ServiceHealth) {
        let val = match health {
            ServiceHealth::Ready => HEALTH_READY,
            ServiceHealth::Syncing => HEALTH_SYNCING,
            ServiceHealth::Degraded => HEALTH_DEGRADED,
            ServiceHealth::Unavailable => HEALTH_UNAVAILABLE,
        };
        self.state.store(val, Ordering::Relaxed);
    }
}
