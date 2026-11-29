//! Verified caller & owner workspace scope resolution for `remote_tools`.

use std::path::{Path, PathBuf};

use exec_domain::reliability::ServiceError;
use exec_domain::store::Store;
use exec_mcp_hub::Principal;
use exec_mcp_protocol::tool::{ErrorCode, ToolError};

#[derive(Clone, Debug)]
pub struct CallerScope {
    pub user_id: String,
    pub project_id: String,
    pub thread_id: String,
    pub conversation_id: Option<String>,
    pub run_id: Option<String>,
    pub worktree: PathBuf,
}

impl CallerScope {
    pub fn artifact_key(&self) -> &str {
        self.conversation_id.as_deref().unwrap_or(&self.thread_id)
    }

    pub fn from_principal(store: &Store, principal: &Principal) -> Result<Self, ToolError> {
        let denied =
            || ToolError::new(ErrorCode::NotAllowed, "This session's access is not valid.");
        let (user_id, thread_id, conversation_id, run_id, pinned_ws) = match principal {
            Principal::Conversation(s) => (
                s.user_id.clone(),
                s.thread_id.clone(),
                Some(s.conversation_id.clone()),
                s.run_id.clone(),
                None,
            ),
            Principal::Terminal(s) => (
                s.user_id.clone(),
                s.thread_id.clone(),
                None,
                None,
                Some(s.workspace_path.clone()),
            ),
            Principal::Canvas(s) => (
                s.user_id.clone(),
                s.thread_id.clone(),
                None,
                Some(s.run_id.clone()),
                None,
            ),
            Principal::ExternalClient(s) => (
                s.user_id.clone(),
                s.thread_id.clone(),
                None,
                s.run_id.clone(),
                Some(s.workspace_path.clone()),
            ),
            Principal::LocalUser => return Err(denied()),
        };

        let thread = store
            .active_repository_thread(&user_id, &thread_id)
            .ok()
            .flatten()
            .ok_or_else(denied)?;
        let project_id = thread.repository_id.ok_or_else(denied)?;
        let raw_checkout = match conversation_id.as_deref() {
            Some(cid) => match store
                .orchestration_isolated_workspace(&user_id, cid)
                .map_err(|_| denied())?
            {
                Some(iso) if iso.thread_id == thread_id => iso.path,
                Some(_) => return Err(denied()),
                None => thread.worktree_path,
            },
            None => thread.worktree_path,
        };
        let worktree = Path::new(&raw_checkout)
            .canonicalize()
            .map_err(|_| denied())?;
        if !worktree.is_dir() {
            return Err(denied());
        }
        if let Some(ws) = pinned_ws {
            if Path::new(&ws).canonicalize().map_err(|_| denied())? != worktree {
                return Err(denied());
            }
        }
        Ok(Self {
            user_id,
            project_id,
            thread_id,
            conversation_id,
            run_id,
            worktree,
        })
    }
}

pub fn resolve_owner_scope(
    store: &Store,
    user_id: &str,
    conversation_id: Option<&str>,
    thread_id: Option<&str>,
    project_id: Option<&str>,
) -> Result<CallerScope, ServiceError> {
    let forbidden = || {
        ServiceError::new(
            "not_allowed",
            "You do not have access to this workspace.",
            false,
        )
    };
    if user_id.trim().is_empty() {
        return Err(forbidden());
    }
    let resolved_tid = if let Some(cid) = conversation_id.filter(|s| !s.trim().is_empty()) {
        let tid = store
            .conversation_thread_id_for_owner(user_id, cid)
            .map_err(|_| ServiceError::internal())?
            .ok_or_else(forbidden)?;
        if thread_id
            .filter(|s| !s.is_empty())
            .is_some_and(|given| given != tid)
        {
            return Err(forbidden());
        }
        tid
    } else if let Some(tid) = thread_id.filter(|s| !s.is_empty()) {
        tid.to_owned()
    } else if let Some(pid) = project_id.filter(|s| !s.is_empty()) {
        store
            .latest_active_thread_for_repository(user_id, pid)
            .map_err(|_| ServiceError::internal())?
            .ok_or_else(forbidden)?
    } else {
        return Err(ServiceError::new(
            "invalid_request",
            "Provide a conversation_id, thread_id, or project_id.",
            false,
        ));
    };

    let thread = store
        .active_repository_thread(user_id, &resolved_tid)
        .map_err(|_| ServiceError::internal())?
        .ok_or_else(forbidden)?;
    let repo_id = thread.repository_id.ok_or_else(forbidden)?;
    if project_id
        .filter(|s| !s.is_empty())
        .is_some_and(|given| given != repo_id)
    {
        return Err(forbidden());
    }
    let worktree = Path::new(&thread.worktree_path)
        .canonicalize()
        .or_else(|_| {
            let repo = store
                .repository(user_id, &repo_id)
                .ok()
                .flatten()
                .ok_or(())?;
            Path::new(&repo.path).canonicalize().map_err(|_| ())
        })
        .map_err(|_| forbidden())?;
    Ok(CallerScope {
        user_id: user_id.to_owned(),
        project_id: repo_id,
        thread_id: resolved_tid,
        conversation_id: conversation_id.filter(|s| !s.is_empty()).map(str::to_owned),
        run_id: None,
        worktree,
    })
}

pub fn verify_loop_owner(store: &Store, user_id: &str, loop_id: &str) -> Result<(), ServiceError> {
    let exists = store
        .owns_active_loop(user_id, loop_id)
        .map_err(|_| ServiceError::internal())?;
    exists
        .then_some(())
        .ok_or_else(|| ServiceError::new("not_allowed", "That Loop is unavailable.", false))
}
