//! Push-to-talk dictation: hold a key, speak, let go, and the words are typed where you were.
//!
//! Why: this is the system-wide counterpart of talking to Exec. The take lives in `machine`, is
//! driven by `runner`, speaks to the voice host through the bridge, shows itself with `overlay`
//! and reaches other apps only through `insert`.
//! How it fits: `voice_keys` forwards the key gestures here; the bridge reports the host's
//! answer through [`on_result`] and [`on_failed`]; the pill's buttons call [`dictation_action`].

mod auth;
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
use crate::voice_input::protocol::VoiceInputToHost;
use crate::{AppStatus, BridgeSlot};
#[cfg(test)]
pub(crate) use auth::test_harness_app;
use auth::{authorize_action, called_by_pill, reason_of, Sink, NOT_ALLOWED};
use model::{Event, UserAction};
use overlay::{Overlay, View};
#[cfg(target_os = "macos")]
pub(crate) use target::focused_window_title;
pub(crate) use target::secure_input_enabled;
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OnboardingDictationGesture {
    Down,
    Up,
    Abort,
    Cancel,
    Leave,
}

/// The running dictation service, kept as app state.
pub(crate) struct Dictation {
    handle: Sink,
    overlay: Arc<Overlay>,
}

/// Start the worker. Called once, with the voice key source.
pub(crate) fn install(app: &AppHandle, slot: Arc<BridgeSlot>) {
    let overlay = Arc::new(Overlay::default());
    let handle = Sink::Worker(runner::spawn(app.clone(), slot, overlay.clone()));
    app.manage(Dictation { handle, overlay });
}

fn service<R: tauri::Runtime>(app: &AppHandle<R>) -> Option<Sink> {
    app.try_state::<Dictation>()
        .map(|service| service.handle.clone())
}

fn voice_unlocked<R: tauri::Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<Arc<crate::voice_settings::VoiceSettingsState>>()
        .is_some_and(|settings| settings.voice_unlocked())
}

/// Whether a press may start a take right now: voice is unlocked, dictation is on, and voice is idle.
fn may_start(app: &AppHandle) -> bool {
    let enabled = app
        .try_state::<Arc<crate::voice_settings::VoiceSettingsState>>()
        .is_some_and(|s| {
            let p = s.get();
            s.voice_unlocked() && p.enabled && p.dictation
        });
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
            if allowed {
                service.overlay.set_onboarding(false);
                if crate::oss::is_gemini_unconfigured(app) {
                    service.overlay.show_not_configured(app);
                    return;
                }
            }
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
    if !voice_unlocked(app) {
        return;
    }
    if let Some(handle) = service(app) {
        handle.send(Event::Action(UserAction::Copy));
    }
}

/// Whether a dictation pill currently owns the desktop corner window.
pub(crate) fn corner_active(app: &AppHandle) -> bool {
    app.try_state::<Dictation>()
        .is_some_and(|s| s.overlay.corner_active())
}

/// Whether the unconfigured dictation notice needs the full-width companion window.
pub(crate) fn corner_full(app: &AppHandle) -> bool {
    app.try_state::<Dictation>()
        .is_some_and(|s| s.overlay.corner_full())
}

/// Hides the unconfigured dictation notice so it never stacks with the voice one.
pub(crate) fn dismiss_not_configured(app: &AppHandle) {
    if let Some(d) = app.try_state::<Dictation>() {
        if d.overlay.is_not_configured() {
            d.overlay.hide(app);
        }
    }
}

/// Escape, a voice session starting, or anything else that ends a take from outside.
pub(crate) fn cancel(app: &AppHandle) {
    dismiss_not_configured(app);
    cancel_for_runtime(app);
}

pub(crate) fn cancel_for_runtime<R: tauri::Runtime>(app: &AppHandle<R>) {
    if let Some(handle) = service(app) {
        handle.send(Event::Escape);
    }
}

/// Cancel any active take and hide the dictation pill when voice locks.
pub(crate) fn reset(app: &AppHandle) {
    reset_for_runtime(app);
    crate::companion::sync_dictation(app);
}

