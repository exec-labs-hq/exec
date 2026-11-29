//! What an agent can do with Computer use: open one application on the agent
//! display, look at it, and send it input.
//!
//! Every input is refused unless a session is open and the person has not
//! taken over, and every point must land on the agent display. Actions run
//! one at a time, so two agents cannot interleave clicks and keystrokes.

use std::time::Instant;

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
const DISPLAY_UNAVAILABLE: &str =
    "The agent display changed or is unavailable. Stop sending input.";
const LOST_FOCUS: &str = "The application lost focus, so typing stopped before reaching another \
    window. Click inside it with computer_click, then type the rest.";

mod apps;
mod turn;
use apps::is_refused_app;
use turn::{at_capacity, await_turn, not_yours};

type Outcome = Result<ToolOutput, ToolError>;
fn failed(message: impl Into<String>) -> ToolError {
    ToolError::new(ErrorCode::ToolFailed, message)
}

fn state(app: &AppHandle) -> Result<tauri::State<'_, ComputerState>, ToolError> {
    app.try_state::<ComputerState>()
        .ok_or_else(|| ToolError::new(ErrorCode::ProviderUnavailable, "Computer use is not ready."))
}

fn exclusive(app: &AppHandle, open: Option<u64>, f: impl FnOnce(u64) -> Outcome) -> Outcome {
    let state = state(app)?;
    let revision = open.unwrap_or_else(|| state.revision());
    let _turn = super::actions::lock().map_err(|reason| ToolError::new(ErrorCode::Busy, reason))?;
    if !state.is_current(revision) {
        if open.is_some() && state.is_active() {
            return Err(at_capacity());
        }
        return Err(refused("Computer use changed while waiting."));
    }
    crate::mcp_effect::check().map_err(|error| refused(&error.message))?;
    f(revision)
}
/// Launch `target_app`, show the mirror, and move the app onto the agent display.
pub(super) fn open(app: &AppHandle, session: &str, target_app: &str) -> Outcome {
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
    let revision = await_turn(&*state(app)?, session)?;
    exclusive(app, Some(revision), |revision| {
        let state = state(app)?;
        if state.is_active() {
            return Err(at_capacity());
        }
        let geometry = lifecycle::acquire_display(app)
            .ok_or_else(|| failed("The agent display is not ready. Try again."))?;
        if !state.is_current(revision) {
            lifecycle::release_display(app).map_err(failed)?;
            return Err(refused("Computer use changed while opening."));
        }
        if !window::launch(target_app) {
            let _ = lifecycle::release_display(app);
            return Err(failed(format!("{target_app} could not be opened.")));
        }
        if !window::place_when_ready(target_app, &geometry, || !state.is_current(revision)) {
            let _ = lifecycle::release_display(app);
            return Err(failed(format!(
                "{target_app} opened, but its window could not be moved onto the agent display. \
                 {STOP_INPUT}"
            )));
        }
        if let Err(reason) =
            state.start_session(revision, target_app.to_owned(), session, Instant::now())
        {
            let _ = lifecycle::release_display(app);
            return Err(refused(reason));
        }
        let _ = super::broadcast_open(
            app,
            Some(target_app.to_owned()),
            Some(AGENT_NAME.to_owned()),
        );
        Ok(json!({
            "opened": target_app,
            "width": geometry.width,
            "height": geometry.height,
        })
        .into())
    })
}
/// Click at `(x, y)` in agent display points; `(0, 0)` is its top-left corner.
pub(super) fn click(app: &AppHandle, session: &str, x: f64, y: f64) -> Outcome {
    exclusive(app, None, |revision| {
        let state = state(app)?;
        let geometry = ready_for_input(app, session)?;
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
        input::click(geometry.offset_x + x, geometry.offset_y + y, || {
            input_stop(&state, revision, geometry)
        })
        .map_err(failed)?;
        Ok(json!({ "clicked": { "x": x, "y": y } }).into())
    })
}

