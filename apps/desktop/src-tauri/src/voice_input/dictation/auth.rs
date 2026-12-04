use tauri::Webview;

use super::model::{Event, Reason, UserAction};
use super::runner;
use crate::voice_input::protocol::DictationFailure;

pub(super) const NOT_ALLOWED: &str = "That is not available here.";

#[derive(Clone)]
pub(super) enum Sink {
    Worker(runner::Handle),
    #[cfg(test)]
    Probe(std::sync::mpsc::SyncSender<Event>),
}

impl Sink {
    pub(super) fn send(&self, event: Event) {
        match self {
            Self::Worker(handle) => handle.send(event),
            #[cfg(test)]
            Self::Probe(tx) => drop(tx.send(event)),
        }
    }
}

pub(super) fn reason_of(reason: DictationFailure) -> Reason {
    match reason {
        DictationFailure::Mic => Reason::Mic,
        DictationFailure::Auth => Reason::Auth,
        DictationFailure::Key => Reason::Key,
        DictationFailure::Offline => Reason::Offline,
        DictationFailure::Timeout => Reason::Timeout,
        DictationFailure::Upstream => Reason::Upstream,
    }
}

pub(super) fn called_by_pill(webview: &Webview) -> Result<(), String> {
    if webview.label() == crate::companion::COMPANION_LABEL
        && crate::ui_webview::is_primary(webview)
        || crate::ui_webview::is_console(webview)
    {
        Ok(())
    } else {
        Err(NOT_ALLOWED.into())
    }
}

/// Pill or Console sidebar. A button: `copy`, `dismiss` or `retry`.
pub(super) fn authorize_action(
    raw: &str,
    is_console: bool,
    is_onboarding: bool,
    unlocked: bool,
    voice_idle: bool,
) -> Result<UserAction, &'static str> {
    let action = match raw {
        "copy" => UserAction::Copy,
        "dismiss" => UserAction::Dismiss,
        "retry" => UserAction::Retry,
        _ => return Err(NOT_ALLOWED),
    };
    let onboarding_retry = action == UserAction::Retry && is_console && is_onboarding;
    if matches!(action, UserAction::Copy | UserAction::Retry) && !onboarding_retry && !unlocked {
        return Err(NOT_ALLOWED);
    }
    if action == UserAction::Retry && !voice_idle {
        return Err(NOT_ALLOWED);
    }
    Ok(action)
}

#[cfg(test)]
pub(crate) fn test_harness_app() -> (
    tauri::App<tauri::test::MockRuntime>,
    std::sync::mpsc::Receiver<Event>,
) {
    use tauri::Manager;
    let app = tauri::test::mock_app();
    let (tx, rx) = std::sync::mpsc::sync_channel(16);
    app.manage(super::Dictation {
        handle: Sink::Probe(tx),
        overlay: std::sync::Arc::new(super::overlay::Overlay::default()),
    });
    (app, rx)
}
