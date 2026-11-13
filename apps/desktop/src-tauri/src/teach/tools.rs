//! The tools an agent teaches with: `explain_step`, `explain_end` and `screen_read`.
//!
//! Why these are scoped: every other tool an agent has changes Exec or reads the world quietly.
//! These put marks on the person's screen and make Exec speak, so they work only for the
//! conversation that was just asked something by voice (a grant, see `grants`), are listed as
//! acting on the outside world so external clients are refused unless allowed, and never edit files.

use std::time::Duration;

use exec_daemon::wire::{WireToolContext, WireToolPrincipal};
use exec_mcp_protocol::tool::{
    Effect, ErrorCode, ToolClass, ToolDescriptor, ToolError, ToolImage, ToolOutcome, ToolOutput,
};
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Emitter, Manager};

use super::grants::Refusal;
use super::schemas;
use super::state::{emit_end, emit_step, TeachState, CONSOLE, LESSON_KEPT_EVENT};
use crate::screen::guard::Reading;

pub const STEP_TOOL: &str = "explain_step";
pub const END_TOOL: &str = "explain_end";
pub const READ_TOOL: &str = "screen_read";
const TOOL_TIMEOUT_MS: u64 = 10_000;
const SAVED_NOTE: &str = "The lesson is saved in this chat's results as a draft, where the person can open it again in its own tab.";
const NOT_SAVED_NOTE: &str =
    "The lesson played but could not be saved, so it cannot be opened again.";

pub const INSTRUCTIONS: &str = concat!(
    "screen_read looks at the person's screen and answers with text (what is named, what is written, and where, as fractions of the display) and one picture of the same display. ",
    "Call it before teaching about what is on their screen. ",
    "Anchor steps to {\"type\":\"board\"} when the person asks for the board, a drawing or a diagram, even if you read the screen to understand it. ",
    "Anchor to the frameId it returns only when the person asks for marks directly on their screen. ",
    "Each op is flat: `op` names it, and geometry is arrays (at/from/to [x,y], rect [x,y,w,h]). ",
    "explain_step and explain_end teach by voice, and only when the person asked you something by voice and the request says they can be taught. ",
    "Each explain_step is one spoken sentence (`say`, under 400 characters) and the marks drawn while it is spoken. ",
    "Write `say` the way a warm, patient tutor talks: plain words and contractions, one idea per step that builds on the last, \
     an everyday analogy when it helps, never a description of the drawing. ",
    "Give each idea its own area of the board, keep every text and label clear of lines, boxes and arrows, \
     and run an arrow from the edge of one shape to the edge of the next, never through words. ",
    "Steps play in order as you add them, so add the first one early. Call explain_end when the lesson is complete. ",
    "Teaching never edits files. If a tool says teaching is not available, answer in text."
);

pub struct ExplainTools {
    app: AppHandle,
}

impl ExplainTools {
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
        tool == STEP_TOOL || tool == END_TOOL || tool == READ_TOOL
    }

    pub fn call_with_context(
        &self,
        context: Option<&WireToolContext>,
        tool: &str,
        arguments: Value,
        _timeout: Duration,
    ) -> ToolOutcome {
        let Some(args) = arguments.as_object() else {
            return Err(ToolError::new(
                ErrorCode::InvalidArguments,
                "Tool arguments must be an object.",
            ));
        };
        let conversation = conversation_of(context)?;
        let state = self.app.try_state::<TeachState>().ok_or_else(|| {
            ToolError::new(
                ErrorCode::ProviderUnavailable,
                "The Exec app is not open. Open Exec, then try again.",
            )
        })?;
        let value = match tool {
            STEP_TOOL => self.step(&state, &conversation, args)?,
            END_TOOL => self.end(&state, &conversation, context)?,
            READ_TOOL => return self.look(&state, &conversation),
            _ => {
                return Err(ToolError::new(
                    ErrorCode::NotFound,
                    "Unknown teaching tool.",
                ))
            }
        };
        Ok(ToolOutput::from(value))
    }

    fn step(
        &self,
        state: &TeachState,
        conversation: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, ToolError> {
        let step = args
            .get("step")
            .filter(|step| step.is_object())
            .ok_or_else(|| {
                ToolError::new(
                    ErrorCode::InvalidArguments,
                    "explain_step needs a `step` object.",
                )
            })?;
        let title = args.get("title").and_then(Value::as_str);
        let accepted = state
            .with(|grants, now| grants.add_step(conversation, step.clone(), title, now))
            .map_err(refused)?;
        emit_step(&self.app, conversation, &accepted);
        Ok(
            json!({ "queued": true, "index": accepted.index, "note": "It plays after the steps before it. Add the next step, or call explain_end." }),
        )
    }

    /// Look at the screen for this lesson. The grant is checked first, so nothing is captured for a
    /// conversation that may not teach.
    fn look(&self, state: &TeachState, conversation: &str) -> Result<ToolOutput, ToolError> {
        state
            .with(|grants, now| grants.require(conversation, now))
            .map_err(refused)?;
        #[cfg(target_os = "macos")]
        {
            let reading =
                crate::screen::read::read_screen(|id, display| state.insert_frame(id, display))
                    .map_err(|message| ToolError::new(ErrorCode::ToolFailed, message))?;
            state
                .with(|grants, now| grants.note_frame(conversation, &reading.frame.id, now))
                .map_err(refused)?;
            Ok(read_output(&reading))
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = state;
            Err(ToolError::new(
                ErrorCode::ToolFailed,
                "Looking at the screen is not available on this computer.",
            ))
        }
    }

    fn end(
        &self,
        state: &TeachState,
        conversation: &str,
        context: Option<&WireToolContext>,
    ) -> Result<Value, ToolError> {
        let finished = state
            .with(|grants, now| grants.finish(conversation, now))
            .map_err(refused)?;
        emit_end(&self.app, conversation, &finished);
        let owner = state
            .navigation
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .owner();
        // Keeping the lesson is a bonus: a lesson that played is never reported as failed for it.
        let saved = match super::save::save(&self.app, context, &finished) {
            Ok(lesson) => {
                let mut navigation = state
                    .navigation
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                if owner.as_ref().is_some_and(|owner| {
                    owner.current(&self.app)
                        && navigation.remember_lesson(owner, conversation, lesson)
                }) {
                    let _ = self.app.emit_to(
                        CONSOLE,
                        LESSON_KEPT_EVENT,
                        json!({ "conversationId": conversation }),
                    );
                }
                true
            }
            Err(error) => {
                eprintln!("[teach] lesson not saved: {}", error.code);
                false
            }
        };
        Ok(json!({
            "finished": true,
            "steps": finished.steps,
            "saved": saved,
            "note": if saved { SAVED_NOTE } else { NOT_SAVED_NOTE },
        }))
    }
}

