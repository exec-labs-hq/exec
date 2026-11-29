//! Sandbox-per-run hook helpers for `DaemonSessionEffects`.

use super::*;
use exec_domain::loops::settings::IsolationMode;

impl DaemonSessionEffects {
    pub(super) fn is_harness_allowed(
        &self,
        user_id: &str,
        spec: &AgentStartSpec,
    ) -> Result<bool, StartFailure> {
        if spec
            .isolation
            .as_ref()
            .is_some_and(|i| i.mode == IsolationMode::SandboxPerRun)
        {
            return Ok(supports_exec_mcp(&spec.harness_id)
                && self
                    .store
                    .harness_enablement(user_id, &spec.harness_id)
                    .map_err(internal)?
                    != Some(false));
        }
        let enabled = self.store.enabled_harness_ids(user_id).map_err(internal)?;
        Ok(enabled.contains(&spec.harness_id) && supports_exec_mcp(&spec.harness_id))
    }

    pub(super) fn check_sandbox_requirements(
        &self,
        spec: &AgentStartSpec,
    ) -> Result<(), StartFailure> {
        self.sandbox
            .preflight_for_spec(spec)
            .map_err(|err| StartFailure::new(PauseCode::AgentSpawnFailed, err.to_string()))
    }
    pub(super) fn plan_sandbox_worktree(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Option<Reservation> {
        let (_, run_id) = self.sandbox.isolation_for_thread(user_id, thread_id)?;
        let key = run_id.unwrap_or_else(|| thread_id.to_owned());
        let path = self.sandbox.scratch_workspace_for(&key);
        Some(Reservation {
            path: path.to_string_lossy().into_owned(),
            branch: thread_id.to_string(),
        })
    }

    pub(super) fn verify_sandbox_worktree(
        &self,
        reservation: &Reservation,
        base_sha: &str,
    ) -> Option<WorktreeCheck> {
        let ws_path = Path::new(&reservation.path);
        if !self.sandbox.is_scratch_workspace(ws_path) {
            return None;
        }
        if !ws_path.exists() {
            return Some(WorktreeCheck::Create);
        }
        Some(
            if crate::sandbox::workspace::verify_isolated_clone(
                ws_path,
                &reservation.branch,
                base_sha,
            ) {
                WorktreeCheck::Adopt
            } else {
                WorktreeCheck::Preserve
            },
        )
    }

    pub(super) fn create_sandbox_worktree(
        &self,
        repository_path: &str,
        reservation: &Reservation,
        base_sha: &str,
        cancel: &CancelToken,
    ) -> Option<Result<(), StartFailure>> {
        let ws_path = Path::new(&reservation.path);
        if !self.sandbox.is_scratch_workspace(ws_path) {
            return None;
        }
        Some(
            crate::sandbox::workspace::materialize_isolated_clone(
                Path::new(repository_path),
                ws_path,
                &reservation.branch,
                base_sha,
                cancel,
            )
            .map_err(|e| StartFailure::new(PauseCode::WorkspaceUnavailable, e)),
        )
    }

    pub(super) fn try_spawn_sandbox(
        &self,
        request: &SpawnRequest,
    ) -> Option<Result<(), StartFailure>> {
        if !request
            .isolation
            .as_ref()
            .is_some_and(|i| i.mode == IsolationMode::SandboxPerRun)
        {
            return None;
        }
        Some(
            self.sandbox
                .spawn_session(request)
                .map_err(|err| StartFailure::new(PauseCode::AgentSpawnFailed, err.to_string())),
        )
    }

    pub(super) fn try_send_sandbox_prompt(
        &self,
        user_id: &str,
        conversation_id: &str,
        text: &str,
        effort: Option<&str>,
    ) -> Option<Result<(), StartFailure>> {
        self.sandbox.owns_conversation(conversation_id).then(|| {
            self.sandbox
                .send_prompt(user_id, conversation_id, text, effort)
                .map_err(|err| StartFailure::new(PauseCode::AgentSpawnFailed, err.to_string()))
        })
    }

    pub(super) fn try_close_sandbox(&self, user_id: &str, conversation_id: &str) -> bool {
        if !self.sandbox.owns_conversation(conversation_id) {
            return false;
        }
        self.sandbox
            .close_and_export(user_id, conversation_id, self.now_ms());
        true
    }

    #[cfg(test)]
    pub(crate) fn for_test_fixture(
        root: &Path,
        store: Arc<Store>,
        harness: Arc<HarnessHostRuntime>,
        runtime: tokio::runtime::Handle,
    ) -> Arc<Self> {
        Arc::new(Self {
            accounts: crate::accounts::AccountAuthority::fixture(store.clone()),
            sandbox: crate::sandbox::SandboxManager::for_tests(
                root,
                store.clone(),
                runtime.clone(),
            ),
            store,
            harness,
            tasks: Arc::new(TaskService::new(root.join("tasks")).unwrap()),
            runtime,
            roots: VisibleRoots::from_home(root),
            clock: Arc::new(SystemClock),
        })
    }
}
