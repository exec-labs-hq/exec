//! The swarm tools an agent in a tree can call. Each starts from the agent its
//! verified capability names, so nothing an agent sends can claim another's place.

mod arguments;
mod descriptors;
mod instructions;
mod lead_arguments;
mod refusals;
mod replies;
mod report;
mod runtime;
mod sources;
mod wire;

#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Instant;

use exec_domain::orchestration::notifier::Canceller;
use exec_domain::orchestration::refusal::ServiceRefusal;
use exec_domain::orchestration::service::OrchestrationService;
use exec_domain::{Clock, SystemClock};
use exec_mcp_hub::{OrchestrationAccess, Principal, Provider, ToolCall};
use exec_mcp_protocol::tool::{ErrorCode, ToolDescriptor, ToolError, ToolOutcome};
use serde_json::Value;

use lead_arguments::LeaseCall;
use refusals::refused;

pub(crate) use wire::register;

pub(crate) struct OrchestrationProvider {
    service: OrchestrationService,
    external_store: Option<Arc<exec_domain::store::Store>>,
    clock: Arc<SystemClock>,
    /// The parked waits, so a cancelled call can end its own.
    waits: Mutex<HashMap<String, Canceller>>,
}

impl OrchestrationProvider {
    #[cfg(test)]
    pub(crate) fn new(service: OrchestrationService, clock: Arc<SystemClock>) -> Arc<Self> {
        Arc::new(Self {
            service,
            external_store: None,
            clock,
            waits: Mutex::new(HashMap::new()),
        })
    }

    pub(crate) fn with_external_store(
        service: OrchestrationService,
        clock: Arc<SystemClock>,
        store: Arc<exec_domain::store::Store>,
    ) -> Arc<Self> {
        Arc::new(Self {
            service,
            clock,
            external_store: Some(store),
            waits: Mutex::new(HashMap::new()),
        })
    }

    fn waits(&self) -> MutexGuard<'_, HashMap<String, Canceller>> {
        self.waits
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn dispatch(
        &self,
        call: &ToolCall,
        conversation: &str,
        cancelled: &AtomicBool,
    ) -> Result<Value, ServiceRefusal> {
        let now = self.clock.now_millis();
        let service = &self.service;
        match call.tool.as_str() {
            "orchestration_send" => {
                let outgoing = arguments::send(&call.arguments)?;
                let receipt = service.send(conversation, &outgoing, None, now)?;
                Ok(replies::sent(&receipt))
            }
            "orchestration_wait" => {
                let request = arguments::wait(&call.arguments)?;
                let outcome = service.wait(conversation, &request, |canceller| {
                    self.waits().insert(call.call_id.clone(), canceller.clone());
                    // A cancel can precede registration. The hub token retains it;
                    // cancellation after registration reaches the stored handle.
                    if cancelled.load(Ordering::Acquire) || Instant::now() >= call.deadline {
                        canceller.cancel();
                    }
                });
                self.waits().remove(&call.call_id);
                Ok(replies::wait(&outcome?))
            }
            "orchestration_status" => {
                let query = lead_arguments::status(&call.arguments)?;
                Ok(replies::status(&service.status(
                    conversation,
                    &query,
                    now,
                )?))
            }
            "orchestration_report" => {
                let (id, offset) = report::arguments(&call.arguments)?;
                Ok(report::reply(&service.report(conversation, &id, offset)?))
            }
            "orchestration_catalog" => {
                arguments::none(&call.arguments)?;
                Ok(replies::catalog(&service.catalog(conversation, now)?))
            }
            "orchestration_delegate" => {
                let request = lead_arguments::delegate(&call.arguments)?;
                Ok(replies::delegate(&service.delegate(
                    conversation,
                    &request,
                    now,
                )?))
            }
            "orchestration_stop" => {
                let stop = lead_arguments::stop(&call.arguments)?;
                Ok(replies::stop(&service.stop(
                    conversation,
                    &stop.target,
                    stop.mode,
                    now,
                )?))
            }
            "orchestration_lease" => match lead_arguments::lease(&call.arguments)? {
                LeaseCall::Action(action) => {
                    Ok(replies::lease(&service.lease(conversation, action, now)?))
                }
                LeaseCall::Promote { winner_path } => Ok(replies::promoted(&service.promote(
                    conversation,
                    &winner_path,
                    now,
                )?)),
            },
            _ => Err(ServiceRefusal::new("not_found")),
        }
    }
}

