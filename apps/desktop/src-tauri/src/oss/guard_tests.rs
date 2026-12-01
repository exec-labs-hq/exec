//! Provider keys and the local session are Console-only; a refused caller learns nothing and
//! triggers no broadcast.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use serde_json::{json, Value};
use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime};
use tauri::webview::InvokeRequest;
use tauri::{ipc::CallbackFn, Listener, LogicalPosition, LogicalSize, Manager, WebviewBuilder};
use tauri::{WebviewWindow, WebviewWindowBuilder};

use super::commands::authorize_console;
use super::OssState;
use crate::BridgeSlot;

struct Fixture {
    app: tauri::App<MockRuntime>,
    console: WebviewWindow<MockRuntime>,
    others: Vec<WebviewWindow<MockRuntime>>,
    _dir: tempfile::TempDir,
}

fn fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let app = mock_builder()
        .invoke_handler(tauri::generate_handler![
            super::commands::oss_providers_get,
            crate::voice_input::commands::voice_narrate,
        ])
        .build(mock_context(noop_assets()))
        .unwrap();
    app.manage(OssState::open_with_env(dir.path(), true, |_| None));
    app.manage(Arc::new(BridgeSlot::new()));
    let window = |label: &str| {
        WebviewWindowBuilder::new(&app, label, Default::default())
            .build()
            .unwrap()
    };
    let console = window("console");
    let others = ["auth", "companion", "other-window"].map(window).into();
    Fixture {
        app,
        console,
        others,
        _dir: dir,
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

#[test]
fn only_the_console_webview_is_authorized_for_provider_commands() {
    let f = fixture();
    assert!(authorize_console(&f.console.as_ref().clone()).is_ok());
    for other in &f.others {
        let error = authorize_console(&other.as_ref().clone()).expect_err(other.label());
        assert_eq!(error.code, "forbidden", "{}", other.label());
    }
}

#[test]
fn a_native_child_page_of_the_console_is_refused() {
    let f = fixture();
    let child = f
        .console
        .as_ref()
        .window()
        .add_child(
            WebviewBuilder::new("browser-tab-1", Default::default()),
            LogicalPosition::new(0.0, 0.0),
            LogicalSize::new(50.0, 50.0),
        )
        .unwrap();
    assert_eq!(authorize_console(&child).unwrap_err().code, "forbidden");
}

#[test]
fn provider_status_is_served_to_the_console_and_refused_elsewhere() {
    let f = fixture();
    let status = call(&f.console, "oss_providers_get", json!({})).expect("console is served");
    assert_eq!(status["ossMode"], true);
    for other in &f.others {
        assert!(
            call(other, "oss_providers_get", json!({})).is_err(),
            "{}",
            other.label()
        );
    }
}

#[test]
fn a_refused_voice_narrate_broadcasts_nothing_and_the_console_gets_the_notice() {
    let f = fixture();
    let errors = Arc::new(AtomicUsize::new(0));
    let seen = errors.clone();
    f.app.listen(crate::ipc::EV_ERROR, move |_| {
        seen.fetch_add(1, Ordering::SeqCst);
    });
    let body = json!({"id": "n", "text": "hello"});

    for other in &f.others {
        assert!(
            call(other, "voice_narrate", body.clone()).is_err(),
            "{}",
            other.label()
        );
    }
    // Event delivery is synchronous in the mock runtime, so a leak would already be counted.
    assert_eq!(
        errors.load(Ordering::SeqCst),
        0,
        "a refused webview must not emit voice_not_configured"
    );

    assert!(call(&f.console, "voice_narrate", body).is_ok());
    assert_eq!(
        errors.load(Ordering::SeqCst),
        1,
        "the console still learns Gemini is not configured"
    );
}
