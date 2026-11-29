//! Push-to-talk dictation: hold a key, speak, let go, and the words are typed where you were.
//!
//! Why: this is the system-wide counterpart of talking to Exec. The take lives in `machine`, is
//! driven by `runner`, speaks to the voice host through the bridge, shows itself with `overlay`
//! and reaches other apps only through `insert`.
//! How it fits: `voice_keys` forwards the key gestures here; the bridge reports the host's
//! answer through [`on_result`] and [`on_failed`]; the pill's buttons call [`dictation_action`].

mod copy_job;
mod insert;
mod machine;
mod model;
mod overlay;
mod pasteboard;
mod runner;
mod target;

use std::sync::Arc;

use tauri::{AppHandle, Manager, State, Webview};

use crate::hotkey::Gesture;
use crate::state::SessionState;
use crate::voice_input::protocol::{DictationFailure, VoiceInputToHost};
use crate::{AppStatus, BridgeSlot};
use model::{Event, Reason, UserAction};
use overlay::{Overlay, View};

const NOT_ALLOWED: &str = "That is not available here.";

/// The running dictation service, kept as app state.
pub(crate) struct Dictation {
    handle: runner::Handle,
    overlay: Arc<Overlay>,
}

/// Start the worker. Called once, with the voice key source.
pub(crate) fn install(app: &AppHandle, slot: Arc<BridgeSlot>) {
    let overlay = Arc::new(Overlay::default());
    let handle = runner::spawn(app.clone(), slot, overlay.clone());
    app.manage(Dictation { handle, overlay });
}

fn service(app: &AppHandle) -> Option<runner::Handle> {
    app.try_state::<Dictation>()
        .map(|service| service.handle.clone())
}

/// Whether a press may start a take right now: dictation is on and no spoken session has the mic.
fn may_start(app: &AppHandle) -> bool {
    let enabled = app
        .try_state::<Arc<crate::voice_settings::VoiceSettingsState>>()
        .is_some_and(|settings| settings.get().dictation);
    let voice_idle = app
        .try_state::<Arc<AppStatus>>()
        .is_some_and(|status| voice_is_idle(&status));
    enabled && voice_idle
}

/// A dictation key gesture from the keyboard tap. Safe from an OS callback: it never blocks.
pub(crate) fn on_gesture(app: &AppHandle, gesture: Gesture) {
    let Some(service) = app.try_state::<Dictation>() else {
        return;
    };
    let event = match gesture {
        Gesture::DictateDown => {
            let allowed = may_start(app);
            Event::KeyDown {
                take: uuid::Uuid::new_v4().to_string(),
                allowed,
            }
        }
        Gesture::DictateUp => Event::KeyUp,
        Gesture::DictateAbort => Event::Abort,
        _ => return,
    };
    service.handle.send(event);
}

/// Native menu action. The worker rechecks that text is still kept before copying.
pub(crate) fn copy_last(app: &AppHandle) {
    if let Some(handle) = service(app) {
        handle.send(Event::Action(UserAction::Copy));
    }
}

/// Escape, a voice session starting, or anything else that ends a take from outside.
pub(crate) fn cancel(app: &AppHandle) {
    if let Some(handle) = service(app) {
        handle.send(Event::Escape);
    }
}

/// What the voice host says about a take: its final text, or why it could not finish.
pub(crate) fn on_host_message(app: &AppHandle, message: VoiceInputToHost) {
    let event = match message {
        VoiceInputToHost::DictationResultMessage(m) => Event::Result {
            take: m.take_id,
            text: m.text,
        },
        VoiceInputToHost::DictationFailedMessage(m) => Event::Failed {
            take: m.take_id,
            reason: reason_of(m.reason),
        },
        _ => return,
    };
    if let Some(handle) = service(app) {
        handle.send(event);
    }
}

fn reason_of(reason: DictationFailure) -> Reason {
    match reason {
        DictationFailure::Mic => Reason::Mic,
        DictationFailure::Auth => Reason::Auth,
        DictationFailure::Offline => Reason::Offline,
        DictationFailure::Timeout => Reason::Timeout,
        DictationFailure::Upstream => Reason::Upstream,
    }
}

fn called_by_pill(webview: &Webview) -> Result<(), String> {
    if webview.label() == crate::companion::COMPANION_LABEL
        && crate::ui_webview::is_primary(webview)
        || crate::ui_webview::is_console(webview)
    {
        Ok(())
    } else {
        Err(NOT_ALLOWED.into())
    }
}

/// Pill or Console sidebar. What to draw now, for a page that opened after the last change.
#[tauri::command(rename_all = "snake_case")]
pub fn dictation_view(webview: Webview, service: State<'_, Dictation>) -> Result<View, String> {
    called_by_pill(&webview)?;
    if crate::ui_webview::is_console(&webview) {
        return Ok(service.overlay.current_for_console());
    }
    Ok(service.overlay.current())
}

/// Pill or Console sidebar. A button: `copy`, `dismiss` or `retry`.
#[tauri::command(rename_all = "snake_case")]
pub fn dictation_action(
    webview: Webview,
    service: State<'_, Dictation>,
    action: String,
) -> Result<(), String> {
    called_by_pill(&webview)?;
    let action = match action.as_str() {
        "copy" => UserAction::Copy,
        "dismiss" => UserAction::Dismiss,
        "retry" => UserAction::Retry,
        _ => return Err(NOT_ALLOWED.into()),
    };
    service.handle.send(Event::Action(action));
    Ok(())
}

/// No spoken session holds the microphone. Before the host has said anything, it is idle.
fn voice_is_idle(status: &AppStatus) -> bool {
    status
        .snapshot
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .as_ref()
        .is_none_or(|snapshot| snapshot.state == SessionState::Idle)
}