impl Provider for OrchestrationProvider {
    fn id(&self) -> &str {
        "orchestration"
    }

    fn catalog(&self) -> Vec<ToolDescriptor> {
        descriptors::all()
    }

    /// A member reads what every agent in a tree needs. A lead reads that and what it adds.
    /// The top-level agent has no parent, so it reads its own part in place of the member's.
    fn instructions_for(&self, principal: &Principal) -> Option<String> {
        if matches!(principal, Principal::ExternalClient(_)) {
            return Some(format!(
                "{}\n{}",
                instructions::TOP_LEVEL,
                instructions::DELEGATE
            ));
        }
        let Principal::Conversation(scope) = principal else {
            return None;
        };
        let member = if matches!(
            scope.orchestration,
            OrchestrationAccess::Member | OrchestrationAccess::Delegate
        ) && self
            .service
            .is_personal_worker(&scope.user_id, &scope.conversation_id)
        {
            instructions::PERSONAL_MEMBER
        } else {
            instructions::MEMBER
        };
        match scope.orchestration {
            OrchestrationAccess::Delegate
                if self
                    .service
                    .is_personal_root(&scope.user_id, &scope.conversation_id) =>
            {
                Some(instructions::PERSONAL.to_string())
            }
            OrchestrationAccess::Member => Some(member.to_string()),
            OrchestrationAccess::Delegate if self.service.is_top_level(&scope.conversation_id) => {
                Some(format!(
                    "{}\n{}",
                    instructions::TOP_LEVEL,
                    instructions::DELEGATE
                ))
            }
            OrchestrationAccess::Delegate => {
                Some(format!("{}\n{}", member, instructions::DELEGATE))
            }
            _ => None,
        }
    }

    fn call(&self, call: ToolCall) -> ToolOutcome {
        self.call_with_cancellation(call, Arc::new(AtomicBool::new(false)))
    }

    fn call_with_cancellation(&self, call: ToolCall, cancelled: Arc<AtomicBool>) -> ToolOutcome {
        let policy = match &call.principal {
            Principal::ExternalClient(scope) => Some(scope.policy.clone()),
            Principal::Conversation(scope) => self.external_store.as_ref().and_then(|store| {
                match store.conversation_external_session(
                    &super::authority::stored_scope(scope),
                    self.clock.now_millis(),
                ) {
                    Ok(Some(session)) => Some(session.policy),
                    Ok(None) => None,
                    Err(_) => Some(exec_mcp_protocol::external::ExternalPolicy::deny_all()),
                }
            }),
            _ => None,
        };
        if call.tool == "orchestration_status"
            && call.arguments.get("since").is_some()
            && policy.is_some_and(|policy| !policy.allow_write)
        {
            return Err(ToolError::new(
                ErrorCode::NotAllowed,
                "This connection cannot acknowledge messages.",
            ));
        }
        let actor = match &call.principal {
            Principal::Conversation(scope) => scope.conversation_id.clone(),
            Principal::ExternalClient(scope) => {
                let store = self.external_store.as_ref().ok_or_else(|| {
                    ToolError::new(ErrorCode::NotAllowed, "This session's access is not valid.")
                })?;
                // The session and its passive root are durable, without inventing a chat or harness process.
                store
                    .ensure_external_control_run(
                        &scope.session_id,
                        "External MCP swarm",
                        self.clock.now_millis(),
                    )
                    .map_err(|_| {
                        ToolError::new(ErrorCode::NotAllowed, "This session's access is not valid.")
                    })?;
                format!("external:{}", scope.session_id)
            }
            _ => {
                return Err(ToolError::new(
                    ErrorCode::NotAllowed,
                    "This tool is not available to this session.",
                ))
            }
        };
        self.dispatch(&call, &actor, &cancelled)
            .map(Into::into)
            .map_err(refused)
    }

    fn cancel(&self, call_id: &str) {
        if let Some(canceller) = self.waits().get(call_id) {
            canceller.cancel();
        }
    }
}
