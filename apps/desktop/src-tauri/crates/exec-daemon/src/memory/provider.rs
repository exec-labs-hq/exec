//! MCP Tool Provider exposing exec-memoryd functionality to coding agents.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, RwLock};

use exec_mcp_hub::{Provider, ToolCall};
use exec_mcp_protocol::tool::{ErrorCode, ToolDescriptor, ToolError, ToolOutcome};
use tokio::runtime::Handle;

use super::client::MemoryManager;
use super::judge_exec::JudgeExecutor;
use super::oss_gate::OssMemoryGate;

const MEMORY_NOT_CONFIGURED_MESSAGE: &str =
    "Memory is not configured. Add an OpenRouter API key in Settings > General.";

#[derive(Default)]
pub(super) struct SessionWriteState {
    successful: u32,
    reserved: u32,
}

pub struct MemoryProvider {
    pub(super) authority: RwLock<Option<std::sync::Weak<exec_mcp_hub::Hub>>>,
    pub(super) manager: MemoryManager,
    pub(super) runtime: Handle,
    pub(super) judge: Option<Arc<JudgeExecutor>>,
    pub(super) gate: Arc<OssMemoryGate>,
    pub(super) session_checkouts: RwLock<HashMap<String, exec_memory_protocol::CheckoutContext>>,
    pub(super) session_projects: RwLock<HashMap<String, String>>,
    pub(super) session_harnesses: RwLock<HashMap<String, String>>,
    pub(super) session_writes: Mutex<HashMap<String, SessionWriteState>>,
}

impl MemoryProvider {
    pub fn new(
        manager: MemoryManager,
        runtime: Handle,
        judge: Option<Arc<JudgeExecutor>>,
    ) -> Arc<Self> {
        Self::new_gated(manager, runtime, judge, OssMemoryGate::enabled_always())
    }

    pub fn new_gated(
        manager: MemoryManager,
        runtime: Handle,
        judge: Option<Arc<JudgeExecutor>>,
        gate: Arc<OssMemoryGate>,
    ) -> Arc<Self> {
        Arc::new(Self {
            authority: RwLock::new(None),
            manager,
            runtime,
            judge,
            gate,
            session_checkouts: RwLock::new(HashMap::new()),
            session_projects: RwLock::new(HashMap::new()),
            session_harnesses: RwLock::new(HashMap::new()),
            session_writes: Mutex::new(HashMap::new()),
        })
    }

    pub(super) fn ensure_oss_enabled(&self) -> Result<(), ToolError> {
        if !self.gate.is_enabled() {
            return Err(ToolError::new(
                ErrorCode::NotAllowed,
                MEMORY_NOT_CONFIGURED_MESSAGE,
            ));
        }
        Ok(())
    }

    pub(crate) fn bind_authority(&self, hub: &Arc<exec_mcp_hub::Hub>) {
        if let Ok(mut authority) = self.authority.write() {
            *authority = Some(Arc::downgrade(hub));
        }
    }

    pub(super) fn external_policy(
        &self,
        call: &ToolCall,
    ) -> Option<exec_mcp_protocol::external::ExternalPolicy> {
        match self.authority.read() {
            Ok(authority) => match authority.as_ref() {
                Some(owner) => match owner.upgrade() {
                    Some(hub) => hub.external_policy_for(&call.principal),
                    None => Some(exec_mcp_protocol::external::ExternalPolicy::deny_all()),
                },
                None => match &call.principal {
                    exec_mcp_hub::Principal::ExternalClient(scope) => Some(scope.policy.clone()),
                    _ => None,
                },
            },
            Err(_) => Some(exec_mcp_protocol::external::ExternalPolicy::deny_all()),
        }
    }

    pub(super) fn recheck(&self, call: &ToolCall) -> Result<(), ToolError> {
        let valid = match self.authority.read() {
            Ok(authority) => match authority.as_ref() {
                Some(owner) => owner
                    .upgrade()
                    .is_some_and(|hub| hub.authorizes_tool(&call.principal, &call.tool)),
                None => !matches!(call.principal, exec_mcp_hub::Principal::ExternalClient(_)),
            },
            Err(_) => false,
        };
        if !valid {
            return Err(ToolError::new(
                ErrorCode::NotAllowed,
                "This session's access is not valid.",
            ));
        }
        Ok(())
    }

    /// Bind a provider session to an authenticated launch/project context.
    pub fn set_session_project(&self, session: &str, project_id: &str) {
        if let Ok(mut map) = self.session_projects.write() {
            map.insert(session.to_string(), project_id.to_string());
        }
    }

    /// Retrieve the project bound to an active provider session, if any.
    pub fn get_session_project(&self, session: &str) -> Option<String> {
        self.session_projects
            .read()
            .ok()
            .and_then(|m| m.get(session).cloned())
    }

    pub(super) fn get_session_harness(&self, session: &str) -> Option<String> {
        self.session_harnesses
            .read()
            .ok()
            .and_then(|map| map.get(session).cloned())
    }

