//! Checked note writes. Root context and receipt identity come from the host.

use exec_mcp_hub::ToolCall;
use exec_mcp_protocol::tool::{ErrorCode, ToolError, ToolOutcome};
use exec_memory_protocol::{
    Actor, CheckedWrite, DecisionAction, MemoryOp, MemoryScopeKind, RawDraft, RefusedReason,
    RememberOutcome, Via,
};

use super::provider::MemoryProvider;
use super::provider_inputs::{
    invalid, optional_bool, optional_string, optional_string_list, parse_decision, read_ref,
    reject_unknown, string_list,
};
use super::provider_output::{remember_output, successful_write};

impl MemoryProvider {
    pub(super) fn handle_remember(&self, call: ToolCall) -> ToolOutcome {
        let args = &call.arguments;
        if args.get("scope_id").is_some() {
            return Err(invalid("Project scope is bound to the current session"));
        }
        reject_unknown(
            args,
            &[
                "title",
                "lines",
                "labels",
                "applies_when",
                "refs",
                "scope",
                "decision",
                "read_token",
                "expected_revision",
                "expected_content_hash",
                "dry_run",
            ],
        )?;
        let decision = parse_decision(args)?;
        let status_only = decision.as_ref().is_some_and(|decision| {
            matches!(
                decision.action,
                DecisionAction::Archive | DecisionAction::Restore | DecisionAction::Skip
            )
        });
        if decision.as_ref().is_some_and(|decision| {
            matches!(
                decision.action,
                DecisionAction::Archive | DecisionAction::Restore
            ) && decision.target_id.is_none()
        }) {
            return Err(invalid("A status change requires decision.target_id"));
        }
        let title = optional_string(args, "title")?.unwrap_or_default();
        let lines = if status_only {
            optional_string_list(args, "lines")?
        } else {
            string_list(args, "lines")?
        };
        if !status_only && title.is_empty() {
            return Err(invalid("Missing 'title'"));
        }
        let scope_kind = match args.get("scope").and_then(|value| value.as_str()) {
            Some("project") => MemoryScopeKind::Project,
            Some("personal") | Some("global") => MemoryScopeKind::UserGlobal,
            _ => return Err(invalid("'scope' must be personal or project")),
        };
        let scope_id = if scope_kind == MemoryScopeKind::Project {
            let Some(project) = self.get_session_project(&call.session) else {
                return remember_output(RememberOutcome::Refused {
                    reason: RefusedReason::NoProject,
                });
            };
            if self.get_session_checkout(&call.session).is_none() {
                return remember_output(RememberOutcome::Refused {
                    reason: RefusedReason::NoProject,
                });
            }
            Some(project)
        } else {
            None
        };
        let labels = optional_string_list(args, "labels")?;
        let refs = optional_string_list(args, "refs")?;
        let applies_when = optional_string(args, "applies_when")?;
        let dry_run = optional_bool(args, "dry_run")?;
        let context = CheckedWrite {
            checkout: self.get_session_checkout(&call.session),
            read_ref: read_ref(args)?,
            operation_id: format!("memory_{}", uuid::Uuid::new_v4()),
            dry_run,
        };
        let reserving = !dry_run
            && !decision
                .as_ref()
                .is_some_and(|decision| decision.action == DecisionAction::Skip);
        if reserving
            && !self.reserve_session_write(&call.session, self.configured_session_write_cap()?)
        {
            return remember_output(RememberOutcome::Refused {
                reason: RefusedReason::SessionCap,
            });
        }
        let judge_model = if self
            .external_policy(&call)
            .is_some_and(|policy| !policy.allow_external)
        {
            None
        } else {
            self.resolved_judge_model()
        };
        let operation = MemoryOp::IntakePrepare {
            context: Some(context),
            draft: RawDraft {
                title,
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
            judge_model,
        };
        let outcome = self.drive_intake(operation, &call);
        if reserving {
            self.finish_session_write(&call.session, outcome.as_ref().is_ok_and(successful_write));
        }
        remember_output(outcome?)
    }

    pub(super) fn configured_session_write_cap(&self) -> Result<u32, ToolError> {
        match self.note_query(MemoryOp::GetMemorySettings)? {
            exec_memory_protocol::MemoryResult::MemorySettings(settings) => {
                Ok(settings.agent_session_write_cap)
            }
            _ => Err(ToolError::new(ErrorCode::ToolFailed, "Unexpected result")),
        }
    }
}