pub(crate) fn clear_onboarding(app: &AppHandle) {
    if let Some(d) = app
        .try_state::<Dictation>()
        .filter(|d| d.overlay.take_onboarding())
    {
        d.handle.send(Event::Escape);
        d.overlay.hide(app);
    }
}

pub(crate) fn reset_for_runtime<R: tauri::Runtime>(app: &AppHandle<R>) {
    if let Some(d) = app.try_state::<Dictation>() {
        d.overlay.set_onboarding(false);
        d.handle.send(Event::Escape);
        d.overlay.hide_runtime(app);
    }
}

/// Onboarding dictation step gestures from the Console window.
pub(crate) fn on_onboarding_gesture<R: tauri::Runtime>(
    app: &AppHandle<R>,
    gesture: OnboardingDictationGesture,
) -> bool {
    let Some(service) = app.try_state::<Dictation>() else {
        return !matches!(gesture, OnboardingDictationGesture::Down);
    };
    match gesture {
        OnboardingDictationGesture::Down => {
            let voice_idle = app
                .try_state::<Arc<AppStatus>>()
                .is_none_or(|status| voice_is_idle(&status));
            service.overlay.set_onboarding(true);
            service.handle.send(Event::KeyDown {
                take: uuid::Uuid::new_v4().to_string(),
                allowed: voice_idle,
            });
        }
        OnboardingDictationGesture::Up => service.handle.send(Event::KeyUp),
        OnboardingDictationGesture::Abort => service.handle.send(Event::Abort),
        OnboardingDictationGesture::Cancel => service.handle.send(Event::Escape),
        OnboardingDictationGesture::Leave => {
            service.overlay.set_onboarding(false);
            service.handle.send(Event::Escape);
            service.overlay.hide_runtime(app);
        }
    }
    true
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

/// Pill or Console sidebar. What to draw now, for a page that opened after the last change.
#[tauri::command(rename_all = "snake_case")]
pub fn dictation_view(webview: Webview, service: State<'_, Dictation>) -> Result<View, String> {
    called_by_pill(&webview)?;
    if crate::ui_webview::is_console(&webview) {
        return Ok(service.overlay.current_for_console());
    }
    Ok(service.overlay.current())
}

#[tauri::command(rename_all = "snake_case")]
pub fn dictation_action(
    webview: Webview,
    service: State<'_, Dictation>,
    action: String,
) -> Result<(), String> {
    called_by_pill(&webview)?;
    let app = webview.app_handle();
    if action == "open_settings" {
        let oss_mode = app
            .try_state::<Arc<crate::oss::OssState>>()
            .map_or_else(crate::oss::is_oss_mode, |oss| oss.is_oss_mode());
        if !oss_mode {
            return Err(NOT_ALLOWED.into());
        }
        reset(app);
        crate::show_exec_console_window(app, None, true);
        // The one navigation request. A second `console:navigate` would run the Console's leave
        // guard and history push twice for a single click.
        let _ = tauri::Emitter::emit_to(
            app,
            "console",
            crate::oss::EV_OSS_OPEN_SETTINGS,
            serde_json::json!({ "section": "general" }),
        );
        return Ok(());
    }
    // The unconfigured notice has no take behind it, so its buttons act on the overlay directly.
    if matches!(action.as_str(), "hold" | "release") {
        service.overlay.hold_not_configured(app, action == "hold");
        return Ok(());
    }
    if action == "dismiss" && service.overlay.is_not_configured() {
        service.overlay.hide(app);
        return Ok(());
    }
    let voice_idle = app
        .try_state::<Arc<AppStatus>>()
        .is_none_or(|s| voice_is_idle(&s));
    let action = authorize_action(
        action.as_str(),
        crate::ui_webview::is_console(&webview),
        service.overlay.is_onboarding(),
        voice_unlocked(app),
        voice_idle,
    )?;
    if action == UserAction::Dismiss && service.overlay.is_not_configured() {
        service.overlay.hide(app);
    }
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
        .is_none_or(|s| s.state == SessionState::Idle)
}
