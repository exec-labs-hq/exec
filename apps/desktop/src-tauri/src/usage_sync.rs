//! Bounded, idempotent drain from the local realtime usage outbox to Postgres.
//!
//! Ownership rule: every batch is posted to the organization that was active
//! when the usage happened, taken from the outbox row itself. It is never
//! posted to whichever organization happens to be active at synchronization
//! time, so switching Workspaces cannot re-attribute history.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tauri::{AppHandle, Manager};

use crate::cloud_api::{send, Request};

const BATCH_SIZE: i64 = 100;
const MAX_BATCHES_PER_DRAIN: usize = 10;
static RUNNING: AtomicBool = AtomicBool::new(false);
static PENDING: AtomicBool = AtomicBool::new(false);

/// The only server outcomes that permanently retire local usage.
///
/// This list is deliberately tiny. Retiring an event destroys it, so a code may
/// appear here only when the server has proven the batch can never be accepted:
/// the person is no longer part of that workspace, or the payload itself is
/// malformed. Anything else, including an unavailable or unknown answer, is
/// retried, because a transient failure must never look like a permanent one.
///
/// `organization_not_found` is specifically NOT terminal. It is what the
/// active-workspace gate returns, and usage legitimately belongs to a workspace
/// that is no longer active.
const TERMINAL_CODES: &[&str] = &["organization_membership_required", "invalid_request"];

/// Whether a server outcome permanently retires the batch that produced it.
fn is_terminal(code: &str) -> bool {
    TERMINAL_CODES.contains(&code)
}

pub fn schedule(app: AppHandle) {
    PENDING.store(true, Ordering::Release);
    if RUNNING
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }
    tauri::async_runtime::spawn(run(app));
}

async fn run(app: AppHandle) {
    loop {
        PENDING.store(false, Ordering::Release);
        if let Err(error) = drain(&app).await {
            eprintln!("[usage] deferred usage synchronization: {error}");
        }
        if PENDING.load(Ordering::Acquire) {
            continue;
        }

        RUNNING.store(false, Ordering::Release);
        if !PENDING.load(Ordering::Acquire) {
            return;
        }
        // A request raced with the transition to idle. Either reclaim the
        // worker role or leave the newly spawned worker to handle it.
        if RUNNING
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return;
        }
    }
}

/// Post one batch, mapping any client-construction failure onto the same safe
/// error contract the server uses.
async fn post(
    app: &AppHandle,
    segments: &[&str],
    body: serde_json::Value,
) -> Result<serde_json::Value, crate::reliability::ServiceError> {
    send(app, Request::post(segments, body)?).await
}

async fn drain(app: &AppHandle) -> Result<(), String> {
    let store = app
        .try_state::<Arc<crate::store::Store>>()
        .ok_or_else(|| "store unavailable".to_string())?
        .inner()
        .clone();

    for _ in 0..MAX_BATCHES_PER_DRAIN {
        let Some((organization_id, events)) = store.next_unsynced_usage_batch(BATCH_SIZE)? else {
            return Ok(());
        };
        if events.is_empty() {
            return Ok(());
        }
        let count = events.len();
        let request_ids = events
            .iter()
            .map(|event| event.request_id.clone())
            .collect::<Vec<_>>();
        let body = serde_json::json!({ "events": events });

        let outcome = match organization_id.as_deref() {
            // Pre-organization history keeps using the legacy user-scoped route
            // until it has drained; new events always carry an organization.
            None => post(app, &["v1", "usage", "events"], body).await,
            Some(organization) => {
                post(
                    app,
                    &["v1", "organizations", organization, "usage", "events"],
                    body,
                )
                .await
            }
        };

        if let Err(error) = outcome {
            if is_terminal(&error.code) {
                // The server will never accept this batch. Retire it with a safe
                // code so the drain can make progress, rather than retrying
                // forever or re-attributing it to another organization.
                let now = chrono::Utc::now().timestamp_millis();
                store.mark_usage_unsendable(&request_ids, &error.code, now)?;
                continue;
            }
            return Err(error.code);
        }

        let now = chrono::Utc::now().timestamp_millis();
        for request_id in request_ids {
            store.mark_usage_synced(&request_id, now)?;
        }
        if count < BATCH_SIZE as usize {
            return Ok(());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::is_terminal;

    #[test]
    fn only_a_proven_permanent_refusal_retires_local_usage() {
        // Retiring an event destroys it, so only outcomes the server has proven
        // can never be accepted may retire a batch.
        assert!(is_terminal("organization_membership_required"));
        assert!(is_terminal("invalid_request"));
    }

    #[test]
    fn a_workspace_switch_can_never_destroy_queued_usage() {
        // Usage belongs to the workspace that was active when the work
        // happened, so a batch for a workspace that is not active now is
        // normal. Treating these as terminal is what silently discarded usage.
        for recoverable in [
            "organization_not_found",
            "organization_forbidden",
            "organization_required",
            "cloud_unavailable",
            "usage_unavailable",
            "signed_out",
            "session_refreshing",
            "internal",
        ] {
            assert!(
                !is_terminal(recoverable),
                "{recoverable} must be retried, never retired"
            );
        }
    }
}
