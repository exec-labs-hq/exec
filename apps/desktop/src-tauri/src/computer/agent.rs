//! What an agent can do with Computer use: open one application on the agent
//! display, look at it, and send it input.
//!
//! Every input is refused unless a session is open and the person has not
//! taken over, and every point must land on the agent display. Actions run
//! one at a time, so two agents cannot interleave clicks and keystrokes.

use std::sync::Mutex;

use base64::Engine;
use exec_mcp_protocol::limits::MAX_IMAGE_BYTES;
use exec_mcp_protocol::tool::{ErrorCode, ToolError, ToolImage, ToolOutput};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use super::display::DisplayGeometry;
use super::state::ComputerState;
use super::{capture, focus, input, lifecycle, window};

/// Shown on the mirror's cursor. The calling agent is not identified.
const AGENT_NAME: &str = "Agent";
/// Agent frames are re-encoded at the next quality until one fits a result.
const FRAME_QUALITIES: [f64; 3] = [0.6, 0.4, 0.25];
const STOP_INPUT: &str = "Send no more input, and tell the person in the chat.";
const LOST_FOCUS: &str = "The application lost focus, so typing stopped before reaching another \
    window. Click inside it with computer_click, then type the rest.";

/// Applications an agent must never operate: Exec itself, anything that runs
/// commands, and anything that holds credentials or security settings.
const REFUSED_APPS: &[&str] = &[
    "exec",
    "terminal",
    "iterm",
    "iterm2",
    "warp",
    "ghostty",
    "alacritty",
    "kitty",
    "wezterm",
    "hyper",
    "script editor",
    "automator",
    "keychain access",
    "passwords",
    "1password",
    "bitwarden",
    "system settings",
    "system preferences",
];

static ACTIONS: Mutex<()> = Mutex::new(());

type Outcome = Result<ToolOutput, ToolError>;

fn failed(message: impl Into<String>) -> ToolError {
    ToolError::new(ErrorCode::ToolFailed, message)
}

fn at_capacity() -> ToolError {
    ToolError::new(
        ErrorCode::Busy,
        "Computer Use limit reached: 1 of 1 active sessions. Ask the person to close the active Computer Use tab before opening another.",
    )
    .with_details(json!({
        "resource": "computer_surface",
        "scope": "global",
        "active": 1,
        "limit": 1,
        "recovery": "Ask the person to close the active Computer Use tab before retrying computer_open.",
    }))
}

fn state(app: &AppHandle) -> Result<tauri::State<'_, ComputerState>, ToolError> {
    app.try_state::<ComputerState>()
        .ok_or_else(|| ToolError::new(ErrorCode::ProviderUnavailable, "Computer use is not ready."))
}

/// Run one action alone. A poisoned lock only means an earlier action
/// panicked; the lock guards no data, so the next action may proceed.
fn exclusively<T>(action: impl FnOnce() -> T) -> T {
    let _turn = ACTIONS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    action()
}

pub(super) fn is_refused_app(name: &str) -> bool {
    let name = name.trim().trim_end_matches(".app").to_lowercase();
    REFUSED_APPS.contains(&name.as_str())
}

/// Launch `target_app`, show the mirror, and move the app onto the agent display.
pub(super) fn open(app: &AppHandle, target_app: &str) -> Outcome {
    if !super::is_safe_app_name(target_app) {
        return Err(ToolError::new(
            ErrorCode::InvalidArguments,
            "Name an application, for example \"Calculator\".",
        ));
    }
    if is_refused_app(target_app) {
        return Err(ToolError::new(
            ErrorCode::NotAllowed,
            format!("Computer use cannot operate {target_app}."),
        ));
    }
    exclusively(|| {
        let state = state(app)?;
        if state.is_active() {
            return Err(at_capacity());
        }
        if !window::launch(target_app) {
            return Err(failed(format!("{target_app} could not be opened.")));
        }
        let geometry = lifecycle::acquire_display(app)
            .ok_or_else(|| failed("The agent display is not ready. Try again."))?;
        state.reset();
        state.set_target_app(Some(target_app.to_owned()));
        let _ = super::broadcast_open(
            app,
            Some(target_app.to_owned()),
            Some(AGENT_NAME.to_owned()),
        );
        let (x, y) = window::sandbox_origin(&geometry);
        if !window::place_when_ready(target_app, x, y) {
            return Err(failed(format!(
                "{target_app} opened, but its window could not be moved onto the agent display. \
                 {STOP_INPUT}"
            )));
        }
        Ok(json!({
            "opened": target_app,
            "width": geometry.width,
            "height": geometry.height,
        })
        .into())
    })
}

/// Click at `(x, y)` in agent display points; `(0, 0)` is its top-left corner.
pub(super) fn click(app: &AppHandle, x: f64, y: f64) -> Outcome {
    exclusively(|| {
        let geometry = ready_for_input(app)?;
        if !(x.is_finite() && y.is_finite())
            || x < 0.0
            || y < 0.0
            || x >= geometry.width
            || y >= geometry.height
        {
            return Err(ToolError::new(
                ErrorCode::InvalidArguments,
                format!(
                    "The point must be inside the {}x{} agent display.",
                    geometry.width, geometry.height
                ),
            ));
        }
        announce(app, json!({ "type": "click", "x": x, "y": y }));
        input::click(geometry.offset_x + x, geometry.offset_y + y).map_err(failed)?;
        Ok(json!({ "clicked": { "x": x, "y": y } }).into())
    })
}

