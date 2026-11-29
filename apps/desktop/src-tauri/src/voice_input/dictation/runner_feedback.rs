//! Toast notifications and metric recording for dictation takes.

use tauri::AppHandle;

use super::super::model::{Delivery, EndReason, Reason};
use crate::ipc::{self, ErrorEvent};

fn error_toast(app: &AppHandle, kind: &str, message: &str) {
    ipc::emit_all(
        app,
        ipc::EV_ERROR,
        ErrorEvent {
            kind: kind.into(),
            message: message.into(),
            fix_deeplink: None,
            transient: true,
        },
    );
}

pub(super) fn notify(app: &AppHandle, reason: Reason) {
    let message = match reason {
        Reason::Mic => "Exec couldn't use your microphone. Check it in Settings, then try again.",
        Reason::Auth => "Sign in to Exec to use dictation.",
        Reason::Offline => "You're offline. Dictation works again once you're connected.",
        Reason::Timeout => "Dictation took too long. Try again.",
        Reason::Upstream => "Dictation didn't work that time. Try again.",
    };
    error_toast(app, "dictation_failed", message);
}

pub(super) fn notify_copy_failed(app: &AppHandle) {
    error_toast(
        app,
        "dictation_copy_failed",
        "Exec couldn't copy that. Try again.",
    );
}

pub(super) fn record_ended(reason: EndReason) {
    let label = match reason {
        EndReason::Released => "released",
        EndReason::Cap => "cap",
        EndReason::Escape => "escape",
        EndReason::Error => "error",
    };
    exec_runtime_metrics::inc(
        exec_runtime_metrics::DICTATION_ENDED_TOTAL,
        &[("reason", label)],
    );
}

pub(super) fn record_delivery(outcome: Delivery) {
    let label = match outcome {
        Delivery::Inserted => "inserted",
        Delivery::NoTarget => "kept",
        Delivery::Failed => "failed",
    };
    exec_runtime_metrics::inc(
        exec_runtime_metrics::DICTATION_DELIVERY_TOTAL,
        &[("outcome", label)],
    );
}
