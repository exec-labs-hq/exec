//! Managed Swarm execution selected from the owning Run's frozen isolation.

use std::sync::Arc;

use exec_domain::loops::settings::IsolationMode;
use exec_domain::sessions::{effects::SpawnRequest, spec::RunIsolationSpec};
use exec_domain::store::orchestration::SandboxWorkerPlacement;
use exec_domain::store::{
    ledger::NewConversationBinding, mcp_capabilities::CapabilityGrant, Store,
};

use super::executor_harness::HarnessManagedExecutor;
use super::executor_managed::{
    validate_managed_opening, InjectMessageRequest, InjectOutcome, ManagedExecutor,
    ManagedLaunchRequest,
};
use super::executor_select::ExecutorError;
use crate::sandbox::SandboxManager;
use crate::services::Services;

pub(super) fn managed_executor(services: &Services) -> Arc<dyn ManagedExecutor> {
    Arc::new(SandboxManagedExecutor {
        host: HarnessManagedExecutor::new(
            services.store.clone(),
            services.harness.clone(),
            services.tasks.clone(),
            services.runtime.clone(),
        ),
        sandbox: services.sandbox.clone(),
        store: services.store.clone(),
    })
}

struct SandboxManagedExecutor {
    host: Arc<HarnessManagedExecutor>,
    sandbox: Arc<SandboxManager>,
    store: Arc<Store>,
}

impl ManagedExecutor for SandboxManagedExecutor {
    fn supports_sandbox(&self) -> bool {
        true
    }

    fn has_session_room(&self, user_id: &str, cid: &str) -> bool {
        match self.store.orchestration_sandbox_worker(cid) {
            Ok(Some(worker)) => worker.user_id == user_id && worker.current,
            Ok(None) => self.host.has_session_room(user_id, cid),
            Err(_) => false,
        }
    }

    fn create_session(
        &self,
        req: &ManagedLaunchRequest,
        now_ms: i64,
    ) -> Result<String, ExecutorError> {
        if !req.sandbox_per_run {
            return self.host.create_session(req, now_ms);
        }
        let enabled = self
            .store
            .enabled_harness_ids(&req.user_id)
            .map_err(store_error)?;
        if !enabled.contains(&req.agent_id) {
            return Err(ExecutorError::pre_start(
                "agent_not_ready",
                "Agent is not enabled.",
            ));
        }
        let binding = self
            .store
            .conversation_binding(&req.user_id, &req.conversation_id)
            .map_err(store_error)?;
        if let Some(binding) = binding {
            if binding.thread_id != req.thread_id
                || binding.harness_id != req.agent_id
                || binding.adapter_version.as_deref() != Some(crate::sandbox::ADAPTER_VERSION)
            {
                return Err(sandbox_error(
                    "The existing sandbox worker binding does not match.",
                ));
            }
        } else {
            self.store
                .create_conversation_binding(NewConversationBinding {
                    id: &req.conversation_id,
                    thread_id: &req.thread_id,
                    user_id: &req.user_id,
                    title: &req.title,
                    title_source: "generated",
                    harness_id: &req.agent_id,
                    selected_model_id: req.model_id.as_deref(),
                    adapter_version: Some(crate::sandbox::ADAPTER_VERSION),
                    transcript_protocol: "v2",
                    now: (now_ms / 1000).max(1),
                })
                .map_err(store_error)?;
        }
        Ok(req.conversation_id.clone())
    }

