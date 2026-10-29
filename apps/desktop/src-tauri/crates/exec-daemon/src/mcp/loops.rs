//! The Loop tools an agent running a Loop Run can call: `loop_status`,
//! `loop_history`, and `loop_report`.
//!
//! Each tool starts from the Run named by the caller's verified capability.
//! Nothing an agent sends can name another Run, another Loop, or a person.

use std::sync::Arc;

use exec_domain::event_sink::EventSink;
use exec_domain::loops::verdict::Verdict;
use exec_domain::store::loops::{NextStep, ReportOutcome, ReportRequest};
use exec_domain::store::Store;
use exec_domain::{Clock, SystemClock};
use exec_mcp_hub::{Principal, Provider, ToolCall};
use exec_mcp_protocol::tool::{
    Effect, ErrorCode, Scope, ToolClass, ToolDescriptor, ToolError, ToolOutcome,
};
use serde_json::{json, Value};

#[path = "loops_arguments.rs"]
mod input;

pub(crate) struct LoopsProvider {
    store: Arc<Store>,
    clock: Arc<SystemClock>,
    events: Arc<dyn EventSink>,
    swarm: Option<exec_domain::orchestration::service::OrchestrationService>,
}

impl LoopsProvider {
    #[cfg(test)]
    pub(crate) fn new(
        store: Arc<Store>,
        clock: Arc<SystemClock>,
        events: Arc<dyn EventSink>,
    ) -> Arc<Self> {
        Arc::new(Self {
            store,
            clock,
            events,
            swarm: None,
        })
    }

    pub(crate) fn with_swarm(
        store: Arc<Store>,
        clock: Arc<SystemClock>,
        events: Arc<dyn EventSink>,
        swarm: exec_domain::orchestration::service::OrchestrationService,
    ) -> Arc<Self> {
        Arc::new(Self {
            store,
            clock,
            events,
            swarm: Some(swarm),
        })
    }
}

fn tool(
    name: &str,
    title: &str,
    description: &str,
    schema: Value,
    effect: Effect,
) -> ToolDescriptor {
    ToolDescriptor {
        name: name.into(),
        title: Some(title.into()),
        description: description.into(),
        input_schema: schema,
        effect,
        scope: Some(Scope::LoopRun),
        timeout_ms: Some(10_000),
        max_in_flight: Some(1),
        class: ToolClass::Call,
    }
}

fn failed(message: &str, details: Value) -> ToolError {
    ToolError::new(ErrorCode::ToolFailed, message).with_details(details)
}

impl Provider for LoopsProvider {
    fn id(&self) -> &str {
        "loops"
    }

    fn catalog(&self) -> Vec<ToolDescriptor> {
        let none = json!({ "type": "object", "properties": {}, "additionalProperties": false });
        vec![
            tool(
                "loop_status",
                "Loop status",
                "What this Run is for: the goal, which Run this is, the time left, the plan, and what the previous Run said.",
                none,
                Effect::Read,
            ),
            tool(
                "loop_history",
                "Loop history",
                "What earlier pursuits of this Loop did, newest first, with their results and reports.",
                json!({
                    "type": "object",
                    "properties": { "limit": { "type": "integer", "minimum": 1, "maximum": 10 } },
                    "additionalProperties": false
                }),
                Effect::Read,
            ),
            tool(
                "loop_report",
                "Report the result",
                "Say how this Run ended: achieved when the goal is met and verified, continue with what the next Run should do first, or blocked with your question.",
                json!({
                    "type": "object",
                    "properties": {
                        "status": { "type": "string", "enum": ["achieved", "continue", "blocked"] },
                        "summary": { "type": "string", "minLength": 1, "maxLength": 4096 },
                        "report": { "type": "string", "maxLength": 65536 }
                    },
                    "required": ["status", "summary"],
                    "additionalProperties": false
                }),
                Effect::Write,
            ),
        ]
    }