/// Type `text` into the target application. Stops before the next character
/// if the person takes over or the application loses focus.
pub(super) fn type_text(app: &AppHandle, text: &str) -> Outcome {
    exclusively(|| {
        let state = state(app)?;
        ready_for_input(app)?;
        let target = focused_target(&state)?;
        announce(app, json!({ "type": "type", "text": text }));
        let stop = || {
            state
                .input_refusal()
                .or_else(|| (!focus::is_frontmost(&target)).then_some(LOST_FOCUS))
        };
        input::type_text(text, stop).map_err(|reason| {
            if state.input_refusal().is_some() {
                refused(reason)
            } else {
                failed(reason)
            }
        })?;
        Ok(json!({ "typed": text.chars().count() }).into())
    })
}

/// Press a named key, or type a single character.
pub(super) fn press_key(app: &AppHandle, key: &str) -> Outcome {
    let mut characters = key.chars();
    if let (Some(_), None) = (characters.next(), characters.next()) {
        return type_text(app, key);
    }
    let Some(code) = input::key_code(key) else {
        return Err(ToolError::new(
            ErrorCode::InvalidArguments,
            format!(
                "Press one of: {}, or a single character.",
                input::key_names()
            ),
        ));
    };
    exclusively(|| {
        ready_for_input(app)?;
        focused_target(&*state(app)?)?;
        announce(app, json!({ "type": "key", "key": key }));
        input::press(code).map_err(failed)?;
        Ok(json!({ "pressed": key }).into())
    })
}

/// The agent display as a JPEG, sized to fit one tool result.
pub(super) fn frame(app: &AppHandle) -> Outcome {
    let state = state(app)?;
    if !state.is_active() {
        return Err(ToolError::new(
            ErrorCode::NotAllowed,
            "Computer use is not open. Call computer_open first.",
        ));
    }
    let geometry = state.display_geometry();
    let frame =
        capture::capture(&geometry).ok_or_else(|| failed("The screen could not be captured."))?;
    let data = FRAME_QUALITIES
        .iter()
        .filter_map(|quality| frame.jpeg(*quality))
        .map(|jpeg| base64::engine::general_purpose::STANDARD.encode(jpeg))
        .find(|data| data.len() <= MAX_IMAGE_BYTES)
        .ok_or_else(|| failed("The screen could not be captured small enough to return."))?;
    Ok(ToolOutput {
        value: json!({
            "width": geometry.width,
            "height": geometry.height,
            "coordinates": "Image pixels are click points; (0, 0) is the top-left corner.",
        }),
        image: Some(ToolImage {
            mime_type: "image/jpeg".to_owned(),
            data,
        }),
    })
}

fn ready_for_input(app: &AppHandle) -> Result<DisplayGeometry, ToolError> {
    let state = state(app)?;
    if !state.is_active() {
        return Err(ToolError::new(
            ErrorCode::NotAllowed,
            "Computer use is not open. Open an application with computer_open first. If the \
             person closed Computer use, do not reopen it; tell them in the chat instead.",
        ));
    }
    match state.input_refusal() {
        Some(reason) => Err(refused(reason)),
        None => Ok(state.display_geometry()),
    }
}

/// The session's application, brought to the front so keystrokes reach it.
fn focused_target(state: &ComputerState) -> Result<String, ToolError> {
    let target = state.target_app().unwrap_or_default();
    if target.is_empty() || !focus::bring_to_front(&target) {
        return Err(failed(format!(
            "{target} could not be brought to the front, so keystrokes could reach another \
             window. Click inside {target} with computer_click, then try again."
        )));
    }
    Ok(target)
}

fn refused(reason: &str) -> ToolError {
    ToolError::new(ErrorCode::NotAllowed, format!("{reason} {STOP_INPUT}"))
}

/// Drive the mirror's cursor. Telemetry only: a failure never blocks input.
fn announce(app: &AppHandle, mut action: Value) {
    action["agentName"] = json!(AGENT_NAME);
    let _ = super::broadcast_action(app, action);
}

#[cfg(test)]
mod tests {
    use exec_mcp_protocol::tool::ErrorCode;
    use serde_json::json;

    use super::{at_capacity, is_refused_app};

    #[test]
    fn exec_terminals_and_credential_stores_are_refused() {
        for name in [
            "Exec",
            "Terminal",
            "iTerm.app",
            " Keychain Access ",
            "System Settings",
        ] {
            assert!(is_refused_app(name), "{name}");
        }
        for name in ["Calculator", "Notes", "Keynote", "Slack"] {
            assert!(!is_refused_app(name), "{name}");
        }
    }

    #[test]
    fn a_second_computer_open_gets_safe_capacity_recovery() {
        let error = at_capacity();

        assert_eq!(error.code, ErrorCode::Busy);
        assert!(error.code.retryable());
        assert_eq!(
            error.details,
            Some(json!({
                "resource": "computer_surface",
                "scope": "global",
                "active": 1,
                "limit": 1,
                "recovery": "Ask the person to close the active Computer Use tab before retrying computer_open.",
            }))
        );
        assert!(!error.message.contains("Calculator"));
    }
}
