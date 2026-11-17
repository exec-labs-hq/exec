//! Native-terminal proof and checkout authority, independent of managed conversation records.
use exec_domain::pty::{TerminalToolGrants, TerminalToolScope};
use exec_domain::store::Store;
use exec_mcp_hub::TerminalScope;
use std::{path::Path, sync::Arc};

pub(super) struct TerminalAuthority {
    pub(super) grants: Arc<TerminalToolGrants>,
    pub(super) store: Arc<Store>,
}

impl TerminalAuthority {
    pub(super) fn for_process(&self, process_id: u32) -> Option<TerminalScope> {
        self.checked(self.grants.for_process(process_id)?)
    }

    pub(super) fn verify(&self, token: &str) -> Option<TerminalScope> {
        self.checked(self.grants.verify(token)?)
    }

    fn checked(&self, scope: TerminalToolScope) -> Option<TerminalScope> {
        let verified = TerminalScope {
            user_id: scope.user_id,
            account_epoch: scope.account_epoch,
            thread_id: scope.thread_id,
            terminal_id: scope.terminal_id,
            project_id: scope.project_id,
            workspace_path: scope.workspace_path,
            harness_id: scope.harness_id,
            capability_id: scope.capability_id,
            expires_at_ms: scope.expires_at_ms,
        };
        self.valid(&verified).then_some(verified)
    }

    pub(super) fn valid(&self, scope: &TerminalScope) -> bool {
        let stored = TerminalToolScope {
            user_id: scope.user_id.clone(),
            account_epoch: scope.account_epoch,
            thread_id: scope.thread_id.clone(),
            terminal_id: scope.terminal_id.clone(),
            project_id: scope.project_id.clone(),
            workspace_path: scope.workspace_path.clone(),
            harness_id: scope.harness_id.clone(),
            capability_id: scope.capability_id.clone(),
            expires_at_ms: scope.expires_at_ms,
        };
        if !self.grants.valid(&stored) {
            return false;
        }
        let Some(thread) = self
            .store
            .active_repository_thread(&scope.user_id, &scope.thread_id)
            .ok()
            .flatten()
        else {
            return false;
        };
        let Ok(roots) = self.store.registered_roots(&scope.user_id) else {
            return false;
        };
        thread.repository_id.as_deref() == Some(&scope.project_id)
            && exec_domain::fs::ensure_registered_path(Path::new(&thread.worktree_path), &roots)
                .is_ok_and(|path| path.is_dir() && path == Path::new(&scope.workspace_path))
            && self.grants.valid(&stored)
    }
}
