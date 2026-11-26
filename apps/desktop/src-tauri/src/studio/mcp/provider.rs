//! Canvas tools for the app's single `ToolProvider` (`agent_tools.rs` routes only the `canvas_` prefix here).
//!
//! Ownership: the ToolRunner worker only waits. All real work runs in a spawned task that owns the existing
//! global Studio admission permit until the host/daemon work has settled, so a waiter timeout or a replaced
//! daemon connection never frees actual work early. The generation tools return promptly after begin; the paid job
//! runs under the shared generation owner, never under this permit.
use std::sync::mpsc;
use std::sync::Arc;
use std::time::{Duration, Instant};

use exec_daemon::wire::{WireToolContext, WireToolPrincipal};
use exec_mcp_protocol::tool::{ErrorCode, ToolDescriptor, ToolError, ToolOutcome};
use serde_json::{Map, Value};
use tauri::{AppHandle, Manager};

use super::activity::{publish_activity, ActivityState};
use super::drawing_retirement::Actors;
use super::identity::{call_deadline_for_tool, hidden_client_id};
use super::route::{declared_keys, kind, Kind};
use super::{builtin_schema, generation_call, host_call, native, schemas, video_call};
use crate::studio::{deadline::Deadline, state::StudioState};

pub struct StudioTools {
    app: AppHandle,
    drawing_actors: Arc<Actors>,
}

impl StudioTools {
    pub fn new(app: AppHandle) -> Self {
        Self {
            app,
            drawing_actors: Arc::default(),
        }
    }

    pub fn catalog(&self) -> Vec<ToolDescriptor> {
        schemas::descriptors()
    }

    pub fn instructions(&self) -> Option<String> {
        Some(super::INSTRUCTIONS.into())
    }

    /// `context` is the daemon-retained call context. A `canvas_` call without it is never served.
    pub fn call_with_context(
        &self,
        session: &str,
        context: Option<&WireToolContext>,
        tool: &str,
        arguments: Value,
        timeout: Duration,
    ) -> ToolOutcome {
        let Some(context) = context.cloned() else {
            return Err(not_allowed());
        };
        let Some(kind) = kind(tool) else {
            return Err(not_allowed());
        };
        let arguments = strict_top_level(tool, arguments)?;
        // Static public descriptors: answered before admission so the lookup never waits on, or counts
        // against, real canvas work.
        if let Some(schema) = builtin_schema::answer(tool, &arguments) {
            return Ok(schema);
        }
        let state = self.state()?;
        let permit = state
            .mcp_admission
            .clone()
            .try_acquire_owned()
            .map_err(|_| busy())?;
        let receipt = if context.external_owner.is_some() {
            super::work::Receipt::acquire(state.daemon.clone(), &context.call_id)
                .map_err(|error| super::errors::tool(&error))?
        } else {
            None
        };
        let until = call_deadline_for_tool(tool, timeout, None, 0)
            .map_err(|error| super::errors::tool(&error))?;
        let drawing = if tool == "canvas_apply"
            && arguments.get("name").and_then(Value::as_str) == Some("edit_drawing")
            && !arguments.contains_key("run_id")
            && matches!(context.principal, WireToolPrincipal::Conversation { .. })
        {
            let permit = crate::mcp_effect::capture();
            Some(
                self.drawing_actors
                    .admit(&state, session, || {
                        permit.as_ref().is_some_and(|permit| permit.live())
                    })
                    .map_err(|error| super::errors::tool(&error))?,
            )
        } else {
            None
        };
        let (reply, outcome) = mpsc::sync_channel(1);
        let (session, tool) = (session.to_owned(), tool.to_owned());
        let app = self.app.clone();
        tauri::async_runtime::spawn(super::work::scope(receipt, async move {
            let _permit = permit; // held until the real work settles, not until the waiter leaves
            let _drawing = drawing;
            let deadline = Deadline(until);
            let emit = move |name: &str, value: Value| {
                crate::studio::popout::emit_studio(&app, name, value);
            };
            // Admission (the global permit) is held: publish Started. Non-Canvas principals emit nothing.
            publish_activity(&emit, &context, &tool, ActivityState::Started);
            let result = match kind {
                Kind::Generation => {
                    generation_call::run(&state, &session, &context, &tool, arguments, deadline)
                        .await
                }
                Kind::Video => {
                    video_call::run(&state, &session, &context, &tool, arguments, deadline).await
                }
                Kind::Native => {
                    native::run(&state, &session, &context, &tool, arguments, deadline).await
                }
                Kind::Host => {
                    host_call::run(&state, &session, &context, &tool, arguments, deadline).await
                }
            };
            // The retained operation settled (success, failure or timeout inside the task).
            publish_activity(&emit, &context, &tool, ActivityState::Finished);
            let _ = reply.send(result);
        }));
        let wait = until.saturating_duration_since(Instant::now()).min(timeout);
        match outcome.recv_timeout(wait) {
            Ok(result) => result,
            Err(mpsc::RecvTimeoutError::Timeout) => Err(ToolError::new(
                ErrorCode::Timeout,
                "The canvas did not finish in time.",
            )),
            Err(mpsc::RecvTimeoutError::Disconnected) => Err(ToolError::new(
                ErrorCode::Internal,
                "The tool failed unexpectedly.",
            )),
        }
    }

