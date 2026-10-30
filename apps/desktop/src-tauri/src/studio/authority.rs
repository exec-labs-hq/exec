use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::{
    authority_observation::{AuthorityClock, AuthorityObservation, AuthorityPass},
    deadline::Deadline,
    file_io,
    state::{Project, StudioState},
};

#[derive(Clone)]
pub(crate) struct Grant {
    pub(crate) thread_id: String,
    pub(crate) actor: String,
    pub(crate) local_epoch: u64,
    pub(crate) account_epoch: u64,
    pub(crate) worktree: PathBuf,
    pub(crate) roots: Vec<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Response {
    worktree_path: String,
    roots: Vec<String>,
    account_epoch: u64,
}

pub(crate) async fn authorize(
    state: &Arc<StudioState>,
    thread_id: &str,
    deadline: Deadline,
) -> Result<Grant, ServiceError> {
    authorize_observed(state, thread_id, deadline, AuthorityClock::inert()).await
}

pub(crate) async fn authorize_observed(
    state: &Arc<StudioState>,
    thread_id: &str,
    deadline: Deadline,
    mut observation: AuthorityClock,
) -> Result<Grant, ServiceError> {
    if thread_id.is_empty() || thread_id.len() > 256 {
        return Err(super::host::errors::invalid());
    }
    let epoch = state.auth.transition_epoch();
    crate::auth::require_workspace_session(
        &state.app,
        &state.auth,
        deadline.remaining(Duration::from_secs(20))?,
    )
    .await?;
    let user = state
        .auth
        .verified_principal_parts()
        .map(|parts| parts.0)
        .ok_or_else(|| ServiceError::new("signed_out", "Sign in to continue.", false))?;
    state.require_epoch(epoch)?;
    observation.native_session_finished();
    let supervisor = state.daemon.clone();
    let thread = thread_id.to_owned();
    let result = state
        .blocking(deadline, Duration::from_secs(8), move || {
            supervisor.authorize_studio_worktree(thread, None)
        })
        .await?;
    state.require_epoch(epoch)?;
    observation.daemon_finished();
    let response: Response =
        serde_json::from_value(result).map_err(|_| super::host::errors::unavailable())?;
    if response.worktree_path.len() > 4096
        || response.roots.is_empty()
        || response.roots.len() > 2048
        || response.roots.iter().any(|root| root.len() > 4096)
    {
        return Err(super::host::errors::unavailable());
    }
    let roots = response.roots.clone();
    let worktree = PathBuf::from(response.worktree_path);
    let checked = state
        .blocking(deadline, Duration::from_secs(42), move || {
            let canonical = exec_domain::fs::ensure_registered_path(&worktree, &roots)
                .map_err(|_| super::host::errors::unavailable())?;
            file_io::directory(&canonical, false)
        })
        .await?;
    state.require_epoch(epoch)?;
    deadline.remaining(Duration::from_secs(42))?;
    observation.native_path_finished();
    Ok(Grant {
        thread_id: thread_id.to_owned(),
        actor: format!("person:{user}"),
        local_epoch: epoch,
        account_epoch: response.account_epoch,
        worktree: checked,
        roots: response.roots,
    })
}

pub(crate) async fn project(
    state: &Arc<StudioState>,
    project_id: &str,
    client_id: Option<&str>,
    deadline: Deadline,
) -> Result<(Arc<Project>, Grant), ServiceError> {
    project_observed(
        state,
        project_id,
        client_id,
        deadline,
        &AuthorityObservation::inert(),
    )
    .await
}

pub(crate) async fn project_observed(
    state: &Arc<StudioState>,
    project_id: &str,
    client_id: Option<&str>,
    deadline: Deadline,
    observation: &AuthorityObservation,
) -> Result<(Arc<Project>, Grant), ServiceError> {
    let project = state.project(project_id, client_id)?;
    let grant = authorize_observed(
        state,
        &project.grant.thread_id,
        deadline,
        observation.pass(AuthorityPass::Final),
    )
    .await?;
    if grant.local_epoch != project.grant.local_epoch
        || grant.account_epoch != project.grant.account_epoch
        || grant.actor != project.grant.actor
        || grant.worktree != project.grant.worktree
    {
        return Err(ServiceError::new(
            "not_found",
            "Open this canvas again to continue.",
            false,
        ));
    }
    state.require_epoch(grant.local_epoch)?;
    Ok((project, grant))
}

pub(crate) fn same_grant(expected: &Grant, current: &Grant) -> Result<(), ServiceError> {
    if expected.local_epoch != current.local_epoch
        || expected.account_epoch != current.account_epoch
        || expected.actor != current.actor
        || expected.thread_id != current.thread_id
        || expected.worktree != current.worktree
    {
        return Err(super::host::errors::unavailable());
    }
    Ok(())
}
