//! Short-lived memo of the resolved `decide` alias.
//!
//! The curation driver asks for the alias once per pass and a backlog advances a pass every
//! 250 ms, so without a memo a backlog is a request burst at the gateway. The judgment cache is
//! keyed by the model name, so a stale alias only delays adopting a new target by at most the TTL.

use std::sync::Mutex;
use std::time::{Duration, Instant};

pub(super) const DEFAULT_TTL: Duration = Duration::from_secs(5);

pub(super) struct AliasCache {
    ttl: Duration,
    held: Mutex<Option<(Instant, String)>>,
}

impl AliasCache {
    pub(super) fn new(ttl: Duration) -> Self {
        Self {
            ttl,
            held: Mutex::new(None),
        }
    }

    /// The remembered model while it is younger than the TTL. A zero TTL never hits.
    pub(super) fn fresh(&self) -> Option<String> {
        let held = self.held.lock().unwrap_or_else(|e| e.into_inner());
        let (at, model) = held.as_ref()?;
        (at.elapsed() < self.ttl).then(|| model.clone())
    }

    /// Only successful resolutions are remembered, so a failure is retried on the next pass.
    pub(super) fn remember(&self, model: &str) {
        *self.held.lock().unwrap_or_else(|e| e.into_inner()) = Some((Instant::now(), model.into()));
    }
}
