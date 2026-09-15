use std::collections::HashMap;

use super::HarnessEventEnvelope;

/// The scope an event's `sequence` counts within.
///
/// Session events are ordered per session; inventory and other host-level events
/// share one host scope. Mixing them into a single counter would make a session's
/// ordering depend on unrelated host chatter.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum EventScope {
    Session(String),
    Host,
}

impl EventScope {
    pub fn of(envelope: &HarnessEventEnvelope) -> Self {
        match &envelope.session_id {
            Some(session_id) => Self::Session(session_id.clone()),
            None => Self::Host,
        }
    }
}

/// Why an inbound envelope was refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SequenceRejection {
    /// Already seen. A resumed adapter may legitimately re-emit; the ledger
    /// deduplicates on `eventId`, and the renderer must not see it twice.
    Replay { expected: i64, received: i64 },
    /// A hole. Something was lost, so the stream is no longer trustworthy and the
    /// scope must resynchronise rather than render a gap.
    Gap { expected: i64, received: i64 },
    /// Sequences start at 1. Zero or negative means a malformed producer.
    NotPositive { received: i64 },
}

impl std::fmt::Display for SequenceRejection {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Replay { expected, received } => {
                write!(
                    formatter,
                    "replayed sequence {received}, expected {expected}"
                )
            }
            Self::Gap { expected, received } => {
                write!(
                    formatter,
                    "sequence gap: got {received}, expected {expected}"
                )
            }
            Self::NotPositive { received } => {
                write!(formatter, "sequence {received} is not positive")
            }
        }
    }
}

/// Enforces monotonic, gapless, per-scope ordering for inbound events.
#[derive(Debug, Default)]
pub struct SequenceGuard {
    last_seen: HashMap<EventScope, i64>,
}

impl SequenceGuard {
    pub fn new() -> Self {
        Self::default()
    }

    /// Accept `envelope` if it is the next event for its scope.
    pub fn accept(&mut self, envelope: &HarnessEventEnvelope) -> Result<(), SequenceRejection> {
        let received = envelope.sequence;
        if received < 1 {
            return Err(SequenceRejection::NotPositive { received });
        }
        let scope = EventScope::of(envelope);
        let expected = self.last_seen.get(&scope).copied().unwrap_or(0) + 1;
        if received < expected {
            return Err(SequenceRejection::Replay { expected, received });
        }
        if received > expected {
            return Err(SequenceRejection::Gap { expected, received });
        }
        self.last_seen.insert(scope, received);
        Ok(())
    }

    /// Forget a closed session so its counter cannot leak into a later session.
    pub fn forget_session(&mut self, session_id: &str) {
        self.last_seen
            .remove(&EventScope::Session(session_id.to_string()));
    }

    /// Restart a scope after a rejected gap. The rejected frame becomes the
    /// baseline, so the next contiguous frame is accepted while the renderer
    /// reloads the authoritative SQLite snapshot.
    pub fn resynchronise(&mut self, scope: &EventScope, last_received: i64) {
        self.last_seen.insert(scope.clone(), last_received);
    }
}
