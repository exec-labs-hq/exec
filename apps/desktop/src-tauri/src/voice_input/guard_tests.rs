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
            crate::voice_settings::voice_settings_set
        ])
        .build(mock_context(noop_assets()))
        .unwrap();
    app.manage(Arc::new(BridgeSlot::new()));
    app.manage(Arc::new(VoiceSettingsState::open(&root)));
    let console = WebviewWindowBuilder::new(&app, "console", Default::default())
        .build()
        .unwrap();
    let other = WebviewWindowBuilder::new(&app, "teach-overlay-1", Default::default())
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
        _ => json!({"preferences": {"enabled": true, "talkKeys": "command_control",
            "voice": null, "spokenReplies": false}}),
    }
}

const COMMANDS: [&str; 6] = [
    "voice_delegation_update",
    "voice_narrate",
    "voice_stop_speaking",
    "voice_tool_result",
    "voice_settings_get",
    "voice_settings_set",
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
