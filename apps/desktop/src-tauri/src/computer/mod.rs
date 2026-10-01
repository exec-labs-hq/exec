//! Computer use: one desktop application on a separate agent display, driven
//! by agent tools (`tools.rs`) and mirrored live in the Console (`frame.rs`).

mod agent;
pub mod capture;
pub mod display;
mod focus;
pub mod frame;
mod input;
pub mod lifecycle;
pub mod state;
pub mod tools;
pub mod window;

#[allow(unused_imports)]
pub use display::{ComputerDisplayManager, DisplayGeometry};

use serde_json::json;
use tauri::{AppHandle, Emitter, State};

pub use state::ComputerState;

#[derive(serde::Serialize)]
pub struct ComputerAgentCapacity {
    active: usize,
    limit: usize,
}

/// Return aggregate capacity only. It intentionally contains no other chat's
/// application name, activity, or ownership information.
#[tauri::command]
pub fn computer_agent_capacity(state: State<'_, ComputerState>) -> ComputerAgentCapacity {
    ComputerAgentCapacity {
        active: state.active_surface_count(),
        limit: state::MAX_COMPUTER_SURFACES,
    }
}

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
    if crate::qa::isolated() {
        return Err("QA display must remain attached.".into());
    }
    state.end_session();
    lifecycle::release_display(&app)?;
    eprintln!("[computer-use] Session closed by the person.");
    Ok(())
}

/// Tauri command invoked when the human clicks "Take Over" in the Console UI.
/// Moves the application window from the virtual display to the primary screen.
#[tauri::command]
pub fn computer_take_over(app: AppHandle, state: State<'_, ComputerState>) -> Result<(), String> {
    if crate::qa::isolated() {
        return Err("QA app cannot take over the primary desktop.".into());
    }
    state.take_over();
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
    if crate::qa::isolated() {
        return Err("QA app remains on its isolated display.".into());
    }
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
) -> Result<(), String> {
    app.emit(
        "computer://open-request",
        json!({
            "targetApp": target_app,
            "agentName": agent_name,
            "streamUrl": frame::FRAME_URL
        }),
    )
    .map_err(|e| e.to_string())
}

/// Broadcast a cursor action to the frontend to drive the custom agent cursor.
pub fn broadcast_action(app: &AppHandle, payload: serde_json::Value) -> Result<(), String> {
    app.emit("computer://action", payload)
        .map_err(|e| e.to_string())
}
