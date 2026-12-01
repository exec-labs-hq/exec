//! Spaces out background decision requests so they never use a person's whole inference allowance.
//!
//! Why: the gateway lets one person start only so many inference calls per minute, shared by
//! everything they do. Memory curation works through a backlog as fast as it can, so after a
//! restart it used the entire minute, was refused, and then left the rest of the minute with no
//! room for chat or voice. Spacing the requests keeps a fixed share free.
//! How it fits: `JudgeExecutor::run` waits here before it sends; an unpaced executor skips this.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use exec_domain::cloud_api::CloudGateway;
use exec_memory_protocol::JudgeError;
use tokio::time::Instant;

use super::alias_cache::{self, AliasCache};
use super::judge_exec::JudgeExecutor;

/// One decision at most this often: 20 a minute, leaving a third of the default 30-a-minute limit free.
pub const BACKGROUND_INTERVAL: Duration = Duration::from_secs(3);
/// A request that would wait longer than this is refused as rate limited, so waiters never pile up.
pub const MAX_WAIT: Duration = Duration::from_secs(30);

pub struct Pacer {
    interval: Duration,
    max_wait: Duration,
    next: Mutex<Instant>,
}

impl Pacer {
    /// A zero interval never waits.
    pub fn new(interval: Duration, max_wait: Duration) -> Self {
        Self {
            interval,
            max_wait,
            next: Mutex::new(Instant::now()),
        }
    }

    /// Reserve the next slot and wait for it. Refuses, without reserving, when it is too far away.
    pub async fn wait_turn(&self) -> Result<(), JudgeError> {
        if self.interval.is_zero() {
            return Ok(());
        }
        let slot = {
            let mut next = self.next.lock().unwrap_or_else(|e| e.into_inner());
            let now = Instant::now();
            let slot = (*next).max(now);
            if slot.duration_since(now) > self.max_wait {
                return Err(JudgeError::RateLimited);
            }
            *next = slot + self.interval;
            slot
        };
        tokio::time::sleep_until(slot).await;
        Ok(())
    }
}

impl JudgeExecutor {
    /// For the app's own background work: decisions are spaced so they leave part of the
    /// person's per-minute inference allowance free for chat and voice.
    pub fn paced(gateway: Arc<dyn CloudGateway>) -> Arc<Self> {
        Self::paced_in_mode(gateway, false)
    }

    /// As [`Self::paced`], with Open-Source Mode's parking of a gateway that has no provider key.
    pub fn paced_in_mode(gateway: Arc<dyn CloudGateway>, oss_mode: bool) -> Arc<Self> {
        Arc::new(Self {
            gateway,
            deadline: super::judge_exec::DECISION_TIMEOUT,
            alias: AliasCache::new(alias_cache::DEFAULT_TTL),
            pacer: Pacer::new(BACKGROUND_INTERVAL, MAX_WAIT),
            oss_mode,
        })
    }
}

#[cfg(test)]
#[path = "judge_pace_tests.rs"]
mod tests;
