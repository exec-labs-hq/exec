//! Pure identity and authority-response helpers for native Canvas MCP calls.
//! Nothing here chooses an actor, account or path: every value is parsed from the
//! daemon's `authorize_studio_mcp` response (contracts 12.4) and bounded again.
use std::path::PathBuf;
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::studio::host::errors;

/// Contracts 10.3: `mcp:<lowercase SHA-256 of the hub's server-generated session id>`.
/// 68 bytes, inside the 128-byte client-id limit. `session` never comes from JSON.
pub(super) fn hidden_client_id(session: &str) -> String {
    format!("mcp:{:x}", Sha256::digest(session.as_bytes()))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Response {
    thread_id: String,
    worktree_path: String,
    roots: Vec<String>,
    actor: String,
    run_id: Option<String>,
    account_epoch: u64,
    expires_at_ms: Option<i64>,
}

/// One retained call's daemon-verified authority. Never cached across calls.
#[derive(Clone, Debug)]
pub(super) struct Authority {
    pub(super) thread_id: String,
    pub(super) worktree: PathBuf,
    pub(super) roots: Vec<String>,
    /// `agent:<runId>` or `agent:mcp:<sessionId>`; the host origin for tool effects.
    pub(super) actor: String,
    pub(super) run_id: Option<String>,
    pub(super) account_epoch: u64,
    pub(super) expires_at_ms: Option<i64>,
}

pub(super) fn parse(value: Value) -> Result<Authority, ServiceError> {
    let response: Response = serde_json::from_value(value).map_err(|_| errors::unavailable())?;
    let bounded = |text: &str, maximum: usize| !text.trim().is_empty() && text.len() <= maximum;
    if !bounded(&response.thread_id, 512)
        || !bounded(&response.worktree_path, 4096)
        || !bounded(&response.actor, 600)
        || response.roots.is_empty()
        || response.roots.len() > 2048
        || response.roots.iter().any(|root| !bounded(root, 4096))
        || response
            .run_id
            .as_deref()
            .is_some_and(|run| !bounded(run, 512))
        || response.account_epoch == 0
    {
        return Err(errors::unavailable());
    }
    if !host_actor(&response.actor) {
        return Err(errors::unavailable());
    }
    // The actor must be the one shape this call can legitimately carry.
    let expected = match &response.run_id {
        Some(run) => format!("agent:{run}"),
        None if response.actor.starts_with("agent:mcp:") => response.actor.clone(),
        None => return Err(errors::unavailable()),
    };
    if response.actor != expected {
        return Err(errors::unavailable());
    }
    Ok(Authority {
        thread_id: response.thread_id,
        worktree: PathBuf::from(response.worktree_path),
        roots: response.roots,
        actor: response.actor,
        run_id: response.run_id,
        account_epoch: response.account_epoch,
        expires_at_ms: response.expires_at_ms,
    })
}

/// Host schema `actor`: /^(?:person|agent|system):[A-Za-z0-9_:.-]{1,128}$/ (host/src/schema.ts).
/// Native sends `agent:` only. The hub's `session-<uuid>` identifiers fit within the host bound.
pub(super) fn host_actor(actor: &str) -> bool {
    let Some(tail) = actor.strip_prefix("agent:") else {
        return false;
    };
    (1..=128).contains(&tail.len())
        && tail
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b':' | b'.' | b'-'))
}

/// The call deadline never outlives the hub's timeout, the 42-second Studio
/// command bound or the grant's own expiry.
pub(super) fn call_deadline(
    timeout: Duration,
    expires_at_ms: Option<i64>,
    now_ms: i64,
) -> Result<Instant, ServiceError> {
    call_deadline_with_cap(timeout, Duration::from_secs(42), expires_at_ms, now_ms)
}

pub(super) fn call_deadline_for_tool(
    tool: &str,
    timeout: Duration,
    expires_at_ms: Option<i64>,
    now_ms: i64,
) -> Result<Instant, ServiceError> {
    let cap = match tool {
        "video_motion_check" | "video_timeline_look" | "video_project_package" => {
            Duration::from_secs(60)
        }
        _ => Duration::from_secs(42),
    };
    call_deadline_with_cap(timeout, cap, expires_at_ms, now_ms)
}

fn call_deadline_with_cap(
    timeout: Duration,
    cap: Duration,
    expires_at_ms: Option<i64>,
    now_ms: i64,
) -> Result<Instant, ServiceError> {
    let mut allowed = timeout.min(cap);
    if let Some(expiry) = expires_at_ms {
        let left = u64::try_from(expiry.saturating_sub(now_ms)).unwrap_or(0);
        allowed = allowed.min(Duration::from_millis(left));
    }
    if allowed.is_zero() {
        return Err(errors::timeout());
    }
    Ok(Instant::now() + allowed)
}

#[cfg(test)]
#[path = "identity_tests.rs"]
mod tests;
