//! Operation handlers for MemoryProvider MCP tools.

use exec_mcp_hub::ToolCall;
use exec_mcp_protocol::tool::{ErrorCode, ToolError, ToolOutcome, ToolOutput};
use exec_memory_protocol::{
    Actor, FeedbackRating, MemoryMutationAuthority, MemoryOp, MemoryResult, MemoryScopeKind,
    MemoryStatus, RawDraft, RefusedReason, RememberOutcome, Via,
};
use serde_json::json;

use super::provider::MemoryProvider;
use super::provider_inputs::{optional_string, optional_string_list, parse_decision, string_list};

impl MemoryProvider {
    pub(super) fn handle_get(&self, call: ToolCall) -> ToolOutcome {
        let memory_id = call
            .arguments
            .get("memory_id")
            .and_then(|v| v.as_str())
            .ok_or_else(|| ToolError::new(ErrorCode::InvalidArguments, "Missing 'memory_id'"))?;

        let bound_project = self.get_session_project(&call.session);

        // Disallow cross-project scope override
        if let Some(arg_proj) = call.arguments.get("project_id").and_then(|v| v.as_str()) {
            if bound_project.as_deref() != Some(arg_proj) {
                return Err(ToolError::new(
                    ErrorCode::InvalidArguments,
                    "Cross-project memory access denied",
                ));
            }
        }
        let project_id = bound_project;

        let op = MemoryOp::GetMemory {
            memory_id: memory_id.into(),
            project_id,
        };
        let result = tokio::task::block_in_place(|| self.runtime.block_on(self.manager.query(op)))
            .map_err(|e| ToolError::new(ErrorCode::ToolFailed, e.message))?;

        match result {
            MemoryResult::GetMemory(mut detail) if detail.memory.status == MemoryStatus::Active => {
                // Evidence quotes past sessions, possibly from other projects, and
                // feedback is the person's own. Agents receive only the memory.
                detail.evidence.clear();
                detail.person_feedback = None;
                Ok(ToolOutput::from(serde_json::to_value(detail).map_err(
                    |e| ToolError::new(ErrorCode::ToolFailed, e.to_string()),
                )?))
            }
            MemoryResult::GetMemory(_) => {
                Err(ToolError::new(ErrorCode::NotFound, "Memory not found"))
            }
            _ => Err(ToolError::new(ErrorCode::ToolFailed, "Unexpected result")),
        }
    }

    pub(super) fn handle_remember(&self, call: ToolCall) -> ToolOutcome {
        let args = &call.arguments;
        if args.get("scope_id").is_some() {
            return Err(ToolError::new(
                ErrorCode::InvalidArguments,
                "Project scope is bound to the current session",
            ));
        }
        let title = args
            .get("title")
            .and_then(|v| v.as_str())
            .ok_or_else(|| ToolError::new(ErrorCode::InvalidArguments, "Missing 'title'"))?;
        let lines = string_list(args, "lines")?;
        let labels = optional_string_list(args, "labels")?;
        let refs = optional_string_list(args, "refs")?;
        let applies_when = optional_string(args, "applies_when")?;
        let scope_kind = match args.get("scope").and_then(|value| value.as_str()) {
            Some("project") => MemoryScopeKind::Project,
            Some("global") => MemoryScopeKind::UserGlobal,
            _ => {
                return Err(ToolError::new(
                    ErrorCode::InvalidArguments,
                    "'scope' must be project or global",
                ))
            }
        };

        let scope_id = if scope_kind == MemoryScopeKind::Project {
            Some(self.get_session_project(&call.session).ok_or_else(|| {
                ToolError::new(
                    ErrorCode::InvalidArguments,
                    "Cannot save a project memory without a bound project",
                )
            })?)
        } else {
            None
        };
        let decision = parse_decision(args)?;
        let cap = self.configured_session_write_cap()?;
        if !self.reserve_session_write(&call.session, cap) {
            return remember_output(RememberOutcome::Refused {
                reason: RefusedReason::SessionCap,
            });
        }

        let op = MemoryOp::IntakePrepare {
            draft: RawDraft {
                title: title.into(),
                lines,
                labels,
                applies_when,
                refs,
                scope_kind,
                scope_id,
            },
            actor: Actor::agent(self.get_session_harness(&call.session)),
            via: Via::Mcp,
            decision,
            judge_model: self.resolved_judge_model(),
        };
        let outcome = self.drive_intake(op);
        self.finish_session_write(&call.session, outcome.as_ref().is_ok_and(successful_write));
        let outcome = outcome?;
        remember_output(outcome)
    }

    pub(super) fn handle_feedback(&self, call: ToolCall) -> ToolOutcome {
        let memory_id = call
            .arguments
            .get("memory_id")
            .and_then(|v| v.as_str())
            .ok_or_else(|| ToolError::new(ErrorCode::InvalidArguments, "Missing 'memory_id'"))?;
        let rating_str = call
            .arguments
            .get("rating")
            .and_then(|v| v.as_str())
            .ok_or_else(|| ToolError::new(ErrorCode::InvalidArguments, "Missing 'rating'"))?;
        let rating = match rating_str {
            "helpful" => FeedbackRating::Helpful,
            "unhelpful" => FeedbackRating::Harmful,
            _ => {
                return Err(ToolError::new(
                    ErrorCode::InvalidArguments,
                    "Invalid 'rating'",
                ))
            }
        };
        let note = call
            .arguments
            .get("note")
            .and_then(|v| v.as_str())
            .map(String::from);
        let authority = self.bound_project_authority(&call.session)?;

        let op = MemoryOp::SubmitFeedback {
            memory_id: memory_id.into(),
            rating,
            note,
            authority,
        };
        tokio::task::block_in_place(|| self.runtime.block_on(self.manager.query(op)))
            .map_err(mutation_error)?;

        Ok(ToolOutput::from(json!({ "status": "recorded" })))
    }