    fn start_prepared_worker(
        &self,
        req: &ManagedLaunchRequest,
        secret: Option<&str>,
        prompt: &str,
        now_ms: i64,
    ) -> Result<(), ExecutorError> {
        if !req.sandbox_per_run {
            return self.host.start_prepared_worker(req, secret, prompt, now_ms);
        }
        let run = self
            .store
            .orchestration_sandbox_run(&req.user_id, &req.thread_id, &req.run_id)
            .map_err(store_error)?
            .ok_or_else(|| sandbox_error("The sandbox Run is no longer available."))?;
        validate_managed_opening(prompt)?;
        if run.deadline_at_ms <= now_ms {
            return Err(sandbox_error("The sandbox Run has reached its deadline."));
        }
        let secret =
            secret.ok_or_else(|| sandbox_error("The sandbox worker has no tool access."))?;
        let scope = self
            .store
            .verify_conversation_capability(secret, now_ms)
            .map_err(store_error)?
            .filter(|scope| {
                scope.user_id == req.user_id
                    && scope.thread_id == req.thread_id
                    && scope.conversation_id == req.conversation_id
                    && scope.run_id.as_deref() == Some(req.run_id.as_str())
            })
            .ok_or_else(|| sandbox_error("The sandbox worker tool access does not match."))?;
        tracing::debug!(target: "sandbox", "Preparing isolated Swarm worker");
        let workspace = self
            .sandbox
            .prepare_worker_workspace(&req.user_id, &req.run_id, &req.conversation_id)
            .map_err(sandbox_error)?;
        let worktree_path = workspace
            .to_str()
            .ok_or_else(|| sandbox_error("Invalid sandbox path."))?;
        self.store
            .orchestration_record_sandbox_workspace(SandboxWorkerPlacement {
                user_id: &req.user_id,
                thread_id: &req.thread_id,
                run_id: &req.run_id,
                worker_id: &req.worker_id,
                generation: req.generation,
                conversation_id: &req.conversation_id,
                path: worktree_path,
            })
            .map_err(store_error)?;
        let request = SpawnRequest {
            user_id: req.user_id.clone(),
            thread_id: req.thread_id.clone(),
            conversation_id: req.conversation_id.clone(),
            worktree_path: worktree_path.to_owned(),
            harness_id: req.agent_id.clone(),
            model_id: req.model_id.clone(),
            effort: req.effort.clone(),
            title: req.title.clone(),
            planning_request: None,
            plan_folder: None,
            isolation: Some(RunIsolationSpec {
                mode: IsolationMode::SandboxPerRun,
                profile: run.profile,
                run_id: Some(req.run_id.clone()),
            }),
            capability: CapabilityGrant {
                run_id: scope.run_id,
                orchestration: scope.orchestration,
                deadline_at_ms: run.deadline_at_ms,
            },
        };
        self.sandbox
            .spawn_worker_session(&request, secret, req.mutating)
            .map_err(sandbox_error)?;
        self.sandbox
            .deliver_worker_prompt(
                &req.user_id,
                &req.conversation_id,
                prompt,
                req.effort.as_deref(),
            )
            .map_err(|error| sandbox_error(error.to_string()))
    }

    fn deliver_prompt(&self, cid: &str, prompt: &str, now_ms: i64) -> Result<(), ExecutorError> {
        if let Some(worker) = self
            .store
            .orchestration_sandbox_worker(cid)
            .map_err(store_error)?
        {
            if !worker.current || worker.path.is_none() {
                return Err(sandbox_error("The sandbox worker is no longer active."));
            }
            return self
                .sandbox
                .deliver_worker_prompt(&worker.user_id, cid, prompt, None)
                .map_err(|error| sandbox_error(error.to_string()));
        }
        self.host.deliver_prompt(cid, prompt, now_ms)
    }

    fn inject_message(
        &self,
        req: &InjectMessageRequest,
        now_ms: i64,
    ) -> Result<InjectOutcome, ExecutorError> {
        if self
            .store
            .orchestration_sandbox_worker(&req.conversation_id)
            .map_err(store_error)?
            .is_some()
        {
            return Ok(InjectOutcome::Unsupported);
        }
        self.host.inject_message(req, now_ms)
    }

    fn is_turn_quiescent(&self, cid: &str) -> Result<bool, ExecutorError> {
        if let Some(worker) = self
            .store
            .orchestration_sandbox_worker(cid)
            .map_err(store_error)?
        {
            return self
                .sandbox
                .is_worker_turn_quiescent(&worker.user_id, cid)
                .map_err(sandbox_error);
        }
        self.host.is_turn_quiescent(cid)
    }

    fn is_quiescent(&self, cid: &str) -> Result<bool, ExecutorError> {
        if let Some(worker) = self
            .store
            .orchestration_sandbox_worker(cid)
            .map_err(store_error)?
        {
            return Ok(self.sandbox.interrupt_worker(&worker.user_id, cid).is_ok());
        }
        self.host.is_quiescent(cid)
    }

    fn has_open_turn(&self, cid: &str) -> Result<bool, ExecutorError> {
        if self
            .store
            .orchestration_sandbox_worker(cid)
            .map_err(store_error)?
            .is_some()
        {
            return self
                .store
                .latest_open_turn_id(cid)
                .map(|turn| turn.is_some())
                .map_err(store_error);
        }
        self.host.has_open_turn(cid)
    }

    fn stop_session(&self, cid: &str, interrupt_only: bool) -> Result<(), ExecutorError> {
        if let Some(worker) = self
            .store
            .orchestration_sandbox_worker(cid)
            .map_err(store_error)?
        {
            return self
                .sandbox
                .interrupt_worker(&worker.user_id, cid)
                .map_err(sandbox_error);
        }
        self.host.stop_session(cid, interrupt_only)
    }
}

fn store_error(error: impl std::fmt::Display) -> ExecutorError {
    tracing::warn!(target: "sandbox", code = "sandbox_worker_store_error", "Could not read sandbox worker scope");
    ExecutorError::pre_start("store_unavailable", error.to_string())
}

fn sandbox_error(error: impl Into<String>) -> ExecutorError {
    exec_runtime_metrics::inc(
        exec_runtime_metrics::SSH_SANDBOX_RUNS_TOTAL,
        &[("outcome", "unavailable")],
    );
    tracing::warn!(target: "sandbox", code = "sandbox_worker_unavailable", "Sandbox worker could not continue");
    ExecutorError::non_retryable("sandbox_worker_unavailable", error)
}
