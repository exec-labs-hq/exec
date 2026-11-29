//! Bind each sandboxed child to its exact parent Run and already-issued capability.

use std::path::{Path, PathBuf};

use exec_domain::orchestration::types::OrchestrationAccess;
use exec_domain::sessions::effects::SpawnRequest;
use exec_domain::sessions::worker::CancelToken;
use sha2::{Digest, Sha256};

use super::export::{finish_and_export, launch_sandbox_session};
use super::output_fs::{CopyBudget, Directory};
use super::podman::{container_name, remove_container};
use super::workspace::{
    baseline_dir, baseline_git_dir, git_cmd, git_words, materialize_clone, verify_isolated_clone,
};
use super::SandboxManager;

const WORKER_BRANCH: &str = "sandbox-worker";

impl SandboxManager {
    pub fn worker_scratch_workspace_for(&self, run_id: &str, conversation_id: &str) -> PathBuf {
        let mut digest = Sha256::new();
        digest.update(run_id.as_bytes());
        digest.update([0]);
        digest.update(conversation_id.as_bytes());
        self.scratch_workspace_for(&format!("worker-{:x}", digest.finalize()))
    }

    pub fn prepare_worker_workspace(
        &self,
        user_id: &str,
        parent_run_id: &str,
        conversation_id: &str,
    ) -> Result<PathBuf, String> {
        let parent = self
            .active
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .values()
            .find(|session| {
                !session.is_worker && session.user_id == user_id && session.run_id == parent_run_id
            })
            .map(|session| session.scratch_workspace.clone())
            .ok_or("The parent Run has no active sandbox workspace.")?;
        let workspace = self.worker_scratch_workspace_for(parent_run_id, conversation_id);
        prepare_from_parent(&parent, &workspace)?;
        Ok(workspace)
    }

    pub fn spawn_worker_session(
        &self,
        request: &SpawnRequest,
        secret: &str,
        mutating: bool,
    ) -> Result<(), String> {
        let lease = self
            .runner_launch_lease(&request.user_id)
            .map_err(|error| error.to_string())?;
        let run_id = request
            .capability
            .run_id
            .as_deref()
            .filter(|run_id| {
                request
                    .isolation
                    .as_ref()
                    .and_then(|spec| spec.run_id.as_deref())
                    == Some(*run_id)
            })
            .ok_or("The sandbox worker's Run could not be verified.")?;
        let now = chrono::Utc::now().timestamp_millis();
        let allowed_access = request.capability.orchestration;
        let verified = self
            .store
            .verify_conversation_capability(secret, now)?
            .is_some_and(|scope| {
                scope.user_id == request.user_id
                    && scope.thread_id == request.thread_id
                    && scope.conversation_id == request.conversation_id
                    && scope.run_id.as_deref() == Some(run_id)
                    && scope.orchestration == allowed_access
                    && matches!(
                        allowed_access,
                        OrchestrationAccess::Member | OrchestrationAccess::Delegate
                    )
            });
        if !verified {
            return Err("The sandbox worker's tool access could not be verified.".into());
        }
        let expected = self.worker_scratch_workspace_for(run_id, &request.conversation_id);
        let workspace = self
            .store
            .orchestration_isolated_workspace(&request.user_id, &request.conversation_id)?
            .ok_or("The sandbox worker's workspace was not recorded.")?;
        if workspace.thread_id != request.thread_id
            || Path::new(&workspace.path) != expected
            || Path::new(&request.worktree_path) != expected
        {
            return Err("The sandbox worker's workspace does not match its recorded scope.".into());
        }

        let workspace_read_only = !mutating;
        {
            let mut active = self
                .active
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            self.validate_runner_launch(lease.as_ref())
                .map_err(|error| error.to_string())?;
            if let Some(session) = active.get_mut(&request.conversation_id) {
                if !session.is_worker
                    || session.user_id != request.user_id
                    || session.run_id != run_id
                    || session.workspace_read_only != workspace_read_only
                {
                    return Err("A different sandbox already uses this conversation.".into());
                }
                session.mcp_token = secret.to_owned();
                return Ok(());
            }
        }
        let session = launch_sandbox_session(
            self,
            request,
            Some(secret),
            workspace_read_only,
            lease.as_ref(),
        )
        .map_err(|error| error.to_string())?;
        self.install_launched_session(&request.conversation_id, session, lease.as_ref())
            .map_err(|error| error.to_string())
    }

