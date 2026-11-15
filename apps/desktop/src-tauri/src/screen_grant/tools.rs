//! `screen_read`, the tool an agent looks at the person's screen with.
//!
//! Why this is scoped: every other tool an agent has changes Exec or reads the world quietly. This
//! one takes a picture of the person's display, so it works only for the conversation that was just
//! asked something by voice (a grant, see `grants`), is listed as acting on the outside world so
//! external clients are refused unless allowed, and never edits files.

use std::time::Duration;

use exec_daemon::wire::{WireToolContext, WireToolPrincipal};
use exec_mcp_protocol::tool::{
    Effect, ErrorCode, ToolClass, ToolDescriptor, ToolError, ToolImage, ToolOutcome, ToolOutput,
};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use super::grants::Refusal;
use super::state::ScreenGrantState;
use crate::screen::guard::Reading;

pub const READ_TOOL: &str = "screen_read";
const OCR_MARGIN_MS: u64 = 2_000;
#[cfg(target_os = "macos")]
const TOOL_TIMEOUT_MS: u64 = 2 * crate::screen::ax::deadline::TOTAL.as_millis() as u64
    + 2 * crate::screen::capture::STEP_TIMEOUT.as_millis() as u64
    + OCR_MARGIN_MS;
#[cfg(not(target_os = "macos"))]
const TOOL_TIMEOUT_MS: u64 = 12_000;

pub const INSTRUCTIONS: &str = concat!(
    "screen_read looks at the person's screen and answers with text (what is named, what is written, and where, as fractions of the display) and one picture of the same display. ",
    "Call it before explaining what is on their screen, and again before each new step or follow-up, because the screen may have changed. ",
    "It works only when the person asked you something by voice; if it says looking is not available, answer in text. ",
    "Reason only from the image and text it returns, and never invent what you did not see: if it fails, say so plainly."
);

pub struct ScreenTools {
    app: AppHandle,
}

impl ScreenTools {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }

    pub fn catalog(&self) -> Vec<ToolDescriptor> {
        descriptors()
    }

    pub fn instructions(&self) -> Option<String> {
        Some(INSTRUCTIONS.to_owned())
    }

    pub fn owns(tool: &str) -> bool {
        tool == READ_TOOL
    }

    pub fn connection_ended(&self) {
        super::clear_all(&self.app);
    }

    pub fn call_with_context(
        &self,
        context: Option<&WireToolContext>,
        tool: &str,
        _arguments: Value,
        _timeout: Duration,
    ) -> ToolOutcome {
        if !Self::owns(tool) {
            return Err(ToolError::new(ErrorCode::NotFound, "Unknown screen tool."));
        }
        let conversation = conversation_of(context)?;
        let state = self.app.try_state::<ScreenGrantState>().ok_or_else(|| {
            ToolError::new(
                ErrorCode::ProviderUnavailable,
                "The Exec app is not open. Open Exec, then try again.",
            )
        })?;
        let verify = || -> Result<(), ToolError> {
            if !super::commands::live_call_active(&self.app) {
                return Err(refused(Refusal::NotGranted));
            }
            let owner = state
                .with(|grants, now| grants.require(&conversation, now))
                .map_err(refused)?;
            if !owner.current(&self.app) {
                return Err(refused(Refusal::NotGranted));
            }
            crate::mcp_effect::check().map_err(|_| refused(Refusal::NotGranted))?;
            Ok(())
        };
        #[cfg(target_os = "macos")]
        {
            run_guarded_capture(verify, crate::screen::read::read_screen)
        }
        #[cfg(not(target_os = "macos"))]
        {
            verify()?;
            Err(ToolError::new(
                ErrorCode::ToolFailed,
                "Looking at the screen is not available on this computer.",
            ))
        }
    }
}

/// Checks grant validity both before and after capture, discarding pixels and OCR text if revoked.
pub(super) fn run_guarded_capture<V, C>(mut verify: V, capture: C) -> ToolOutcome
where
    V: FnMut() -> Result<(), ToolError>,
    C: FnOnce() -> Result<Reading, String>,
{
    verify()?;
    let reading = capture().map_err(|message| ToolError::new(ErrorCode::ToolFailed, message))?;
    verify()?;
    Ok(read_output(&reading))
}

/// The reading as text, and the picture as an MCP image block: pixels never go in the text.
pub(super) fn read_output(reading: &Reading) -> ToolOutput {
    let image = &reading.image;
    ToolOutput {
        value: json!({
            "reading": reading.text,
            "image": {
                "width": image.width,
                "height": image.height,
                "note": "The attached image is the whole display, scaled down. The same 0 to 1 fractions apply. Known password fields are painted black; other windows are not checked for them.",
            },
        }),
        image: Some(ToolImage {
            mime_type: image.mime_type.clone(),
            data: image.data.clone(),
        }),
    }
}

/// The conversation that made the call, from the verified identity and nothing the agent wrote.
fn conversation_of(context: Option<&WireToolContext>) -> Result<String, ToolError> {
    match context.map(|context| &context.principal) {
        Some(WireToolPrincipal::Conversation {
            conversation_id, ..
        }) => Ok(conversation_id.clone()),
        _ => Err(ToolError::new(
            ErrorCode::NotAllowed,
            Refusal::NotGranted.message(),
        )),
    }
}

fn refused(refusal: Refusal) -> ToolError {
    ToolError::new(ErrorCode::NotAllowed, refusal.message())
}

pub fn descriptors() -> Vec<ToolDescriptor> {
    vec![ToolDescriptor {
        name: READ_TOOL.to_owned(),
        title: None,
        description: "Look at the person's screen (the display their pointer is on) and describe it: the front app, the named \
             elements, and the words on screen, each with [x y width height] as 0 to 1 fractions of the display, plus an image of \
             the same display (long edge at most 1280). Exec's own windows are \
             left out; known password fields (from the front window's accessibility tree) are never described and are painted black in the image. Password fields in other windows are not scanned."
            .to_owned(),
        input_schema: json!({ "type": "object", "properties": {}, "additionalProperties": false }),
        effect: Effect::External,
        scope: None,
        timeout_ms: Some(TOOL_TIMEOUT_MS),
        max_in_flight: None,
        class: ToolClass::Call,
    }]
}

#[cfg(test)]
#[path = "tools_tests.rs"]
mod tests;
