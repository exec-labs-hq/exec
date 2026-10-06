//! `agent_start` and `agent_stop` as plain domain functions, and the two worker
//! lanes that finish what they accept.
//!
//! A start is a receipt, then a worker. The call validates, freezes, and writes
//! one row, and returns in well under a second. A bounded start lane does the
//! slow work; a separate stop lane closes sessions, so a stop never queues
//! behind a slow Git fetch.

use std::collections::HashMap;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use super::effects::SessionEffects;
use super::spec::{AgentStartSpec, SpecError};
use super::worker::{run_start, CancelToken, StartOutcome};
use crate::store::sessions::{AcceptOutcome, NewStart, StartRequest, StopTarget};
use crate::store::Store;

/// What an `agent_start` call returns.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartReceipt {
    pub key: String,
    pub request: StartRequest,
    /// False for a replay of a request that already existed.
    pub created: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StartError {
    Invalid,
    TooLarge,
    /// The same key was used with a different specification.
    IdempotencyConflict,
    /// Too many open starts for this person.
    Busy,
    RepositoryUnavailable,
    Storage(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StopReceipt {
    pub key: String,
    pub closed: bool,
}

/// The starters running in this process, one cancellation token each.
#[derive(Default)]
pub struct StarterRegistry {
    active: Mutex<HashMap<String, CancelToken>>,
}

/// Removes its key when the starter is done, however it ends.
pub struct StarterGuard<'a> {
    registry: &'a StarterRegistry,
    key: String,
}

impl Drop for StarterGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = self.registry.active.lock() {
            active.remove(&self.key);
        }
    }
}

impl StarterRegistry {
    pub fn begin(&self, key: &str) -> Option<(StarterGuard<'_>, CancelToken)> {
        let mut active = self.active.lock().ok()?;
        if active.contains_key(key) {
            return None;
        }
        let token = CancelToken::default();
        active.insert(key.to_string(), token.clone());
        Some((
            StarterGuard {
                registry: self,
                key: key.to_string(),
            },
            token,
        ))
    }

    pub fn cancel(&self, key: &str) {
        if let Ok(active) = self.active.lock() {
            if let Some(token) = active.get(key) {
                token.cancel();
            }
        }
    }

    pub fn is_active(&self, key: &str) -> bool {
        self.active
            .lock()
            .map(|active| active.contains_key(key))
            .unwrap_or(false)
    }

    /// Wait for a starter to leave, so a close cannot race a late spawn.
    pub fn wait_until_gone(&self, key: &str, limit: Duration) -> bool {
        let deadline = std::time::Instant::now() + limit;
        while self.is_active(key) {
            if std::time::Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        true
    }
}

#[path = "close_confirmation.rs"]
mod close_confirmation;
#[path = "stop_pass.rs"]
mod stop_pass;

pub struct SessionService {
    pub store: Arc<Store>,
    pub effects: Arc<dyn SessionEffects>,
    pub registry: Arc<StarterRegistry>,
    wake: (Mutex<bool>, Condvar),
    stop_wait: Duration,
    stop_cursor: Mutex<Option<(i64, String)>>,
    close_epoch: String,
    close_confirmations: close_confirmation::Confirmations,
}

/// Starts waiting on a stop to find no starter, in total.
const STOP_WAIT: Duration = Duration::from_secs(10);
/// How many closes one stop pass makes.
const CLOSES_PER_PASS: i64 = 5;

impl SessionService {
    pub fn new(store: Arc<Store>, effects: Arc<dyn SessionEffects>) -> Self {
        Self {
            store,
            effects,
            registry: Arc::default(),
            wake: (Mutex::new(false), Condvar::new()),
            stop_wait: STOP_WAIT,
            stop_cursor: Mutex::new(None),
            close_epoch: uuid::Uuid::new_v4().to_string(),
            close_confirmations: close_confirmation::Confirmations::default(),
        }
    }

    /// How long a close waits for a starter to leave. Tests shorten it.
    #[cfg(test)]
    pub fn with_stop_wait(mut self, wait: Duration) -> Self {
        self.stop_wait = wait;
        self
    }

    /// Submit one start. Returns once the row is written.
    pub fn agent_start(
        &self,
        user_id: &str,
        idempotency_key: &str,
        spec: &AgentStartSpec,
        deadline_at_ms: i64,
    ) -> Result<StartReceipt, StartError> {
        let frozen = spec.freeze().map_err(|error| match error {
            SpecError::Invalid => StartError::Invalid,
            SpecError::TooLarge => StartError::TooLarge,
        })?;
        if idempotency_key.is_empty() || idempotency_key.len() > 128 {
            return Err(StartError::Invalid);
        }
        let outcome = self
            .store
            .accept_start(&NewStart {
                idempotency_key,
                user_id,
                spec_json: &frozen.json,
                spec_sha256: &frozen.sha256,
                deadline_at_ms,
                now_ms: self.effects.now_ms(),
            })
            .map_err(|error| {
                if error == "Repository is unavailable." {
                    StartError::RepositoryUnavailable
                } else {
                    StartError::Storage(error)
                }
            })?;
        let (request, created) = match outcome {
            AcceptOutcome::Created(request) => (request, true),
            AcceptOutcome::Replay(request) => (request, false),
            AcceptOutcome::Conflict => return Err(StartError::IdempotencyConflict),
            AcceptOutcome::Busy => return Err(StartError::Busy),
        };
        self.nudge();
        Ok(StartReceipt {
            key: idempotency_key.to_string(),
            request,
            created,
        })
    }

    /// Record a stop and signal an in-flight starter. Returns before the close finishes.
    pub fn agent_stop(
        &self,
        user_id: &str,
        target: StopTarget<'_>,
    ) -> Result<Option<StopReceipt>, String> {
        let outcome = self
            .store
            .request_stop(user_id, target, self.effects.now_ms())?;
        let Some(outcome) = outcome else {
            return Ok(None);
        };
        self.registry.cancel(&outcome.key);
        if !outcome.closed {
            self.nudge();
        }
        Ok(Some(StopReceipt {
            key: outcome.key,
            closed: outcome.closed,
        }))
    }

    fn nudge(&self) {
        if let Ok(mut flag) = self.wake.0.lock() {
            *flag = true;
            self.wake.1.notify_all();
        }
    }

    /// Block a lane until it is nudged or `limit` passes.
    pub fn wait_for_work(&self, limit: Duration) {
        let Ok(mut flag) = self.wake.0.lock() else {
            std::thread::sleep(limit);
            return;
        };
        if !*flag {
            if let Ok((guard, _)) = self.wake.1.wait_timeout(flag, limit) {
                flag = guard;
            } else {
                return;
            }
        }
        *flag = false;
    }

    /// Claim and run one start, on the calling thread. False when there is none.
    /// Compatibility callers do not observe lane health; monitored workers use
    /// `run_one_start_checked` so failed storage reads cannot look idle.
    pub fn run_one_start(&self) -> bool {
        self.run_one_start_checked().unwrap_or(false)
    }

    /// A successful empty queue is idle; failed claims remain errors.
    pub fn run_one_start_checked(&self) -> Result<bool, String> {
        let now = self.effects.now_ms();
        let Some((request, epoch)) = self.store.claim_next_start(now)? else {
            return Ok(false);
        };
        let Some((_guard, cancel)) = self.registry.begin(&request.idempotency_key) else {
            return Ok(true);
        };
        let outcome = run_start(&self.store, self.effects.as_ref(), request, epoch, &cancel);
        Ok(matches!(
            outcome,
            StartOutcome::Prompted | StartOutcome::Failed(_) | StartOutcome::Fenced
        ))
    }
}