    fn call(&self, call: ToolCall) -> ToolOutcome {
        let Principal::Conversation(scope) = &call.principal else {
            return Err(ToolError::new(
                ErrorCode::NotAllowed,
                "This tool is not available to this session.",
            ));
        };
        if !self.store.conversation_controls_loop_run(
            &super::authority::stored_scope(scope),
            self.clock.now_millis(),
        ) {
            return Err(ToolError::new(
                ErrorCode::NotAllowed,
                "This tool is not available to this session.",
            ));
        }
        let Some(run_id) = scope.run_id.as_deref() else {
            return Err(ToolError::new(
                ErrorCode::NotAllowed,
                "This tool is not available to this session.",
            ));
        };
        let unavailable = |_: String| {
            ToolError::new(
                ErrorCode::Internal,
                "Exec could not read this Loop right now.",
            )
        };
        match call.tool.as_str() {
            "loop_status" => {
                input::status(&call.arguments)?;
                match self
                    .store
                    .loop_status(&scope.user_id, run_id)
                    .map_err(unavailable)?
                {
                    Some(status) => Ok(json!(status).into()),
                    None => Err(ToolError::new(
                        ErrorCode::NotFound,
                        "This Run is not part of a Loop.",
                    )),
                }
            }
            "loop_history" => {
                let limit = input::history(&call.arguments)?;
                match self
                    .store
                    .loop_history(&scope.user_id, run_id, limit)
                    .map_err(unavailable)?
                {
                    Some(pursuits) => Ok(json!({ "pursuits": pursuits }).into()),
                    None => Err(ToolError::new(
                        ErrorCode::NotFound,
                        "This Run is not part of a Loop.",
                    )),
                }
            }
            "loop_report" => self.report(&scope.user_id, run_id, &call.arguments),
            _ => Err(ToolError::new(ErrorCode::NotFound, "No such tool.")),
        }
    }
}

impl LoopsProvider {
    fn report(&self, user_id: &str, run_id: &str, arguments: &Value) -> ToolOutcome {
        let invalid = |message: &str| ToolError::new(ErrorCode::InvalidArguments, message);
        let args = input::report(arguments)?;
        let status = Verdict::parse(&args.status)
            .ok_or_else(|| invalid("status must be achieved, continue, or blocked."))?;
        if let Some(swarm) = &self.swarm {
            swarm.settle_workers();
        }
        let summary = args.summary.as_str();
        let report = args.report.as_deref();
        let outcome = self
            .store
            .report_loop_run(&ReportRequest {
                user_id,
                run_id,
                status,
                summary,
                report,
                now_ms: self.clock.now_millis(),
                home: std::env::var("HOME").ok().as_deref(),
            })
            .map_err(|_| {
                ToolError::new(
                    ErrorCode::Internal,
                    "Exec could not record this report. Try again.",
                )
            })?;
        match outcome {
            ReportOutcome::Accepted(accepted) => {
                exec_domain::orchestration::events::notify_loop_run_changed(self.events.as_ref(), run_id);
                exec_domain::event_sink::emit(
                    self.events.as_ref(),
                    exec_domain::event_sink::EventScope::Everyone,
                    "exec://loops-changed",
                    (),
                );
                let (next, message) = match accepted.next {
                    NextStep::Stop => (
                        "stop",
                        "Report recorded. This Run is finished. Do not call more tools. End your turn with one sentence.",
                    ),
                    NextStep::KeepWorking => ("keep_working", "Keep working."),
                    NextStep::WaitForPerson => (
                        "wait_for_person",
                        "Report recorded. A person will be asked. Do not call more tools. End your turn with one sentence.",
                    ),
                };
                let mut result = json!({
                    "accepted": true,
                    "status": accepted.status.as_str(),
                    "next": next,
                    "message": message,
                });
                if accepted.replay {
                    result["alreadyReported"] = json!(true);
                }
                Ok(result.into())
            }
            ReportOutcome::PlanUnavailable => Ok(json!({"accepted": false, "next": "keep_working", "message": "The required plan cannot be read. Restore a valid plan.md and verify its status is done before reporting achieved."}).into()),
            ReportOutcome::PlanOpen { done, total } => Ok(json!({
                "accepted": false,
                "status": "continue",
                "next": "keep_working",
                "message": format!("plan.md still has {} of {total} items open. Continue with the next unchecked item.", total.saturating_sub(done)),
                "plan": { "done": done, "total": total },
            })
            .into()),
            ReportOutcome::Outstanding(outstanding) => Err(failed(
                "Child work is still running for this Run. Wait for it to finish, then report.",
                json!({
                    "code": "children_outstanding",
                    "queued": outstanding.queued,
                    "admitting": outstanding.admitting,
                    "running": outstanding.running,
                }),
            )),
            ReportOutcome::AlreadyReported(earlier) => Err(failed(
                "This Run already reported a different result.",
                json!({ "code": "already_reported", "status": earlier.as_str() }),
            )),
            ReportOutcome::NotLive => Err(failed(
                "This Run is no longer live.",
                json!({ "code": "run_not_live" }),
            )),
            ReportOutcome::Invalid(message) => Err(invalid(message)),
        }
    }
}
