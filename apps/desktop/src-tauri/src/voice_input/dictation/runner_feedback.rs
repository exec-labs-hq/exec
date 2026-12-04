//! Toast notifications and metric recording for dictation takes.

use tauri::AppHandle;

use super::super::model::{Delivery, EndReason, Reason};
use crate::ipc::{self, ErrorEvent};

/// The `fix_deeplink` that sends the person to the API key settings.
pub(crate) const OPENROUTER_KEY_DEEPLINK: &str = "openrouter-key";

fn error_toast(app: &AppHandle, kind: &str, message: &str, fix_deeplink: Option<&str>) {
    ipc::emit_all(
        app,
        ipc::EV_ERROR,
        ErrorEvent {
            kind: kind.into(),
            message: message.into(),
            fix_deeplink: fix_deeplink.map(Into::into),
            transient: true,
        },
    );
}

pub(super) fn feedback_event(reason: Reason) -> ErrorEvent {
    let (message, fix_deeplink) = match reason {
        Reason::Mic => (
            "Exec couldn't use your microphone. Check it in Settings, then try again.",
            Some("perms"),
        ),
        Reason::Auth => ("Sign in to Exec to use dictation.", None),
        Reason::Key => (
            "Your API key was not accepted. Check it in Settings, then try again.",
            Some(OPENROUTER_KEY_DEEPLINK),
        ),
        Reason::Offline => (
            "You're offline. Dictation works again once you're connected.",
            None,
        ),
        Reason::Timeout => ("Dictation took too long. Try again.", None),
        Reason::Upstream => ("Dictation didn't work that time. Try again.", None),
    };
    ErrorEvent {
        kind: "dictation_failed".into(),
        message: message.into(),
        fix_deeplink: fix_deeplink.map(Into::into),
        transient: true,
    }
}

pub(super) fn notify(app: &AppHandle, reason: Reason) {
    tracing::warn!(target: "dictation", code = ?reason, "dictation failure shown");
    let event = feedback_event(reason);
    error_toast(
        app,
        &event.kind,
        &event.message,
        event.fix_deeplink.as_deref(),
    );
}

pub(super) fn notify_copy_failed(app: &AppHandle) {
    error_toast(
        app,
        "dictation_copy_failed",
        "Exec couldn't copy that. Try again.",
        None,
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mic_dictation_failure_attaches_perms_deeplink_while_other_reasons_do_not() {
        assert_eq!(
            feedback_event(Reason::Mic).fix_deeplink.as_deref(),
            Some("perms")
        );
        assert_eq!(
            feedback_event(Reason::Key).fix_deeplink.as_deref(),
            Some(OPENROUTER_KEY_DEEPLINK)
        );
        for reason in [
            Reason::Auth,
            Reason::Offline,
            Reason::Timeout,
            Reason::Upstream,
        ] {
            assert_eq!(feedback_event(reason).fix_deeplink, None);
        }
    }
}