/// Type `text` into the target application. Stops before the next character
/// if the person takes over or the application loses focus.
pub(super) fn type_text(app: &AppHandle, session: &str, text: &str) -> Outcome {
    exclusive(app, None, |revision| {
        let state = state(app)?;
        let geometry = ready_for_input(app, session)?;
        let target = focused_target(&state, revision)?;
        announce(app, json!({ "type": "type", "text": text }));
        let stop = || {
            input_stop(&state, revision, geometry)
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
pub(super) fn press_key(app: &AppHandle, session: &str, key: &str) -> Outcome {
    let mut characters = key.chars();
    if let (Some(_), None) = (characters.next(), characters.next()) {
        return type_text(app, session, key);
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
    exclusive(app, None, |revision| {
        let state = state(app)?;
        let geometry = ready_for_input(app, session)?;
        let target = focused_target(&state, revision)?;
        announce(app, json!({ "type": "key", "key": key }));
        input::press(code, || {
            input_stop(&state, revision, geometry)
                .or_else(|| (!focus::is_frontmost(&target)).then_some(LOST_FOCUS))
        })
        .map_err(failed)?;
        Ok(json!({ "pressed": key }).into())
    })
}

/// The agent display as a JPEG, sized to fit one tool result.
pub(super) fn frame(app: &AppHandle, session: &str) -> Outcome {
    let state = state(app)?;
    if !state.is_active() {
        return Err(ToolError::new(
            ErrorCode::NotAllowed,
            "Computer use is not open. Call computer_open first.",
        ));
    }
    if !state.may_drive(session, Instant::now()) {
        return Err(not_yours());
    }
    let revision = state.revision();
    let geometry = state.display_geometry();
    let frame =
        capture::capture(&geometry).ok_or_else(|| failed("The screen could not be captured."))?;
    let data = FRAME_QUALITIES
        .iter()
        .filter_map(|quality| frame.jpeg(*quality))
        .map(|jpeg| base64::engine::general_purpose::STANDARD.encode(jpeg))
        .find(|data| data.len() <= MAX_IMAGE_BYTES)
        .ok_or_else(|| failed("The screen could not be captured small enough to return."))?;
    if super::frame::publish_current(&state, revision, geometry, ()).is_none() {
        return Err(refused("Computer use changed while capturing."));
    }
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

fn ready_for_input(app: &AppHandle, session: &str) -> Result<DisplayGeometry, ToolError> {
    let state = state(app)?;
    if !state.is_active() {
        return Err(ToolError::new(
            ErrorCode::NotAllowed,
            "Computer use is not open. Open an application with computer_open first. If the \
             person closed Computer use, do not reopen it; tell them in the chat instead.",
        ));
    }
    if !state.may_drive(session, Instant::now()) {
        return Err(not_yours());
    }
    match state.input_refusal() {
        Some(reason) => Err(refused(reason)),
        None => input_geometry(state.display_geometry()),
    }
}

/// The session's application, brought to the front so keystrokes reach it.
fn focused_target(state: &ComputerState, revision: u64) -> Result<String, ToolError> {
    if let Some(reason) = state.input_refusal_for(revision) {
        return Err(refused(reason));
    }
    let target = state.target_app().unwrap_or_default();
    if target.is_empty() || !focus::bring_to_front(&target) {
        return Err(failed(format!(
            "{target} could not be brought to the front, so keystrokes could reach another \
             window. Click inside {target} with computer_click, then try again."
        )));
    }
    if let Some(reason) = state.input_refusal_for(revision) {
        return Err(refused(reason));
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

fn input_geometry(geometry: DisplayGeometry) -> Result<DisplayGeometry, ToolError> {
    if !geometry.is_virtual || !geometry.is_ready() {
        return Err(failed(DISPLAY_UNAVAILABLE));
    }
    Ok(geometry)
}

#[cfg(test)]
mod tests;

fn input_stop(
    state: &ComputerState,
    revision: u64,
    geometry: DisplayGeometry,
) -> Option<&'static str> {
    if crate::mcp_effect::check().is_err() {
        return Some("This session's access is no longer valid.");
    }
    state
        .input_refusal_for(revision)
        .or_else(|| (state.display_geometry() != geometry).then_some(DISPLAY_UNAVAILABLE))
}
