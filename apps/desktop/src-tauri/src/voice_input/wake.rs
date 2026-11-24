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
        bridge.set_wake_listening(should_listen(&preferences, microphone_granted));
    }
    blocked
}

/// `apply` for callers that have the app, which also tells the Console when it is blocked.
pub(crate) fn sync_listening(app: &AppHandle, microphone_granted: bool) {
    let (Some(settings), Some(slot)) = (
        app.try_state::<Arc<VoiceSettingsState>>(),
        app.try_state::<Arc<BridgeSlot>>(),
    ) else {
        return;
    };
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

pub(super) fn on_detected(app: &AppHandle) {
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
mod tests {
    use super::*;
    use crate::voice_input::protocol::decode_voice_input_line;
    use crate::voice_input::protocol::VoiceInputToHost;

    #[test]
    fn every_status_has_the_name_the_console_expects() {
        let line = |state: &str| format!(r#"{{"t":"wake_status","state":"{state}"}}"#);
        for name in [
            "unsupported",
            "off",
            "preparing",
            "listening",
            "unavailable",
        ] {
            let VoiceInputToHost::WakeStatusMessage(message) =
                decode_voice_input_line(&line(name)).unwrap()
            else {
                panic!("not a wake status");
            };
            assert_eq!(status_name(&message.state), name);
        }
    }

    #[test]
    fn an_unknown_status_or_a_wake_with_extra_fields_is_not_misread() {
        assert!(decode_voice_input_line(r#"{"t":"wake_status","state":"loud"}"#).is_err());
        assert!(matches!(
            decode_voice_input_line(r#"{"t":"wake_detected"}"#).unwrap(),
            VoiceInputToHost::WakeDetectedMessage(_)
        ));
    }

    #[test]
    fn it_listens_only_when_wanted_voice_is_on_and_the_microphone_is_granted() {
        let prefs = |enabled, wake_word| VoicePreferences {
            enabled,
            wake_word,
            ..Default::default()
        };
        assert!(should_listen(&prefs(true, true), true));
        // Wrong outcome: a "listening" setting on a microphone that only delivers silence.
        assert!(!should_listen(&prefs(true, true), false));
        assert!(!should_listen(&prefs(true, false), true));
        assert!(!should_listen(&prefs(false, true), true));
    }

    fn state_with(wake_word: bool) -> VoiceSettingsState {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let root = std::env::temp_dir().join(format!(
            "exec-wake-apply-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let state = VoiceSettingsState::open(&root);
        state
            .set(VoicePreferences {
                wake_word,
                ..Default::default()
            })
            .unwrap();
        state
    }

    #[test]
    fn wanting_it_without_the_microphone_is_recorded_as_blocked_not_as_listening() {
        let slot = BridgeSlot::new();
        let state = state_with(true);
        assert!(!apply(&state, &slot, true), "granted: nothing blocks it");
        assert_eq!(
            state.wake_status(),
            None,
            "the host, not this file, reports listening"
        );
        assert!(apply(&state, &slot, false));
        assert_eq!(state.wake_status(), Some(NEEDS_MICROPHONE));
    }

    #[test]
    fn turning_it_off_clears_a_blocked_status_even_with_no_host() {
        let slot = BridgeSlot::new();
        let state = state_with(true);
        apply(&state, &slot, false);
        assert_eq!(state.wake_status(), Some(NEEDS_MICROPHONE));
        state
            .set(VoicePreferences {
                wake_word: false,
                ..Default::default()
            })
            .unwrap();
        apply(&state, &slot, false);
        assert_eq!(state.wake_status(), Some("off"));
    }

    #[test]
    fn not_wanting_it_is_never_reported_as_blocked() {
        let state = state_with(false);
        assert!(!apply(&state, &BridgeSlot::new(), false));
        assert_eq!(state.wake_status(), None);
    }

    #[test]
    fn a_dead_host_stops_what_was_listening_and_changes_nothing_else() {
        assert_eq!(after_host_gone(Some("listening")), Some("unavailable"));
        assert_eq!(after_host_gone(Some("preparing")), Some("unavailable"));
        for kept in [Some("unsupported"), Some("off"), Some("unavailable"), None] {
            assert_eq!(after_host_gone(kept), None);
        }
    }

    #[test]
    fn the_status_event_carries_only_its_name() {
        let (event, payload) = status_event("listening");
        assert_eq!(event, "voice:wake_status");
        assert_eq!(payload, json!({ "state": "listening" }));
    }
}
