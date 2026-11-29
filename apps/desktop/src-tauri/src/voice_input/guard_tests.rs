//! The voice and settings commands act for the Console only: every other window is refused
//! before any state is read or changed. These run the real commands through Tauri's IPC.

use std::sync::Arc;

use serde_json::{json, Value};
use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime};
use tauri::webview::InvokeRequest;
use tauri::{ipc::CallbackFn, Manager, WebviewWindow, WebviewWindowBuilder};

use crate::voice_settings::VoiceSettingsState;
use crate::BridgeSlot;

struct Fixture {
    _app: tauri::App<MockRuntime>,
    console: WebviewWindow<MockRuntime>,
    other: WebviewWindow<MockRuntime>,
    root: std::path::PathBuf,
}

fn fixture(name: &str) -> Fixture {
    let root = std::env::temp_dir().join(format!("exec-voice-guard-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let app = mock_builder()
        .invoke_handler(tauri::generate_handler![
            crate::voice_input::commands::voice_delegation_update,
            crate::voice_input::commands::voice_narrate,
            crate::voice_input::commands::voice_stop_speaking,
            crate::voice_input::commands::voice_tool_result,
            crate::voice_settings::voice_settings_get,
            crate::voice_settings::voice_settings_set,
            crate::voice_settings::voice_keys_pause,
            crate::voice_input::onboarding::onboarding_dictation_gesture,
            crate::voice_input::onboarding::onboarding_voice_gesture
        ])
        .build(mock_context(noop_assets()))
        .unwrap();
    app.manage(Arc::new(BridgeSlot::new()));
    app.manage(Arc::new(VoiceSettingsState::open(&root)));
    app.manage(crate::voice_input::onboarding::OnboardingVoiceState::default());
    let console = WebviewWindowBuilder::new(&app, "console", Default::default())
        .build()
        .unwrap();
    let other = WebviewWindowBuilder::new(&app, "other-window", Default::default())
        .build()
        .unwrap();
    Fixture {
        _app: app,
        console,
        other,
        root,
    }
}

fn call(window: &WebviewWindow<MockRuntime>, cmd: &str, body: Value) -> Result<Value, Value> {
    get_ipc_response(
        window,
        InvokeRequest {
            cmd: cmd.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: "tauri://localhost".parse().unwrap(),
            body: body.into(),
            headers: Default::default(),
            invoke_key: tauri::test::INVOKE_KEY.to_string(),
        },
    )
    .map(|body| body.deserialize::<Value>().unwrap())
}

fn args(cmd: &str) -> Value {
    match cmd {
        "voice_delegation_update" => json!({"delegation_id": "d", "kind": "say", "text": "hi"}),
        "voice_narrate" => json!({"id": "n", "text": "hello"}),
        "voice_stop_speaking" => json!({}),
        "voice_tool_result" => json!({"call_id": "c", "output": "{}"}),
        "voice_settings_get" => json!({}),
        "voice_keys_pause" => json!({"paused": true}),
        "onboarding_dictation_gesture" => json!({"gesture": "leave"}),
        "onboarding_voice_gesture" => json!({"gesture": "leave"}),
        _ => json!({"preferences": {"enabled": true, "talkKeys": "right_option",
            "voice": null, "spokenReplies": false}}),
    }
}

const COMMANDS: [&str; 9] = [
    "voice_delegation_update",
    "voice_narrate",
    "voice_stop_speaking",
    "voice_tool_result",
    "voice_settings_get",
    "voice_settings_set",
    "voice_keys_pause",
    "onboarding_dictation_gesture",
    "onboarding_voice_gesture",
];

#[test]
fn every_voice_command_refuses_a_window_that_is_not_the_console() {
    let f = fixture("refuse");
    for cmd in COMMANDS {
        let result = call(&f.other, cmd, args(cmd));
        assert!(
            result.is_err(),
            "{cmd} answered a window that is not the Console: {result:?}"
        );
    }
}

#[test]
fn every_voice_command_still_serves_the_console() {
    let f = fixture("serve");
    for cmd in COMMANDS {
        let result = call(&f.console, cmd, args(cmd));
        assert!(result.is_ok(), "{cmd} refused the Console: {result:?}");
    }
}

#[test]
fn a_refused_settings_write_changes_nothing_on_disk() {
    let f = fixture("no-write");
    let _ = call(&f.other, "voice_settings_set", args("voice_settings_set"));
    assert!(!f.root.join("voice-settings.json").exists());
}

#[test]
fn voice_keys_pause_stays_locked_for_other_windows_and_honors_console_leases() {
    use std::sync::Mutex;

    let f = fixture("lease-ipc");
    let state = f._app.state::<Arc<VoiceSettingsState>>().inner().clone();
    let transitions = Arc::new(Mutex::new(Vec::new()));
    let seen = transitions.clone();
    state.set_on_lock_change(move |unlocked| {
        seen.lock().unwrap().push(unlocked);
    });

    assert!(state.keys_paused() && !state.voice_unlocked());

    let denied = call(
        &f.other,
        "voice_keys_pause",
        json!({"paused": false, "lease": 1}),
    );
    assert!(denied.is_err());
    assert!(state.keys_paused() && !state.voice_unlocked());
    assert!(transitions.lock().unwrap().is_empty());

    assert!(call(
        &f.console,
        "voice_keys_pause",
        json!({"paused": false, "lease": 1})
    )
    .is_ok());
    assert!(state.voice_unlocked() && !state.keys_paused());

    assert!(call(
        &f.console,
        "voice_keys_pause",
        json!({"paused": false, "lease": 2})
    )
    .is_ok());
    assert!(call(
        &f.console,
        "voice_keys_pause",
        json!({"paused": true, "lease": 1})
    )
    .is_ok());
    assert!(
        state.voice_unlocked(),
        "stale lease 1 lock must not re-lock lease 2"
    );

    assert!(call(
        &f.console,
        "voice_keys_pause",
        json!({"paused": true, "lease": 2})
    )
    .is_ok());
    assert!(state.keys_paused() && !state.voice_unlocked());
    assert_eq!(*transitions.lock().unwrap(), vec![true, true, true, false]);
}
