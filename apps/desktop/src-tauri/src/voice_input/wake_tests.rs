use std::sync::atomic::{AtomicUsize, Ordering};

use tauri::test::{mock_builder, mock_context, noop_assets};
use tauri::{Listener, WebviewWindowBuilder};

use super::*;
use crate::voice_input::protocol::{decode_voice_input_line, VoiceInputToHost};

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

fn temp_root() -> std::path::PathBuf {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let root = std::env::temp_dir().join(format!(
        "exec-wake-apply-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    root
}

fn state_with(wake_word: bool) -> VoiceSettingsState {
    let state = VoiceSettingsState::open(&temp_root());
    state
        .set(VoicePreferences {
            wake_word,
            ..Default::default()
        })
        .unwrap();
    state
}

/// With "Hey Exec" on, a phrase heard before the Console unlocks voice or while onboarding holds
/// voice must never reach the Console, and missing settings state must fail closed.
#[test]
fn a_wake_phrase_heard_while_onboarding_holds_voice_never_reaches_the_console() {
    assert!(
        !detection_admitted(None),
        "missing VoiceSettingsState must fail closed"
    );
    let state = state_with(true);
    assert!(
        state.get().wake_listening(),
        "the person has the wake phrase on"
    );
    assert!(
        !detection_admitted(Some(&state)),
        "starts locked at boot before the Console unlocks voice"
    );
    state.set_keys_paused(false);
    assert!(
        detection_admitted(Some(&state)),
        "once unlocked, a wake phrase starts a call"
    );
    state.set_keys_paused(true);
    assert!(
        !detection_admitted(Some(&state)),
        "held: the phrase is not a request"
    );
    state.set_keys_paused(false);
    assert!(detection_admitted(Some(&state)), "released: it works again");
}

#[test]
fn on_detected_emits_voice_wake_only_when_settings_exist_and_voice_is_unlocked() {
    let app = mock_builder().build(mock_context(noop_assets())).unwrap();
    let console = WebviewWindowBuilder::new(&app, "console", Default::default())
        .build()
        .unwrap();
    let wakes = Arc::new(AtomicUsize::new(0));
    let seen = Arc::clone(&wakes);
    let listener = console.listen(EV_VOICE_WAKE, move |_| {
        seen.fetch_add(1, Ordering::SeqCst);
    });

    super::on_detected(app.handle());
    assert_eq!(
        wakes.load(Ordering::SeqCst),
        0,
        "missing VoiceSettingsState must not emit voice:wake"
    );

    let state = Arc::new(VoiceSettingsState::open(&temp_root()));
    app.manage(Arc::clone(&state));
    super::on_detected(app.handle());
    assert_eq!(
        wakes.load(Ordering::SeqCst),
        0,
        "fresh boot-locked VoiceSettingsState must not emit voice:wake"
    );

    state.set_keys_paused(false);
    super::on_detected(app.handle());
    assert_eq!(
        wakes.load(Ordering::SeqCst),
        1,
        "unlocked VoiceSettingsState must emit voice:wake to console"
    );

    console.unlisten(listener);
}

#[test]
fn host_listening_stays_off_while_voice_is_locked_even_when_enabled_and_granted() {
    let state = state_with(true);
    assert!(
        !host_should_listen(&state, true),
        "boot-locked state must not start host wake listening"
    );
    state.apply_voice_lease(false, Some(1));
    assert!(
        host_should_listen(&state, true),
        "unlocked state with wake_word and mic grant starts listening"
    );
    assert!(!host_should_listen(&state, false));
    state.reset_voice_lock();
    assert!(!host_should_listen(&state, true));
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