/// The reading as text, and the picture as an MCP image block: pixels never go in the text.
pub(super) fn read_output(reading: &Reading) -> ToolOutput {
    let image = &reading.image;
    ToolOutput {
        value: json!({
            "frameId": reading.frame.id,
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
    let code = match refusal {
        Refusal::Invalid(_) => ErrorCode::InvalidArguments,
        Refusal::NotGranted | Refusal::Stopped => ErrorCode::NotAllowed,
    };
    ToolError::new(code, refusal.message())
}

pub fn descriptors() -> Vec<ToolDescriptor> {
    let tool = |name: &str, description: &str, schema: Value| ToolDescriptor {
        name: name.to_owned(),
        title: None,
        description: description.to_owned(),
        input_schema: schema,
        effect: Effect::External,
        scope: None,
        timeout_ms: Some(TOOL_TIMEOUT_MS),
        max_in_flight: None,
        class: ToolClass::Call,
    };
    vec![
        tool(
            STEP_TOOL,
            &schemas::step_description(),
            json!({
                "type": "object",
                "properties": {
                    "title": { "type": "string", "description": "Lesson title. Used with the first step only." },
                    "step": {
                        "type": "object",
                        "properties": {
                            "id": { "type": "string", "description": "Lowercase letters, digits and dashes, unique in the lesson." },
                            "say": { "type": "string", "description": "What Exec says aloud for this step. One or two plain sentences." },
                            "anchor": { "type": "object", "description": "{\"type\":\"board\"} (default) or {\"type\":\"frame\",\"frameId\":\"...\"}." },
                            "ops": { "type": "array", "maxItems": 24, "items": schemas::op_schema() },
                            "expect": { "type": "object", "description": "Optional: {\"click\":{\"rect\":[x,y,w,h]}} the person is expected to click." },
                            "clear": { "type": "string", "enum": ["step", "end", "keep"], "description": "When the marks leave. Default `end`." }
                        },
                        "required": ["id", "say", "anchor", "ops"],
                        "additionalProperties": false
                    }
                },
                "required": ["step"],
                "additionalProperties": false
            }),
        ),
        tool(
            READ_TOOL,
            "Look at the person's screen (the display their pointer is on) and describe it: the front app, the named \
             elements, and the words on screen, each with [x y width height] as 0 to 1 fractions of the display, plus an image of \
             the same display (long edge at most 1280). Returns a frameId, used only to anchor explain_step marks directly on their screen; a request for the board still uses the board anchor. Exec's own windows are \
             left out; known password fields (from the front window's accessibility tree) are never described and are painted black in the image. Password fields in other windows are not scanned.",
            json!({ "type": "object", "properties": {}, "additionalProperties": false }),
        ),
        tool(
            END_TOOL,
            "Finish the lesson. Wait until every explain_step has returned queued: true, then call this. Do not call it in parallel with a step.",
            json!({ "type": "object", "properties": {}, "additionalProperties": false }),
        ),
    ]
}

#[cfg(test)]
#[path = "tools_tests.rs"]
mod tests;
