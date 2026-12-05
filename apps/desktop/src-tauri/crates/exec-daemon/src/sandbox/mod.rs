//! Rootless Podman `SandboxPerRun` coordinator, workspace lifecycle, and deterministic export/teardown.

mod credentials;
mod export;
mod lease_fence;
mod ledger;
pub(crate) use ledger::ADAPTER as ADAPTER_VERSION;
mod live_events;
pub(crate) use live_events::SandboxEvents;
pub mod mcp_bridge;
mod mcp_frame;
mod output_fs;
mod patch;
pub mod podman;
mod podman_sweep;
pub mod preflight;
mod prompts;
pub mod proxy;
mod proxy_body;
mod proxy_http;
#[cfg(test)]
mod proxy_policy_tests;
#[cfg(test)]
mod proxy_tests;
mod relay_server;
mod relay_socket;
mod settlement;
#[cfg(test)]
mod tests;
mod turn_process;
mod worker;
pub mod workspace;

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use exec_domain::auth_session::AuthSessionPort;
use exec_domain::harness_host::runtime::HarnessSecrets;
use exec_domain::loops::settings::IsolationMode;
use exec_domain::sessions::effects::SpawnRequest;
use exec_domain::sessions::spec::{AgentStartSpec, FrozenSpec, RunIsolationSpec};
use exec_domain::sessions::worker::tag_value;
use exec_domain::store::Store;

use export::{finish_and_export, launch_sandbox_session, ActiveSandboxSession};
use preflight::SandboxError;

pub struct SandboxManager {
    pub(super) data_root: PathBuf,
    pub(super) scratch_root: PathBuf,
    pub(super) exports_root: PathBuf,
    pub(super) store: Arc<Store>,
    pub(super) secrets: Arc<dyn HarnessSecrets>,
    pub(super) events: Option<Arc<SandboxEvents>>,
    pub(super) runtime: tokio::runtime::Handle,
    active: Mutex<HashMap<String, ActiveSandboxSession>>,
    runner_accounts: OnceLock<Arc<dyn AuthSessionPort>>,
}

impl SandboxManager {
    pub(crate) fn new(
        data_root: &Path,
        private_root: &Path,
        store: Arc<Store>,
        secrets: Arc<dyn HarnessSecrets>,
        events: Option<Arc<SandboxEvents>>,
        runtime: tokio::runtime::Handle,
    ) -> Arc<Self> {
        Arc::new(Self {
            data_root: data_root.to_path_buf(),
            scratch_root: private_root.join("sandbox-scratch"),
            exports_root: private_root.join("sandbox-runs"),
            store,
            secrets,
            events,
            runtime,
            active: Mutex::new(HashMap::new()),
            runner_accounts: OnceLock::new(),
        })
    }

    #[cfg(test)]
    pub fn for_tests(
        data_root: &Path,
        store: Arc<Store>,
        runtime: tokio::runtime::Handle,
    ) -> Arc<Self> {
        Self::new(
            data_root,
            data_root,
            store,
            Arc::new(crate::capabilities::QaHarnessSecrets),
            None,
            runtime,
        )
    }

    pub fn preflight_for_spec(&self, spec: &AgentStartSpec) -> Result<(), SandboxError> {
        let needs_sbx = spec
            .isolation
            .as_ref()
            .is_some_and(|i| i.mode == IsolationMode::SandboxPerRun)
            || spec
                .requires
                .iter()
                .any(|r| r == "sandbox" || r.starts_with("sandbox:"));
        if !needs_sbx {
            return Ok(());
        }
        let profile = spec
            .isolation
            .as_ref()
            .map(|i| i.profile.as_str())
            .or_else(|| {
                spec.requires
                    .iter()
                    .find_map(|r| r.strip_prefix("sandbox:"))
            })
            .unwrap_or("");
        if let Err(err) = preflight::verify(profile) {
            exec_runtime_metrics::inc(
                exec_runtime_metrics::SSH_SANDBOX_RUNS_TOTAL,
                &[("outcome", "unavailable")],
            );
            tracing::warn!(target: "sandbox", profile = %profile, "sandbox preflight unavailable");
            return Err(err);
        }
        Ok(())
    }

    pub fn isolation_for_thread(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Option<(RunIsolationSpec, Option<String>)> {
        let (spec_json, tags) = self
            .store
            .latest_agent_start_request_for_thread(user_id, thread_id)
            .ok()??;
        let spec = FrozenSpec::parse(&spec_json).ok()?;
        let iso = spec
            .isolation
            .filter(|i| i.mode == IsolationMode::SandboxPerRun)?;
        let run_id = iso.run_id.clone().or_else(|| tag_value(&tags, "run"));
        Some((iso, run_id))
    }

    pub fn scratch_workspace_for(&self, run_key: &str) -> PathBuf {
        self.scratch_root
            .join(safe_path_component(run_key))
            .join("workspace")
    }

    pub fn is_scratch_workspace(&self, path: &Path) -> bool {
        let Ok(relative) = path.strip_prefix(&self.scratch_root) else {
            return false;
        };
        let mut components = relative.components();
        matches!(components.next(), Some(Component::Normal(key))
            if key.to_str().is_some_and(|key| !key.is_empty() && safe_path_component(key) == key))
            && matches!(components.next(), Some(Component::Normal(name)) if name == "workspace")
            && components.next().is_none()
    }

    pub fn owns_conversation(&self, conversation_id: &str) -> bool {
        self.active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains_key(conversation_id)
    }

    pub fn spawn_session(&self, request: &SpawnRequest) -> Result<(), SandboxError> {
        let lease = self.runner_launch_lease(&request.user_id)?;
        let session = launch_sandbox_session(self, request, None, false, lease.as_ref())?;
        self.install_launched_session(&request.conversation_id, session, lease.as_ref())
    }

    pub fn close_and_export(&self, user_id: &str, conversation_id: &str, now_ms: i64) {
        let (session, remove_scratch) = {
            let mut guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
            if !guard
                .get(conversation_id)
                .is_some_and(|session| session.user_id == user_id)
            {
                return;
            }
            let Some(s) = guard.remove(conversation_id) else {
                return;
            };
            let shared = guard.values().any(|o| o.scratch_dir == s.scratch_dir);
            (s, !shared)
        };
        finish_and_export(
            &self.store,
            &self.exports_root,
            conversation_id,
            session,
            remove_scratch,
            now_ms,
            &self.runtime,
        );
    }

    pub fn reap_settled_sessions(&self, now_ms: i64) {
        let settled: Vec<(String, String)> = {
            let guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
            if guard.is_empty() {
                return;
            }
            let Ok(conn) = self.store.lock_connection() else {
                return;
            };
            guard
                .iter()
                .filter_map(|(cid, s)| {
                    let phase: Option<String> = conn
                        .query_row("SELECT phase FROM runs WHERE id=?1", [&s.run_id], |r| {
                            r.get(0)
                        })
                        .ok();
                    (phase.as_deref() == Some("settled")).then(|| (s.user_id.clone(), cid.clone()))
                })
                .collect()
        };
        for (uid, cid) in settled {
            self.close_and_export(&uid, &cid, now_ms);
        }
    }
}

fn safe_path_component(value: &str) -> String {
    value
        .chars()
        .map(|character| match character {
            'a'..='z' | 'A'..='Z' | '0'..='9' | '_' | '-' => character,
            _ => '_',
        })
        .collect()
}
