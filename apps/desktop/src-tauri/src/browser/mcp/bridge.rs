use std::sync::mpsc;
use std::time::Duration;

use serde_json::Value;
use tauri::{AppHandle, Manager};
use uuid::Uuid;

use super::script;
use crate::browser::{webview, BrowserState};

const BROWSER_CALL_TIMEOUT: Duration = Duration::from_secs(5);

/// Navigate one tab on Tauri's main thread and return after WebKit accepts it.
pub(super) fn navigate(app: &AppHandle, label: &str, url: &str) -> Result<(), String> {
    let app_for_main = app.clone();
    let label = label.to_owned();
    let url = url.to_owned();
    let (sender, receiver) = mpsc::sync_channel(1);
    app.run_on_main_thread(move || {
        let state = app_for_main.state::<BrowserState>();
        let result = webview::navigate(&app_for_main, &state, &label, &url);
        let _ = sender.send(result);
    })
    .map_err(|_| "The browser could not be reached.".to_owned())?;
    receiver
        .recv_timeout(BROWSER_CALL_TIMEOUT)
        .map_err(|_| "The browser did not respond.".to_owned())?
}

/// Execute a JavaScript snippet with bounded callback response.
fn eval_script(app: &AppHandle, label: &str, id: &str, script: String) -> Result<Value, String> {
    let label = label.to_owned();
    let app_for_main = app.clone();
    let (sender, receiver) = mpsc::sync_channel(1);

    app.run_on_main_thread(move || {
        let callback_sender = sender.clone();
        let result = (|| {
            app_for_main
                .get_webview(&label)
                .ok_or_else(|| "That browser tab is no longer open.".to_owned())?
                .eval_with_callback(script, move |serialized| {
                    let _ = callback_sender.send(Ok(serialized));
                })
                .map_err(|_| "The browser could not execute this action.".to_owned())
        })();
        if let Err(error) = result {
            let _ = sender.send(Err(error));
        }
    })
    .map_err(|_| "The browser could not be reached.".to_owned())?;

    let serialized = receiver
        .recv_timeout(BROWSER_CALL_TIMEOUT)
        .map_err(|_| "The page did not respond.".to_owned())??;
    let result = serde_json::from_str::<Value>(&serialized)
        .map_err(|_| "The browser returned an unreadable page result.".to_owned())?;
    if result.get("id").and_then(Value::as_str) != Some(id) {
        return Err("The browser returned a mismatched page result.".to_owned());
    }
    if let Some(err) = result.get("error").and_then(Value::as_str) {
        return Err(err.to_owned());
    }
    Ok(result)
}

/// Read the active page title, address, and visible text.
pub(super) fn read(app: &AppHandle, label: &str) -> Result<Value, String> {
    let id = Uuid::new_v4().simple().to_string();
    let script = script::read_expression(&id);
    eval_script(app, label, &id, script)
}

/// Take an interactive snapshot of visible elements with numbered references.
pub(super) fn snapshot(app: &AppHandle, label: &str) -> Result<Value, String> {
    let id = Uuid::new_v4().simple().to_string();
    let script = script::snapshot_expression(&id);
    eval_script(app, label, &id, script)
}

/// Click an element in the active tab by ref number, text, or selector.
pub(super) fn click(
    app: &AppHandle,
    label: &str,
    ref_id: Option<i64>,
    text: Option<&str>,
    selector: Option<&str>,
) -> Result<Value, String> {
    let id = Uuid::new_v4().simple().to_string();
    let script = script::click_expression(&id, ref_id, text, selector);
    eval_script(app, label, &id, script)
}

/// Type text into an input or textarea in the active tab.
pub(super) fn type_text(
    app: &AppHandle,
    label: &str,
    ref_id: Option<i64>,
    selector: Option<&str>,
    text: &str,
    clear: bool,
    submit: bool,
) -> Result<Value, String> {
    let id = Uuid::new_v4().simple().to_string();
    let script = script::type_expression(&id, ref_id, selector, text, clear, submit);
    eval_script(app, label, &id, script)
}

/// Scroll the active tab in the specified direction.
pub(super) fn scroll(
    app: &AppHandle,
    label: &str,
    direction: &str,
    amount: i64,
) -> Result<Value, String> {
    let id = Uuid::new_v4().simple().to_string();
    let script = script::scroll_expression(&id, direction, amount);
    eval_script(app, label, &id, script)
}

/// Press a keyboard key in the active tab.
pub(super) fn press_key(app: &AppHandle, label: &str, key: &str) -> Result<Value, String> {
    let id = Uuid::new_v4().simple().to_string();
    let script = script::press_key_expression(&id, key);
    eval_script(app, label, &id, script)
}
