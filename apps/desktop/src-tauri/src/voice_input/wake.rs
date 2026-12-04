//! The wake phrase as the Console sees it: whether it is being listened for, and when it was heard.
//!
//! Why: the phrase is spotted inside the audio engine, so the native shell only relays two facts.
//! `wake_status` is also kept in the voice settings state, so a Settings page opened later still
//! knows what is happening instead of waiting for the next change.
//! How it fits: Voice Input Host message -> bridge reader -> here -> `voice:wake` and
//! `voice:wake_status` events to the Console, which chooses the bot and starts hands-free.

use std::sync::Arc;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use crate::ipc::{EV_VOICE_WAKE, EV_VOICE_WAKE_STATUS};
use crate::permissions;
use crate::voice_input::protocol::WakeStatus;
use crate::voice_settings::{VoicePreferences, VoiceSettingsState};
use crate::BridgeSlot;

/// The wire name of a status. Exhaustive on purpose: a state added to the contract fails to
/// compile here instead of reaching the Console unnamed.
pub(super) fn status_name(state: &WakeStatus) -> &'static str {
    match state {
        WakeStatus::Unsupported => "unsupported",
        WakeStatus::Off => "off",
        WakeStatus::Preparing => "preparing",
        WakeStatus::Listening => "listening",
        WakeStatus::Unavailable => "unavailable",
    }
}

pub(super) fn status_event(name: &'static str) -> (&'static str, Value) {
    (EV_VOICE_WAKE_STATUS, json!({ "state": name }))
}

pub(super) fn on_status(app: &AppHandle, state: &WakeStatus) {
    publish(app, status_name(state));
}

/// Whether the host should listen: the person wants it, voice is on, and the microphone is
/// granted. Without the grant the engine would open a microphone that only delivers silence while
/// Settings claimed to be listening, so it is never asked to.
pub fn should_listen(preferences: &VoicePreferences, microphone_granted: bool) -> bool {
    preferences.wake_listening() && microphone_granted
}

/// What Settings shows when the person wants it but the microphone is not granted. Decided here,
/// not by the host: the host is never asked to open a microphone it may not use.
pub const NEEDS_MICROPHONE: &str = "needs_microphone";

/// Whether the microphone is granted, read off the async runtime like every voice admission.
pub(crate) async fn microphone_granted() -> bool {
    tauri::async_runtime::spawn_blocking(permissions::microphone_state)
        .await
        .is_ok_and(|state| state == permissions::PermissionState::Granted)
}

/// Tell the running voice host whether to listen, and record why when it is not allowed to. Returns
/// true when listening is wanted but blocked on the microphone. Safe at any time: with no host
/// there is nothing to tell, and a new host is told as it starts.
pub(super) fn host_should_listen(settings: &VoiceSettingsState, microphone_granted: bool) -> bool {
    settings.voice_unlocked() && should_listen(&settings.get(), microphone_granted)
}

pub(crate) fn apply(
    settings: &VoiceSettingsState,
    slot: &BridgeSlot,
    microphone_granted: bool,
) -> bool {
    let preferences = settings.get();
    let blocked = preferences.wake_listening() && !microphone_granted;
    if blocked {
        settings.set_wake_status(Some(NEEDS_MICROPHONE));
    } else if !preferences.wake_listening() && settings.wake_status() == Some(NEEDS_MICROPHONE) {
        // Turned off while blocked: the block no longer applies, even with no host to say so.
        settings.set_wake_status(Some("off"));
    }
    if let Some(bridge) = slot.get("set_wake_listening") {
        bridge.set_wake_listening(host_should_listen(settings, microphone_granted));
    }
    blocked
}

/// `apply` for callers that have the app, which also tells the Console when it is blocked.
pub(crate) fn sync_listening<R: tauri::Runtime>(app: &AppHandle<R>, microphone_granted: bool) {
    let (Some(settings), Some(slot)) = (
        app.try_state::<Arc<VoiceSettingsState>>(),
        app.try_state::<Arc<BridgeSlot>>(),
    ) else {
        return;
    };
    if crate::oss::is_gemini_unconfigured(app) {
        if let Some(bridge) = slot.get("set_wake_listening") {
            bridge.set_wake_listening(false);
        }
        return;
    }
    let was_blocked = settings.wake_status() == Some(NEEDS_MICROPHONE);
    if apply(&settings, &slot, microphone_granted) {
        let (event, payload) = status_event(NEEDS_MICROPHONE);
        let _ = app.emit_to("console", event, payload);
    } else if was_blocked && settings.wake_status() == Some("off") {
        let (event, payload) = status_event("off");
        let _ = app.emit_to("console", event, payload);
    }
}

pub(crate) async fn sync_on_host_ready(app: &AppHandle) {
    sync_listening(app, microphone_granted().await);
}

/// The microphone grant changed, which can start or stop listening without any setting changing.
pub(crate) fn microphone_changed(app: &AppHandle, state: permissions::PermissionState) {
    sync_listening(app, state == permissions::PermissionState::Granted);
}

/// The status after the host is gone, and with it the engine and its microphone: anything that was
/// listening or getting ready is not any more. What was never on or never possible stays as it was,
/// so a build without the model does not start offering the setting because its host stopped.
pub(super) fn after_host_gone(current: Option<&str>) -> Option<&'static str> {
    match current {
        Some("listening" | "preparing") => Some("unavailable"),
        _ => None,
    }
}

/// A restarted host reports its own status again.
pub(super) fn on_host_gone(app: &AppHandle) {
    let current = app
        .try_state::<Arc<VoiceSettingsState>>()
        .and_then(|settings| settings.wake_status());
    if let Some(name) = after_host_gone(current) {
        publish(app, name);
    }
}

/// Whether a heard wake phrase may reach the Console. While the app holds voice (first-run
/// onboarding) it may not: the Console would start a hands-free call, and its pill, for a phrase
/// said while the person is only being shown how voice works.
pub(super) fn detection_admitted(settings: Option<&VoiceSettingsState>) -> bool {
    settings.is_some_and(VoiceSettingsState::voice_unlocked)
}

pub(super) fn on_detected<R: tauri::Runtime>(app: &AppHandle<R>) {
    let settings = app.try_state::<Arc<VoiceSettingsState>>();
    if !detection_admitted(settings.as_deref().map(|held| &**held)) {
        tracing::debug!(target: "voice-input", "wake phrase ignored while voice is held");
        return;
    }
    let _ = app.emit_to("console", EV_VOICE_WAKE, ());
}

fn publish(app: &AppHandle, name: &'static str) {
    if let Some(settings) = app.try_state::<Arc<VoiceSettingsState>>() {
        settings.set_wake_status(Some(name));
    }
    let (event, payload) = status_event(name);
    let _ = app.emit_to("console", event, payload);
}

#[cfg(test)]
#[path = "wake_tests.rs"]
mod tests;
