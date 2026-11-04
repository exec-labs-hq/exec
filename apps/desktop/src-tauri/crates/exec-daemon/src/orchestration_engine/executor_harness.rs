//! Production managed-session executor backed by `HarnessHostRuntime` (`O3.2`, `OR.1`, `OR.4`, `OR.5`).

#[cfg(test)]
#[path = "opencode_admission_tests.rs"]
mod opencode_admission_tests;

#[path = "harness_stop_cleanup.rs"]
mod stop_cleanup;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use exec_domain::harness_host::protocol::{
    HarnessRequest, HarnessResponse, SessionInjectFailReason, SessionInjectRequest,
};
use exec_domain::harness_host::runtime::{
    send_conversation_text, HarnessHostRuntime, HARNESS_CAPACITY_CODE,
};
use exec_domain::orchestration::eligibility::supports_exec_mcp;
use exec_domain::sessions::requirements::enforces_read_only;
use exec_domain::store::ledger::{BindNativeSession, ContentOrigin, NewConversationBinding};
use exec_domain::store::Store;
use exec_domain::tasks::TaskService;
use tokio::runtime::Handle;

use super::executor_managed::{
    mid_turn_capability, validate_managed_opening, InjectMessageRequest, InjectOutcome,
    ManagedExecutor, ManagedLaunchRequest, MidTurnCapability,
};
use super::executor_select::ExecutorError;

#[path = "executor_harness_state.rs"]
mod state;
use state::{build_session_create, conversation_owner, settle_open_turns};

#[path = "executor_personal_initial.rs"]
mod personal_initial;

pub struct HarnessManagedExecutor {
    store: Arc<Store>,
    harness: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    runtime: Handle,
    tokens: Mutex<HashMap<String, String>>,
    efforts: Mutex<HashMap<String, String>>,
}

impl HarnessManagedExecutor {
    pub fn new(
        store: Arc<Store>,
        harness: Arc<HarnessHostRuntime>,
        tasks: Arc<TaskService>,
        runtime: Handle,
    ) -> Arc<Self> {
        Arc::new(Self {
            store,
            harness,
            tasks,
            runtime,
            tokens: Mutex::new(HashMap::new()),
            efforts: Mutex::new(HashMap::new()),
        })
    }

    fn ensure_native_session(
        &self,
        cid: &str,
        now_ms: i64,
        personal: bool,
    ) -> Result<String, ExecutorError> {
        let (uid, req, native_id) = build_session_create(&self.store, &self.tokens, cid)?;
        let expected_harness = req.harness_id.0.clone();
        let connected = self
            .harness
            .current_session_ids(&uid)
            .is_ok_and(|ids| ids.iter().any(|id| id == cid));
        if native_id.is_some() || connected {
            return Ok(uid);
        }
        let now_sec = (now_ms / 1000).max(1);
        let create = HarnessRequest::SessionCreateRequest(req);
        let resp = self
            .runtime
            .block_on(self.harness.clone().request(uid.clone(), create))
            .map_err(|e| {
                if e.code == HARNESS_CAPACITY_CODE {
                    // Core created nothing, so the conversation is not failed: the
                    // caller defers and repeats this same create.
                    return ExecutorError::capacity_wait(e.message);
                }
                let _ = self.store.mark_non_worker_create_failed(&uid, cid, now_sec);
                ExecutorError::pre_start("spawn_failed", e.message)
            })?;
        let HarnessResponse::SessionReadyResult(r) = resp else {
            return Err(ExecutorError::pre_start(
                "spawn_failed",
                "Unexpected response",
            ));
        };
        if personal {
            personal_initial::validate_ready(&r, cid, &expected_harness)?;
        }
        let contract = r.capabilities.terminal_assistant_contract.to_string();
        let reconcile = r.capabilities.native_reconciliation.to_string();
        self.store
            .bind_native_session(BindNativeSession {
                user_id: &uid,
                conversation_id: cid,
                native_session_id: r.binding.native_session_id.as_deref(),
                selected_model_id: r.binding.model_id.as_deref(),
                adapter_version: Some(&r.binding.adapter_version),
                binding_generation: r.binding.binding_generation,
                terminal_assistant_contract: &contract,
                native_reconciliation: &reconcile,
                now: now_sec,
            })
            .map_err(|e| ExecutorError::pre_start("bind_failed", e.to_string()))?;
        Ok(uid)
    }
}

impl ManagedExecutor for HarnessManagedExecutor {
    fn has_session_room(&self, user_id: &str, conversation_id: &str) -> bool {
        // Unknown (Host starting) waits for the next tick; quarantined sessions still count.
        self.harness.physical_session_ids(user_id).is_ok_and(|ids| {
            ids.iter().any(|id| id == conversation_id)
                || (ids.len() as i64) < exec_domain::store::orchestration::HOST_SESSION_CAP
        })
    }

