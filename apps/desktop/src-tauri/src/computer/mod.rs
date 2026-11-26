//! Computer use: one desktop application on a separate agent display, driven
//! by agent tools (`tools.rs`) and mirrored live in the Console (`frame.rs`).

mod actions;
mod agent;
pub mod capture;
pub mod display;
mod focus;
pub mod frame;
mod input;
mod lease;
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
#[tauri::command(async)]
pub fn computer_close(app: AppHandle, state: State<'_, ComputerState>) -> Result<(), String> {
    if crate::qa::isolated() {
        return Err("QA display must remain attached.".into());
    }
    state.end_session();
    let _turn = actions::drain()?;
    if !state.is_active() {
        lifecycle::release_display(&app)?;
    }
    tracing::info!(target: "computer-use", "Session closed by the person.");
    Ok(())
}

/// Tauri command invoked when the human clicks "Take Over" in the Console UI.
/// Moves the application window from the virtual display to the primary screen.
#[tauri::command(async)]
pub fn computer_take_over(app: AppHandle, state: State<'_, ComputerState>) -> Result<(), String> {
    if crate::qa::isolated() {
        return Err("QA app cannot take over the primary desktop.".into());
    }
    let revision = state.take_over();
    let target_app = state.target_app();

    let _ = app.emit(
        "computer://taken-over",
        json!({
            "takenOver": true,
            "targetApp": target_app,
            "controller": "You"
        }),
    );
    let _turn = actions::drain()?;
    if !state.is_current(revision) {
        return Err("Computer use changed while taking control.".into());
    }
    if target_app.as_deref().is_some_and(|app_name| {
        is_safe_app_name(app_name)
            && (!window::move_front_window(app_name, 120, 120) || !focus::bring_to_front(app_name))
    }) {
        return Err("The application could not be moved to your desktop.".into());
    }

    tracing::info!(target: "computer-use", "Human took over control of the computer.");
    Ok(())
}

/// Tauri command invoked when the human returns control back to the agent sandbox.
/// Relocates the application window back to the isolated virtual display.
#[tauri::command(async)]
pub fn computer_return_to_sandbox(
    app: AppHandle,
    state: State<'_, ComputerState>,
) -> Result<(), String> {
    if crate::qa::isolated() {
        return Err("QA app remains on its isolated display.".into());
    }
    let revision = state.revision();
    let _turn = actions::drain()?;
    if !state.is_current(revision) {
        return Err("Computer use changed while returning control.".into());
    }
    let target_app = state.target_app();
    let geometry = state.display_geometry();
    sandbox_coordinates(&geometry)?;

    let app_name = target_app.as_deref().ok_or("Computer use is not open.")?;
    if !window::move_onto_display(app_name, &geometry) {
        return Err("The application could not be returned to the agent display.".into());
    }
    if state.target_app() != target_app || state.display_geometry() != geometry {
        return Err("Computer use changed while returning control.".into());
    }

    state.resume(revision)?;
    let _ = app.emit(
        "computer://taken-over",
        json!({
            "takenOver": false,
            "targetApp": target_app
        }),
    );
    tracing::info!(target: "computer-use", "Returned target application to sandbox display.");
    Ok(())
}

fn sandbox_coordinates(geometry: &DisplayGeometry) -> Result<(i32, i32), String> {
    if !geometry.is_virtual || !geometry.is_ready() {
        return Err("The agent display is unavailable. Control remains with you.".into());
    }
    Ok(window::sandbox_origin(geometry))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn returning_control_refuses_primary_or_unready_displays() {
        let primary = DisplayGeometry::default();
        assert!(sandbox_coordinates(&primary).is_err());
        assert!(sandbox_coordinates(&DisplayGeometry {
            is_virtual: true,
            width: 0.0,
            height: 0.0,
            ..primary
        })
        .is_err());
    }
}
