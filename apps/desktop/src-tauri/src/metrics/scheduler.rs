//! Event-driven upload loop, sign-in transition wake, and jittered backoff.

use std::sync::Arc;
use std::time::Duration;

use tauri::{AppHandle, Manager};
use tokio::sync::Notify;

use crate::auth::AuthService;

use super::settings::{self, Paths};
use super::upload::{self, Flush};

/// How long records gather before they are sent.
pub(super) const BATCH_WINDOW: Duration = Duration::from_secs(60);
/// The longest wait after repeated failures.
pub(super) const MAX_BACKOFF: Duration = Duration::from_secs(15 * 60);

pub(super) static WAKE: Notify = Notify::const_new();

pub(super) fn register_dirty_wake() {
    exec_runtime_metrics::on_dirty(|| WAKE.notify_one());
}

pub(super) fn should_wake_on_session_change(
    was_signed_in: &mut bool,
    now_signed_in: bool,
    metrics_enabled: bool,
) -> bool {
    let signed_in_transition = !*was_signed_in && now_signed_in;
    *was_signed_in = now_signed_in;
    signed_in_transition && metrics_enabled
}

/// Deltas wait while signed out, so signing in is a reason to send them.
/// Token refreshes while already signed in do not wake the loop.
pub(super) fn wake_on_sign_in(app: AppHandle) {
    let Some(auth) = app.try_state::<Arc<AuthService>>() else {
        return;
    };
    let auth = auth.inner().clone();
    let mut was_signed_in = auth.verified_principal_parts().is_some();
    let mut changes = auth.subscribe_session_changes();
    tauri::async_runtime::spawn(async move {
        while changes.changed().await.is_ok() {
            let now_signed_in = auth.verified_principal_parts().is_some();
            if should_wake_on_session_change(
                &mut was_signed_in,
                now_signed_in,
                exec_runtime_metrics::is_enabled(),
            ) {
                WAKE.notify_one();
            }
        }
    });
}

pub(super) fn after_flush(failures: u32, outcome: Flush) -> (u32, bool) {
    match outcome {
        Flush::Retry => (failures.saturating_add(1), true),
        Flush::Settled | Flush::Idle | Flush::SignedOut => (0, false),
    }
}

/// Sleeps until something is recorded, waits out the batch window, then sends.
pub(super) async fn upload_loop(app: AppHandle, paths: Paths) {
    let mut failures = 0u32;
    loop {
        WAKE.notified().await;
        tokio::time::sleep(next_delay_with_jitter(failures, random_unit_f64())).await;
        if !exec_runtime_metrics::is_enabled() {
            failures = 0;
            continue;
        }
        let Ok(install_id) = settings::install_id(&paths) else {
            tracing::warn!(target: "metrics", "install id unavailable during upload");
            continue;
        };
        let outcome = upload::flush(&app, &paths.spool(), &install_id).await;
        let (next_failures, rewake) = after_flush(failures, outcome);
        failures = next_failures;
        if rewake {
            WAKE.notify_one();
        }
    }
}

pub(super) fn next_delay_with_jitter(failures: u32, random_factor: f64) -> Duration {
    let base = BATCH_WINDOW
        .saturating_mul(1u32 << failures.min(10))
        .min(MAX_BACKOFF);
    let scale = 0.75 + 0.25 * random_factor.clamp(0.0, 1.0);
    base.mul_f64(scale)
}

fn random_unit_f64() -> f64 {
    let bits = uuid::Uuid::new_v4().as_u128() as u64;
    (bits as f64) / (u64::MAX as f64)
}