    pub(super) fn get_session_checkout(
        &self,
        session: &str,
    ) -> Option<exec_memory_protocol::CheckoutContext> {
        self.session_checkouts
            .read()
            .ok()
            .and_then(|contexts| contexts.get(session).cloned())
    }

    /// Reserves one session slot before the memory operation starts. This makes
    /// the configured cap safe across concurrent provider calls.
    pub(super) fn reserve_session_write(&self, session: &str, cap: u32) -> bool {
        let Ok(mut writes) = self.session_writes.lock() else {
            return false;
        };
        let state = writes.entry(session.to_string()).or_default();
        if state.successful.saturating_add(state.reserved) >= cap {
            return false;
        }
        state.reserved = state.reserved.saturating_add(1);
        true
    }

    /// Releases a previously reserved slot, promoting it to a completed write
    /// only when the intake path changed memory state.
    pub(super) fn finish_session_write(&self, session: &str, successful: bool) {
        let Ok(mut writes) = self.session_writes.lock() else {
            return;
        };
        let Some(state) = writes.get_mut(session) else {
            return;
        };
        state.reserved = state.reserved.saturating_sub(1);
        if successful {
            state.successful = state.successful.saturating_add(1);
        }
    }
}

impl Provider for MemoryProvider {
    fn id(&self) -> &str {
        "memory"
    }

    fn catalog(&self) -> Vec<ToolDescriptor> {
        super::provider_catalog::catalog()
    }

    fn call(&self, mut call: ToolCall) -> ToolOutcome {
        let inherited = self.external_policy(&call);
        if inherited.is_some() && self.get_session_checkout(&call.session).is_none() {
            return Err(ToolError::new(
                ErrorCode::NotAllowed,
                "This connection's checkout is unavailable.",
            ));
        }
        super::external_policy::restrict(&mut call, inherited.as_ref())?;
        self.recheck(&call)?;
        let retained = call.clone();
        let result = match call.tool.as_str() {
            "memory_retrieve" => {
                self.ensure_oss_enabled()?;
                self.handle_retrieve(call)
            }
            "memory_overview" => {
                self.ensure_oss_enabled()?;
                self.handle_overview(call)
            }
            "memory_remember" => {
                self.ensure_oss_enabled()?;
                self.handle_remember(call)
            }
            other => Err(ToolError::new(
                ErrorCode::NotFound,
                format!("Unknown tool: {other}"),
            )),
        };
        self.recheck(&retained)?;
        result
    }

    fn session_started(
        &self,
        session: &str,
        project_id: Option<&str>,
        workspace_path: Option<&str>,
        harness_id: Option<&str>,
    ) {
        // Rebinding a reused session must never retain its previous checkout.
        self.session_ended(session);
        let resolved = workspace_path
            .and_then(exec_memoryd::scope::resolve_memory_scope)
            .or_else(|| project_id.and_then(exec_memoryd::scope::resolve_memory_scope));
        if let Some(pid) = resolved {
            let root_path = workspace_path
                .and_then(|path| {
                    exec_memoryd::scope::checkout_root_for_path(std::path::Path::new(path))
                })
                .map(|path| path.to_string_lossy().to_string());
            if let Some(root_path) = root_path.as_ref() {
                if let Ok(mut contexts) = self.session_checkouts.write() {
                    contexts.insert(
                        session.to_string(),
                        exec_memory_protocol::CheckoutContext {
                            project_id: pid.clone(),
                            root_path: root_path.clone(),
                            session_id: Some(session.to_string()),
                        },
                    );
                }
            }
            self.set_session_project(session, &pid);
            if self.gate.is_enabled() {
                let display_name =
                    exec_memoryd::projects::display_name_from_workspace(workspace_path);
                let manager = self.manager.clone();
                self.runtime.spawn(async move {
                    let _ = manager
                        .query(exec_memory_protocol::MemoryOp::ObserveProject {
                            project_id: pid,
                            display_name,
                            legacy_scope_id: None,
                            root_path,
                        })
                        .await;
                });
            }
        }
        if let Some(harness_id) = harness_id.filter(|id| !id.is_empty()) {
            if let Ok(mut harnesses) = self.session_harnesses.write() {
                harnesses.insert(session.to_string(), harness_id.to_string());
            }
        }
        if let Ok(mut writes) = self.session_writes.lock() {
            writes.insert(session.to_string(), SessionWriteState::default());
        }
    }

    fn session_ended(&self, session: &str) {
        if let Ok(mut contexts) = self.session_checkouts.write() {
            contexts.remove(session);
        }
        if let Ok(mut map) = self.session_projects.write() {
            map.remove(session);
        }
        if let Ok(mut harnesses) = self.session_harnesses.write() {
            harnesses.remove(session);
        }
        if let Ok(mut writes) = self.session_writes.lock() {
            writes.remove(session);
        }
    }
}
