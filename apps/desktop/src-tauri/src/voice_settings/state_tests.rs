use super::*;
use crate::hotkey::TalkKeys;

fn data_root(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("exec-voice-state-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn a_first_run_has_safe_defaults_and_the_default_hotkey() {
    let state = VoiceSettingsState::open(&data_root("first-run"));
    assert_eq!(state.get(), VoicePreferences::default());
    assert!(state.get().enabled);
    assert_eq!(state.hotkey().keys(), TalkKeys::LeftOption);
}

#[test]
fn voice_starts_locked_at_boot_until_console_unlocks_it() {
    let state = VoiceSettingsState::open(&data_root("boot-locked"));
    assert!(state.keys_paused(), "voice must start locked at boot");
    state.set_keys_paused(false);
    assert!(!state.keys_paused(), "Console unlock clears the boot lock");
}

#[test]
fn set_saves_applies_the_hotkey_and_survives_a_relaunch() {
    let root = data_root("persist");
    let state = VoiceSettingsState::open(&root);
    let hotkey = state.hotkey();
    let next = VoicePreferences {
        enabled: false,
        talk_keys: TalkKeys::RightOption,
        screen_tool: crate::screen::ink::ScreenTool::Area,
        voice: Some("Puck".into()),
        spoken_replies: false,
        wake_word: true,
        dictation: false,
        dictate_key: crate::hotkey::DictateKey::RightControl,
        dictation_language: Some("hi".into()),
        dictation_sounds: false,
    };
    assert_eq!(state.set(next.clone()).unwrap(), next);
    // The handle the tap thread already holds sees the change at once.
    assert_eq!(hotkey.keys(), TalkKeys::RightOption);
    assert_eq!(state.screen_tool(), crate::screen::ink::ScreenTool::Area);
    // A relaunch reads the same values back, hotkey included.
    let relaunched = VoiceSettingsState::open(&root);
    assert_eq!(relaunched.get(), next);
    assert_eq!(relaunched.hotkey().keys(), TalkKeys::RightOption);
}

#[test]
fn an_invalid_value_is_refused_and_changes_nothing() {
    let root = data_root("invalid");
    let state = VoiceSettingsState::open(&root);
    let bad = VoicePreferences {
        voice: Some("nonexistent".into()),
        talk_keys: TalkKeys::RightOption,
        ..Default::default()
    };
    let error = state.set(bad).unwrap_err();
    assert_eq!(error.code, "invalid_arguments");
    assert_eq!(state.get(), VoicePreferences::default());
    assert_eq!(state.hotkey().keys(), TalkKeys::LeftOption);
    assert!(
        !root.join(FILE_NAME).exists(),
        "a refused value must not be saved"
    );
}

#[test]
fn a_failed_write_leaves_the_running_settings_untouched() {
    let root = data_root("unwritable");
    let state = VoiceSettingsState::open(&root);
    // A directory where the file belongs makes the replace step fail.
    std::fs::create_dir_all(root.join(FILE_NAME)).unwrap();
    let next = VoicePreferences {
        talk_keys: TalkKeys::RightOption,
        ..Default::default()
    };
    let error = state.set(next).unwrap_err();
    assert_eq!(error.code, "storage_unavailable");
    assert!(error.retryable);
    assert_eq!(state.hotkey().keys(), TalkKeys::LeftOption);
    assert_eq!(state.get(), VoicePreferences::default());
}

#[test]
fn the_view_carries_every_offered_voice_and_the_wire_names_the_page_reads() {
    let wire = serde_json::to_value(view(VoicePreferences::default(), None)).unwrap();
    let mut keys: Vec<&str> = wire
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(keys, ["active", "preferences", "voices", "wakeStatus"]);
    assert_eq!(wire["voices"].as_array().unwrap().len(), VOICES.len());
    assert_eq!(wire["voices"][0], "Puck");
}

/// Flag bits as macOS reports them for the keys this test presses.
const LOPT: (i64, u64) = (58, 0x0008_0000 | 0x20);
const ROPT: (i64, u64) = (61, 0x0008_0000 | 0x40);

/// The promise of the Shortcuts setting: save a different key on the Voice page and that key
/// talks on the very next event, with no restart. Mirrors the tap, which re-reads the shared
/// config before every key event (`hotkey/fn_key.rs`).
#[test]
fn a_saved_shortcut_changes_which_physical_keys_talk_on_the_next_event() {
    use crate::hotkey::chord::{Chord, Gesture};

    let state = VoiceSettingsState::open(&data_root("flow"));
    let config = state.hotkey();
    let mut chord = Chord::default();
    // `held` is every key down after this event, as the OS reports it.
    let mut event = |key: (i64, u64), held: &[(i64, u64)]| {
        chord.reconfigure(config.keys());
        chord.on_flags(key.0, held.iter().fold(0, |flags, (_, bits)| flags | bits))
    };

    assert_eq!(
        event(LOPT, &[LOPT]),
        Some(Gesture::PushToTalkDown),
        "Left Option talks by default"
    );
    assert_eq!(event(LOPT, &[]), Some(Gesture::PushToTalkUp));
    assert_eq!(event(ROPT, &[ROPT]), None, "the right Option does not");
    assert_eq!(event(ROPT, &[]), None);

    let chosen = VoicePreferences {
        talk_keys: TalkKeys::RightOption,
        ..state.get()
    };
    state.set(chosen).unwrap();

    assert_eq!(event(LOPT, &[LOPT]), None, "the old key no longer talks");
    assert_eq!(event(LOPT, &[]), None);
    assert_eq!(
        event(ROPT, &[ROPT]),
        Some(Gesture::PushToTalkDown),
        "the saved key talks at once"
    );
    assert_eq!(event(ROPT, &[]), Some(Gesture::PushToTalkUp));
}

#[test]
fn the_wake_word_is_off_until_chosen_and_listens_only_while_voice_is_on() {
    assert!(!VoicePreferences::default().wake_word);
    let on = |enabled, wake_word| VoicePreferences {
        enabled,
        wake_word,
        ..Default::default()
    };
    assert!(on(true, true).wake_listening());
    assert!(!on(true, false).wake_listening());
    // Wrong outcome: a hot microphone for a voice feature the person turned off.
    assert!(!on(false, true).wake_listening());
}

#[test]
fn what_the_voice_host_said_about_the_wake_phrase_reaches_the_page() {
    let state = VoiceSettingsState::open(&data_root("wake-status"));
    assert_eq!(
        state.wake_status(),
        None,
        "nothing is known before the host speaks"
    );
    state.set_wake_status(Some("listening"));
    assert_eq!(state.wake_status(), Some("listening"));
    let wire = serde_json::to_value(view(state.get(), state.wake_status())).unwrap();
    assert_eq!(wire["wakeStatus"], "listening");
    assert_eq!(wire["preferences"]["wakeWord"], false);
}

#[test]
fn a_malformed_dictation_language_is_refused() {
    let state = VoiceSettingsState::open(&data_root("language"));
    let bad = VoicePreferences {
        dictation_language: Some("hi; drop".into()),
        ..Default::default()
    };
    assert_eq!(state.set(bad).unwrap_err().code, "invalid_arguments");
    assert_eq!(state.get().dictation_language, None);
}

#[test]
fn turning_dictation_on_or_off_reaches_the_key_tap_at_once() {
    let state = VoiceSettingsState::open(&data_root("dictate-switch"));
    let hotkey = state.hotkey();
    assert!(hotkey.dictate().is_some(), "on by default");
    state
        .set(VoicePreferences {
            dictation: false,
            ..Default::default()
        })
        .unwrap();
    assert!(hotkey.dictate().is_none());
}

#[test]
fn disabling_dictation_or_voice_cancels_sticky_failed_or_expired_dictation() {
    for disabled in [
        VoicePreferences {
            dictation: false,
            ..Default::default()
        },
        VoicePreferences {
            enabled: false,
            ..Default::default()
        },
    ] {
        let (app, rx) = crate::voice_input::dictation::test_harness_app();
        cancel_dictation_if_disabled(app.handle(), &disabled);
        assert!(
            rx.try_recv().is_ok(),
            "disabling dictation or voice must send cancel immediately"
        );
    }
}

#[test]
fn lease_fencing_ignores_stale_owners_and_reset_restarts_the_epoch() {
    let state = VoiceSettingsState::open(&data_root("lease-fencing"));
    assert!(state.keys_paused() && !state.voice_unlocked());

    // Owner 1 unlocks, then owner 2 unlocks; owner 1's late unmount lock must be ignored.
    assert!(state.apply_voice_lease(false, Some(1)));
    assert!(state.voice_unlocked());
    assert!(!state.apply_voice_lease(false, Some(2)));
    assert!(state.voice_unlocked());
    assert!(!state.apply_voice_lease(true, Some(1)));
    assert!(state.voice_unlocked(), "stale owner 1 cannot lock owner 2");

    // Owner 2 locks; stale owner 1 unlock must be ignored.
    assert!(state.apply_voice_lease(true, Some(2)));
    assert!(state.keys_paused());
    assert!(!state.apply_voice_lease(false, Some(1)));
    assert!(
        state.keys_paused(),
        "stale owner 1 cannot unlock after owner 2 locked"
    );

    // Owner 3 unlocks, then native reload/sign-out resets the lock so fresh lease 1 works again.
    assert!(state.apply_voice_lease(false, Some(3)));
    assert!(state.voice_unlocked());
    assert!(state.reset_voice_lock());
    assert!(state.keys_paused() && !state.voice_unlocked());
    assert!(!state.reset_voice_lock());
    assert!(state.apply_voice_lease(false, Some(1)));
    assert!(state.voice_unlocked());
}

#[test]
fn concurrent_lease_transitions_and_hotkey_admissions_stay_consistent() {
    use crate::hotkey::Gesture;

    let state = VoiceSettingsState::open(&data_root("lease-threads"));
    let hotkey = state.hotkey();
    std::thread::scope(|scope| {
        for worker in 0..4_u64 {
            let state_ref = &state;
            let hotkey_ref = &hotkey;
            scope.spawn(move || {
                for step in 1..=50_u64 {
                    let lease = worker * 100 + step;
                    state_ref.apply_voice_lease(step % 2 == 0, Some(lease));
                    assert!(hotkey_ref.admits(Gesture::PushToTalkUp));
                    assert!(hotkey_ref.admits(Gesture::Escape));
                    let _ = hotkey_ref.admits(Gesture::PushToTalkDown);
                }
            });
        }
    });
    // Highest lease is 350 (worker 3, step 50 -> even -> paused = true).
    assert!(state.keys_paused());
    assert!(!hotkey.admits(Gesture::PushToTalkDown));
    assert!(!state.apply_voice_lease(false, Some(349)));
    assert!(state.apply_voice_lease(false, Some(351)));
    assert!(state.voice_unlocked() && hotkey.admits(Gesture::PushToTalkDown));
}
