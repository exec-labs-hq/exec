//! Voice history is local to this GUI instance and isolated by verified account.

#[cfg(target_os = "macos")]
mod backup;
pub(crate) mod capture;
pub(crate) mod ipc;
pub(crate) mod live_call;
mod store;
mod worker;

use std::sync::{atomic::Ordering, Arc};
use std::time::Instant;

use tauri::{AppHandle, Emitter, Manager, Runtime};
use tokio::sync::mpsc::error::TrySendError;

use crate::auth::AuthService;

pub(crate) use store::{Entry, Kind};
pub(crate) use worker::History;

const CHANGED: &str = "voice-history:changed";

#[derive(Clone, Copy, Debug)]
enum Failure {
    Unavailable,
    Busy,
    Invalid,
}

impl Failure {
    fn label(self) -> &'static str {
        match self {
            Self::Unavailable => "unavailable",
            Self::Busy => "busy",
            Self::Invalid => "invalid",
        }
    }

    fn copy(self) -> String {
        match self {
            Self::Unavailable => "Voice history is unavailable. Try again.",
            Self::Busy => "Voice history is busy. Try again.",
            Self::Invalid => "That voice history request is not valid.",
        }
        .into()
    }
}

type Result<T> = std::result::Result<T, Failure>;

#[derive(Clone)]
struct Owner {
    auth: Arc<AuthService>,
    epoch: u64,
    id: String,
}

impl Owner {
    fn capture<R: Runtime>(app: &AppHandle<R>) -> Result<Self> {
        let auth = app
            .try_state::<Arc<AuthService>>()
            .ok_or(Failure::Unavailable)?
            .inner()
            .clone();
        let owner = Self {
            epoch: auth.transition_epoch(),
            id: auth.verified_user_id().ok_or(Failure::Unavailable)?,
            auth,
        };
        owner.current()?;
        Ok(owner)
    }

    fn current(&self) -> Result<()> {
        self.auth
            .commit_in_epoch(self.epoch, || {
                Ok(self.auth.verified_user_id().as_deref() == Some(self.id.as_str()))
            })
            .ok()
            .filter(|matches| *matches)
            .map(|_| ())
            .ok_or(Failure::Unavailable)
    }
}

#[derive(Clone)]
pub(crate) struct CaptureScope {
    owner: Owner,
    revision: u64,
}

impl CaptureScope {
    fn can_record(&self, revision: u64) -> Result<bool> {
        if self.revision != revision {
            return Ok(false);
        }
        self.owner.current().map(|()| true)
    }
}

pub(crate) fn capture_scope(app: &AppHandle, user_id: String) -> Option<CaptureScope> {
    let history = app.try_state::<History>()?;
    let revision = history.revision.load(Ordering::Acquire);
    let owner = Owner::capture(app).ok()?;
    (user_id == owner.id).then_some(CaptureScope { owner, revision })
}

/// Queue finalized text without blocking voice or dictation.
pub(crate) fn record(app: &AppHandle, scope: CaptureScope, entry: Entry) {
    if let Some(history) = app.try_state::<History>() {
        let _ = history.write(worker::Write::Record(Box::new(app.clone()), scope, entry));
    }
}

pub(crate) async fn purge_confirmed_account<R: Runtime>(app: &AppHandle<R>, owner: String) {
    if let Some(history) = app.try_state::<History>() {
        if history.purge(owner.clone()).await {
            changed(app, &owner);
        }
    }
}

fn changed<R: Runtime>(app: &AppHandle<R>, owner: &str) {
    if app
        .try_state::<Arc<AuthService>>()
        .and_then(|auth| auth.verified_user_id())
        .as_deref()
        == Some(owner)
    {
        let _ = app.emit_to("console", CHANGED, ());
    }
}

fn queue_failure<T>(error: TrySendError<T>) -> Failure {
    match error {
        TrySendError::Full(_) => Failure::Busy,
        TrySendError::Closed(_) => Failure::Unavailable,
    }
}

fn database_failure(_: rusqlite::Error) -> Failure {
    // SQLite errors can carry data from the statement. Do not log them.
    Failure::Unavailable
}

fn observe(operation: &'static str, started: Instant, outcome: Result<()>) {
    let label = outcome.map_or_else(Failure::label, |()| "ok");
    let labels = [("operation", operation), ("outcome", label)];
    exec_runtime_metrics::inc(
        exec_runtime_metrics::VOICE_HISTORY_OPERATIONS_TOTAL,
        &labels,
    );
    exec_runtime_metrics::observe(
        exec_runtime_metrics::VOICE_HISTORY_OPERATION_DURATION_SECONDS,
        started.elapsed().as_secs_f64(),
        &labels,
    );
    if outcome.is_err() {
        tracing::warn!(target: "voice-history", operation, outcome = label, "voice history operation failed");
    }
}