    pub(super) fn handle_trajectory_outcome(&self, call: ToolCall) -> ToolOutcome {
        let outcome = call
            .arguments
            .get("outcome")
            .and_then(|v| v.as_str())
            .ok_or_else(|| ToolError::new(ErrorCode::InvalidArguments, "Missing 'outcome'"))?;
        let trajectory_id = call
            .arguments
            .get("trajectory_id")
            .and_then(|v| v.as_str())
            .map(String::from);
        let summary = call
            .arguments
            .get("summary")
            .and_then(|v| v.as_str())
            .map(String::from);
        let authority = self.bound_project_authority(&call.session)?;

        let op = MemoryOp::UpdateTrajectoryOutcome {
            trajectory_id: trajectory_id.clone(),
            session_id: Some(call.session.clone()),
            outcome: outcome.to_string(),
            summary: summary.clone(),
            authority,
        };

        let result = tokio::task::block_in_place(|| self.runtime.block_on(self.manager.query(op)))
            .map_err(mutation_error)?;

        let recorded_id = match result {
            MemoryResult::UpdateTrajectoryOutcome { trajectory_id: id } => id,
            _ => trajectory_id.unwrap_or_default(),
        };

        Ok(ToolOutput::from(json!({
            "status": "recorded",
            "trajectory_id": recorded_id,
            "outcome": outcome,
            "summary": summary.unwrap_or_default()
        })))
    }
}

impl MemoryProvider {
    fn bound_project_authority(&self, session: &str) -> Result<MemoryMutationAuthority, ToolError> {
        let project_id = self.get_session_project(session).ok_or_else(|| {
            ToolError::new(
                ErrorCode::NotAllowed,
                "This session is not bound to a project",
            )
        })?;
        Ok(MemoryMutationAuthority::BoundProject { project_id })
    }

    fn configured_session_write_cap(&self) -> Result<u32, ToolError> {
        let result = tokio::task::block_in_place(|| {
            self.runtime
                .block_on(self.manager.query(MemoryOp::GetMemorySettings))
        })
        .map_err(|error| ToolError::new(ErrorCode::ToolFailed, error.message))?;
        let MemoryResult::MemorySettings(settings) = result else {
            return Err(ToolError::new(ErrorCode::ToolFailed, "Unexpected result"));
        };
        Ok(settings.agent_session_write_cap)
    }
}

fn mutation_error(error: exec_domain::reliability::ServiceError) -> ToolError {
    let code = if error.code == "unauthorized" {
        ErrorCode::NotAllowed
    } else {
        ErrorCode::ToolFailed
    };
    ToolError::new(code, error.message)
}

fn successful_write(outcome: &RememberOutcome) -> bool {
    matches!(
        outcome,
        RememberOutcome::Created { .. }
            | RememberOutcome::Extended { .. }
            | RememberOutcome::Replaced { .. }
    )
}

fn remember_output(outcome: RememberOutcome) -> Result<ToolOutput, ToolError> {
    let message = match &outcome {
        RememberOutcome::Created { .. } => "Saved.".to_string(),
        RememberOutcome::Extended { added_lines, .. } => format!(
            "Added {} new line{} to an existing memory.",
            added_lines.len(),
            if added_lines.len() == 1 { "" } else { "s" }
        ),
        RememberOutcome::Confirmed { .. } => "Already known. Nothing changed.".to_string(),
        RememberOutcome::Replaced { .. } => "Saved the newer memory.".to_string(),
        RememberOutcome::BlockedArchived { archived_at, .. } => format!(
            "The user archived this on {}. Do not retry.",
            chrono::DateTime::from_timestamp(*archived_at, 0)
                .map(|time| time.format("%b %-d").to_string())
                .unwrap_or_else(|| "an earlier date".to_string())
        ),
        RememberOutcome::NeedsDecision { .. } => {
            "Similar memories exist. Call again with decision: skip, append, replace or new."
                .to_string()
        }
        RememberOutcome::Refused { reason } => match reason {
            RefusedReason::Sensitive => {
                "This memory contains sensitive data and was not saved.".to_string()
            }
            RefusedReason::InvalidForm(message) => message.clone(),
            RefusedReason::SessionCap => "The session save limit has been reached.".to_string(),
            RefusedReason::Unavailable => {
                "Memory is unavailable right now. Try again later.".to_string()
            }
        },
    };
    let mut value = serde_json::to_value(outcome)
        .map_err(|error| ToolError::new(ErrorCode::ToolFailed, error.to_string()))?;
    value
        .as_object_mut()
        .expect("RememberOutcome serializes to an object")
        .insert("message".into(), json!(message));
    Ok(ToolOutput::from(value))
}