    fn create_session(
        &self,
        req: &ManagedLaunchRequest,
        now_ms: i64,
    ) -> Result<String, ExecutorError> {
        let pre = |code, msg: String| ExecutorError::pre_start(code, msg);
        if !req.mutating && !enforces_read_only(&req.agent_id) {
            return Err(pre(
                "unsupported_capability",
                "This agent cannot enforce read-only access. Choose another agent.".into(),
            ));
        }
        if !supports_exec_mcp(&req.agent_id) {
            return Err(pre("agent_not_ready", "Agent does not support MCP".into()));
        }
        let enabled = self
            .store
            .enabled_harness_ids(&req.user_id)
            .map_err(|e| pre("store_unavailable", e))?;
        if !enabled.contains(&req.agent_id) {
            return Err(pre("agent_not_ready", "Agent is not enabled".into()));
        }
        if self
            .store
            .conversation_binding(&req.user_id, &req.conversation_id)
            .map_err(|e| pre("store_unavailable", e.to_string()))?
            .is_none()
        {
            self.store
                .create_conversation_binding(NewConversationBinding {
                    id: &req.conversation_id,
                    thread_id: &req.thread_id,
                    user_id: &req.user_id,
                    title: &req.title,
                    title_source: "generated",
                    harness_id: &req.agent_id,
                    selected_model_id: req.model_id.as_deref(),
                    adapter_version: None,
                    transcript_protocol: "v2",
                    now: (now_ms / 1000).max(1),
                })
                .map_err(|e| pre("store_unavailable", e.to_string()))?;
        }
        if let Some(effort) = &req.effort {
            let mut map = self.efforts.lock().unwrap_or_else(|p| p.into_inner());
            map.insert(req.conversation_id.clone(), effort.clone());
        }
        Ok(req.conversation_id.clone())
    }

    fn bind_token(&self, cid: &str, secret: Option<&str>) {
        if let Some(s) = secret {
            self.tokens
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .insert(cid.to_string(), s.to_string());
        }
    }

    fn deliver_prompt(&self, cid: &str, prompt: &str, now_ms: i64) -> Result<(), ExecutorError> {
        validate_managed_opening(prompt)?;
        if self
            .personal_initial_delivery(cid, prompt, now_ms)?
            .is_some()
        {
            return Ok(());
        }
        let uid = self.ensure_native_session(cid, now_ms, false)?;
        let effort = self
            .efforts
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(cid);
        let (h, t, c, p) = (
            self.harness.clone(),
            self.tasks.clone(),
            cid.to_string(),
            prompt.to_string(),
        );
        self.runtime
            .block_on(send_conversation_text(
                h,
                t,
                uid,
                c,
                p,
                ContentOrigin::SystemGenerated,
                effort,
            ))
            .map_err(|e| ExecutorError::non_retryable("prompt_delivery_failed", e.message))
    }

    fn inject_message(
        &self,
        req: &InjectMessageRequest,
        _now_ms: i64,
    ) -> Result<InjectOutcome, ExecutorError> {
        let Some((uid, hid)) = conversation_owner(&self.store, &req.conversation_id) else {
            return Ok(InjectOutcome::Unsupported);
        };
        if mid_turn_capability(&hid) == MidTurnCapability::None {
            return Ok(InjectOutcome::Unsupported);
        }
        let inject = HarnessRequest::SessionInjectRequest(SessionInjectRequest {
            op: "session.inject".into(),
            session_id: req.conversation_id.clone(),
            message_id: None,
            text: req.text.clone(),
            expected_turn_id: req.expected_turn_id.clone(),
            interrupt: Some(req.interrupt),
        });
        let res = self
            .runtime
            .block_on(self.harness.request_if_running(&uid, inject));
        Ok(match res {
            Ok(Some(Ok(HarnessResponse::SessionInjectedResult(r))))
                if r.injected || r.delivered == Some(true) =>
            {
                InjectOutcome::Delivered
            }
            Ok(Some(Ok(HarnessResponse::SessionInjectedResult(r)))) => match r.reason {
                Some(SessionInjectFailReason::NoActiveTurn) => InjectOutcome::NoActiveTurn,
                Some(SessionInjectFailReason::TurnMismatch) => InjectOutcome::TurnMismatch,
                _ => InjectOutcome::Unsupported,
            },
            _ => InjectOutcome::NoActiveTurn,
        })
    }

    fn is_quiescent(&self, cid: &str) -> Result<bool, ExecutorError> {
        Ok(self
            .stop_session(cid, false)
            .map(|()| settle_open_turns(&self.store, cid))
            .is_ok())
    }

    fn has_open_turn(&self, cid: &str) -> Result<bool, ExecutorError> {
        self.store
            .latest_open_turn_id(cid)
            .map(|turn| turn.is_some())
            .map_err(|error| {
                ExecutorError::non_retryable("turn_state_unavailable", error.to_string())
            })
    }

    fn is_turn_quiescent(&self, cid: &str) -> Result<bool, ExecutorError> {
        let Some((uid, _)) = conversation_owner(&self.store, cid) else {
            return Ok(false);
        };
        if !self
            .harness
            .current_session_ids(&uid)
            .is_ok_and(|ids| ids.iter().any(|id| id == cid))
        {
            return Ok(false);
        }
        self.store
            .latest_open_turn_id(cid)
            .map(|turn| turn.is_none())
            .map_err(|error| {
                ExecutorError::non_retryable("turn_state_unavailable", error.to_string())
            })
    }

    fn stop_session(&self, cid: &str, interrupt_only: bool) -> Result<(), ExecutorError> {
        stop_cleanup::stop_session(
            &self.store,
            self.harness.clone(),
            &self.runtime,
            cid,
            interrupt_only,
        )
    }
}

#[cfg(test)]
#[path = "executor_harness_retry_tests.rs"]
mod retry_tests;

#[cfg(test)]
#[path = "executor_initial_tests.rs"]
mod initial_tests;
