//! Bounded, idempotent drain from the local realtime usage outbox to Postgres.
//!
//! Every batch is posted to the signed-in user's usage route.

use std::sync::atomic::{AtomicBool, Ordering};

use std::sync::Arc;
use tauri::{AppHandle, Manager};

#[path = "usage_sync_adapters.rs"]
mod adapters;

const BATCH_SIZE: i64 = 100;
const MAX_BATCHES_PER_DRAIN: usize = 10;
static RUNNING: AtomicBool = AtomicBool::new(false);
static PENDING: AtomicBool = AtomicBool::new(false);

/// The only server outcomes that permanently retire local usage.
///
/// This list is deliberately tiny. Retiring an event destroys it, so a code may
/// appear here only when the server has proven the batch can never be accepted:
/// the payload itself is malformed. Anything else, including an unavailable or
/// unknown answer, is retried, because a transient failure must never look like
/// a permanent one.
const TERMINAL_CODES: &[&str] = &["invalid_request"];

/// Whether a server outcome permanently retires the batch that produced it.
fn is_terminal(code: &str) -> bool {
    TERMINAL_CODES.contains(&code)
}

/// Counts one batch by how it settled. `retired` is local usage destroyed, so it is the one to alert on.
fn record_batch(outcome: &str) {
    exec_runtime_metrics::inc(
        exec_runtime_metrics::APP_USAGE_SYNC_BATCHES_TOTAL,
        &[("outcome", outcome)],
    );
}

/// Start once after native auth is registered. Returning to an account drains its retained rows.
pub(crate) fn install(app: AppHandle) {
    if crate::oss::is_oss_mode() {
        return;
    }
    let Some(auth) = app.try_state::<Arc<crate::auth::AuthService>>() else {
        return;
    };
    let auth = auth.inner().clone();
    let mut changes = auth.subscribe_session_changes();
    if auth.verified_user_id().is_some() {
        schedule(app.clone());
    }
    tauri::async_runtime::spawn(async move {
        while changes.changed().await.is_ok() {
            if auth.verified_user_id().is_some() {
                schedule(app.clone());
            }
        }
    });
}

pub fn schedule(app: AppHandle) {
    if crate::oss::is_oss_mode() {
        return;
    }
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
        if drain(&app).await.is_err() {
            tracing::warn!(target: "usage", "deferred usage synchronization");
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

/// One batch from the outbox: the events, already in the cloud's shape.
struct Batch {
    events: Vec<serde_json::Value>,
}

impl Batch {
    fn request_ids(&self) -> Vec<String> {
        self.events
            .iter()
            .filter_map(|event| event["requestId"].as_str().map(str::to_string))
            .collect()
    }
}

/// The local outbox. It lives in the core service, which owns the database.
trait Outbox {
    async fn next(&self, limit: i64) -> Result<Option<Batch>, String>;
    async fn synced(&self, request_ids: Vec<String>) -> Result<(), String>;
    async fn unsendable(&self, request_ids: Vec<String>, reason: &str) -> Result<(), String>;
}

/// Where a batch goes. A failure carries the server's short code.
trait Cloud {
    async fn post(&self, body: serde_json::Value) -> Result<(), String>;
}

async fn drain(app: &AppHandle) -> Result<(), String> {
    adapters::drain(app).await
}

/// Sends up to `MAX_BATCHES_PER_DRAIN` batches, oldest first, and settles each by what the
/// cloud answered. Anything that is not a proven permanent refusal is left in the outbox.
async fn drain_with(outbox: &impl Outbox, cloud: &impl Cloud) -> Result<(), String> {
    for _ in 0..MAX_BATCHES_PER_DRAIN {
        let Some(batch) = outbox.next(BATCH_SIZE).await? else {
            return Ok(());
        };
        if batch.events.is_empty() {
            return Ok(());
        }
        let count = batch.events.len();
        let request_ids = batch.request_ids();
        let body = serde_json::json!({ "events": batch.events });

        if let Err(code) = cloud.post(body).await {
            if is_terminal(&code) {
                // The server will never accept this batch. Retire it with a safe
                // code so the drain can make progress, rather than retrying
                // forever.
                outbox.unsendable(request_ids, &code).await?;
                record_batch("retired");
                continue;
            }
            record_batch("retry");
            return Err(code);
        }

        outbox.synced(request_ids).await?;
        record_batch("synced");
        if count < BATCH_SIZE as usize {
            return Ok(());
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "usage_sync_tests.rs"]
mod tests;