    pub fn is_worker_turn_quiescent(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<bool, String> {
        let active = self
            .active
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        match active.get(conversation_id) {
            Some(session) if session.is_worker && session.user_id == user_id => {
                Ok(session.turn.as_ref().is_none_or(|turn| !turn.is_running()))
            }
            Some(_) => Err("The sandbox worker is outside this account.".into()),
            None => Ok(false),
        }
    }

    pub fn interrupt_worker(&self, user_id: &str, conversation_id: &str) -> Result<(), String> {
        let session = {
            let mut active = self
                .active
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            match active.get(conversation_id) {
                Some(session) if session.is_worker && session.user_id == user_id => {
                    active.remove(conversation_id)
                }
                Some(_) => return Err("The sandbox worker is outside this account.".into()),
                None => None,
            }
        };
        if let Some(session) = session {
            if !finish_and_export(
                &self.store,
                &self.exports_root,
                conversation_id,
                session,
                false,
                chrono::Utc::now().timestamp_millis(),
                &self.runtime,
            ) {
                return Err("The sandbox worker could not be stopped.".into());
            }
            return Ok(());
        }
        let worker = self
            .store
            .orchestration_sandbox_worker(conversation_id)?
            .filter(|worker| worker.user_id == user_id)
            .ok_or("The sandbox worker is outside this account.")?;
        let Some(path) = worker.path else {
            // A session can only be started once its workspace is recorded.
            return Ok(());
        };
        if !self.is_scratch_workspace(Path::new(&path))
            || !remove_container(&container_name(&worker_container_key(conversation_id)))
        {
            return Err("The sandbox worker could not be stopped.".into());
        }
        Ok(())
    }
}

pub(super) fn worker_container_key(conversation_id: &str) -> String {
    format!("worker-{:x}", Sha256::digest(conversation_id.as_bytes()))
}

fn prepare_from_parent(parent: &Path, workspace: &Path) -> Result<(), String> {
    let baseline =
        baseline_git_dir(parent).map_err(|_| "The parent sandbox baseline is unavailable.")?;
    let marker = Directory::open(
        baseline_dir(parent).map_err(|_| "The parent sandbox path is invalid.")?,
        false,
    )
    .and_then(|directory| directory.read_small("baseline-ready", 256))
    .map_err(|_| "The parent sandbox baseline could not be read.")?;
    let (_, base) = marker
        .trim_end()
        .split_once('\n')
        .ok_or("The parent sandbox baseline is invalid.")?;
    if verify_isolated_clone(workspace, WORKER_BRANCH, base) {
        return Ok(());
    }
    materialize_clone(
        &baseline,
        workspace,
        WORKER_BRANCH,
        base,
        &CancelToken::default(),
        Some(parent),
    )
}

pub(super) fn seed_worker_checkout(
    source: &Path,
    checkout: &Path,
    branch: &str,
    base: &str,
) -> Result<(), String> {
    // Set the isolated index from the trusted commit. Copy the parent's live
    // files separately, so parent additions and deletions survive delegation.
    let branch_ref = format!("refs/heads/{branch}");
    git_words(
        git_cmd(checkout),
        &["symbolic-ref", "HEAD", &branch_ref],
        "Could not name the sandbox worker branch.",
    )?;
    git_words(
        git_cmd(checkout),
        &["update-ref", "HEAD", base],
        "Could not set the sandbox worker base.",
    )?;
    git_words(
        git_cmd(checkout),
        &["read-tree", base],
        "Could not stage the sandbox worker index.",
    )?;
    let source = Directory::open(source, false)
        .map_err(|_| "The parent sandbox workspace is unavailable.")?;
    let destination = Directory::open(checkout, false)
        .map_err(|_| "The sandbox worker staging directory is unavailable.")?;
    CopyBudget::new()
        .copy(&source, &destination, true, &|relative| {
            relative
                .file_name()
                .is_some_and(|name| name.eq_ignore_ascii_case(".git"))
                || relative == Path::new(".mcp.json")
        })
        .map_err(|_| "Could not copy the bounded sandbox worker workspace.".into())
}

#[cfg(test)]
#[path = "worker_tests.rs"]
mod tests;
