//! Native Computer Use mirror surface, screen capture, and telemetry bridge.

pub mod capture;
pub mod display;
pub mod lifecycle;
pub mod routes;
pub mod state;
pub mod window;

#[allow(unused_imports)]
pub use display::{ComputerDisplayManager, DisplayGeometry};

use std::sync::Arc;
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, State};

pub use state::ComputerState;

fn is_safe_app_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && name
            .chars()
            .all(|c| c.is_alphanumeric() || c.is_whitespace() || c == '.' || c == '-' || c == '_')
}

/// Tauri command invoked when the person closes the Computer Use tab.
///
/// Ends the session first, so agent input and frames are refused from this
/// point on, then removes the agent display. macOS moves the app's windows back
/// to the person's screens. The app keeps running: it may hold their work.
#[tauri::command]
pub fn computer_close(app: AppHandle, state: State<'_, ComputerState>) -> Result<(), String> {
    state.end_session();
    lifecycle::release_display(&app)?;
    eprintln!("[computer-use] Session closed by the person.");
    Ok(())
}

/// Tauri command invoked when the human clicks "Take Over" in the Console UI.
/// Moves the application window from the virtual display to the primary screen.
#[tauri::command]
pub fn computer_take_over(
    app: AppHandle,
    state: State<'_, ComputerState>,
) -> Result<(), String> {
    state.take_over();
    state.set_controller(Some("You".into()));
    let target_app = state.target_app();

    if let Some(ref app_name) = target_app {
        if is_safe_app_name(app_name) {
            let script = format!(
                "tell application \"{app_name}\" to activate\n\
                 tell application \"System Events\" to tell process \"{app_name}\"\n\
                 if exists (window 1) then set position of window 1 to {{120, 120}}\n\
                 end tell"
            );
            let _ = std::process::Command::new("/usr/bin/osascript")
                .arg("-e")
                .arg(script)
                .output();
        }
    }

    let _ = app.emit(
        "computer://taken-over",
        json!({
            "takenOver": true,
            "targetApp": target_app,
            "controller": "You"
        }),
    );
    eprintln!("[computer-use] Human took over control of the computer.");
    Ok(())
}

/// Tauri command invoked when the human returns control back to the agent sandbox.
/// Relocates the application window back to the isolated virtual display.
#[tauri::command]
pub fn computer_return_to_sandbox(
    app: AppHandle,
    state: State<'_, ComputerState>,
) -> Result<(), String> {
    let target_app = state.target_app();
    let (ox, oy) = window::sandbox_origin(&state.display_geometry());

    if let Some(ref app_name) = target_app {
        window::move_front_window(app_name, ox, oy);
    }

    let _ = std::process::Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg("tell application \"Exec\" to activate")
        .output();

    state.reset();
    state.set_controller(None);
    let _ = app.emit(
        "computer://taken-over",
        json!({
            "takenOver": false,
            "targetApp": target_app
        }),
    );
    eprintln!("[computer-use] Returned target application to sandbox display.");
    Ok(())
}

/// Broadcast an open request to open the 60% split mirror tab in the Console.
pub fn broadcast_open(
    app: &AppHandle,
    target_app: Option<String>,
    agent_name: Option<String>,
    mut stream_url: Option<String>,
) -> Result<(), String> {
    if stream_url.is_none() {
        if let Some(mcp) = app.try_state::<Arc<crate::browser::mcp::BrowserMcpState>>() {
            stream_url = crate::browser::mcp::endpoint_url(&mcp)
                .map(|url| url.replace("/mcp", "/computer/stream"));
        }
    }
    app.emit(
        "computer://open-request",
        json!({
            "targetApp": target_app,
            "agentName": agent_name,
            "streamUrl": stream_url
        }),
    )
    .map_err(|e| e.to_string())
}

/// Broadcast a cursor action to the frontend to drive the custom agent cursor.
pub fn broadcast_action(app: &AppHandle, payload: serde_json::Value) -> Result<(), String> {
    app.emit("computer://action", payload)
        .map_err(|e| e.to_string())
}