    /// Runs on the socket reader: mark, never wait (contracts 10.3 `retire_session_clients`).
    pub fn session_ended(&self, session: &str) {
        if let Ok(state) = self.state() {
            let _ = state.retire_session_clients(&hidden_client_id(session));
            self.drawing_actors.end(&state, session);
        }
    }

    pub fn connection_ended(&self) {
        if let Ok(state) = self.state() {
            self.drawing_actors.close(&state);
        }
    }

    fn state(&self) -> Result<Arc<StudioState>, ToolError> {
        self.app
            .try_state::<Arc<StudioState>>()
            .map(|state| state.inner().clone())
            .ok_or_else(|| {
                ToolError::new(
                    ErrorCode::ProviderUnavailable,
                    "The Exec app is not open. Open Exec, then try again.",
                )
            })
    }
}

/// Native top-level strictness only: an object whose keys are all declared by the descriptor. The hub does not
/// validate arguments, and nested validation stays in the host's strict ToolDefs.
pub(super) fn strict_top_level(
    tool: &str,
    arguments: Value,
) -> Result<Map<String, Value>, ToolError> {
    let Value::Object(map) = arguments else {
        return Err(ToolError::new(
            ErrorCode::InvalidArguments,
            "Tool arguments must be an object.",
        ));
    };
    let declared = schemas::descriptors()
        .into_iter()
        .find(|item| item.name == tool)
        .map(|item| declared_keys(&item.input_schema))
        .unwrap_or_default();
    if let Some(unknown) = map.keys().find(|key| !declared.contains(key)) {
        return Err(unknown_argument(tool, unknown, &declared));
    }
    Ok(map)
}

/// Names the offending argument and the ones the tool accepts, so a model can correct itself in one step.
/// Only the caller's own key is echoed (shortened, name characters only); no project or session state is.
fn unknown_argument(tool: &str, key: &str, declared: &[String]) -> ToolError {
    let key: String = key
        .chars()
        .filter(|character| character.is_ascii_alphanumeric() || *character == '_')
        .take(40)
        .collect();
    ToolError::new(
        ErrorCode::InvalidArguments,
        format!(
            "{tool} does not take the argument `{key}`. It accepts: {}.",
            declared.join(", ")
        ),
    )
}

fn not_allowed() -> ToolError {
    ToolError::new(ErrorCode::NotAllowed, "This session's access is not valid.")
}
fn busy() -> ToolError {
    ToolError::new(ErrorCode::Busy, "The Exec app is busy. Try again shortly.")
}
#[cfg(test)]
#[path = "provider_tests.rs"]
mod tests;
