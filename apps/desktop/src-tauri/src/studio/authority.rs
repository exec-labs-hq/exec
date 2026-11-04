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
    /// View only: an archived personal chat. Mutating commands refuse a read-only grant.
    pub(crate) read_only: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Response {
    worktree_path: String,
    roots: Vec<String>,
    account_epoch: u64,
    #[serde(default)]
    access: Option<String>,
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
    observation: AuthorityClock,
) -> Result<Grant, ServiceError> {
    authorize_as(state, thread_id, deadline, observation, false).await
}

/// For opening and reading callers: an archived personal chat answers with a view-only grant.
pub(crate) async fn authorize_readable_observed(
    state: &Arc<StudioState>,
    thread_id: &str,
    deadline: Deadline,
    observation: AuthorityClock,
) -> Result<Grant, ServiceError> {
    authorize_as(state, thread_id, deadline, observation, true).await
}

async fn authorize_as(
    state: &Arc<StudioState>,
    thread_id: &str,
    deadline: Deadline,
    mut observation: AuthorityClock,
    allow_read_only: bool,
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
            supervisor.authorize_studio_worktree(thread, None, allow_read_only)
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
        read_only: response.access.as_deref() == Some("read_only"),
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
    // Every caller that is not explicitly a reader mutates, and a view-only project never does.
    if project.grant.read_only {
        return Err(read_only());
    }
    project_checked(state, project, deadline, observation, false).await
}

/// For callers that only read or export: a view-only project stays reachable.
pub(crate) async fn project_readable(
    state: &Arc<StudioState>,
    project_id: &str,
    client_id: Option<&str>,
    deadline: Deadline,
) -> Result<(Arc<Project>, Grant), ServiceError> {
    project_readable_observed(
        state,
        project_id,
        client_id,
        deadline,
        &AuthorityObservation::inert(),
    )
    .await
}

pub(crate) async fn project_readable_observed(
    state: &Arc<StudioState>,
    project_id: &str,
    client_id: Option<&str>,
    deadline: Deadline,
    observation: &AuthorityObservation,
) -> Result<(Arc<Project>, Grant), ServiceError> {
    let project = state.project(project_id, client_id)?;
    let readable = project.grant.read_only;
    project_checked(state, project, deadline, observation, readable).await
}

async fn project_checked(
    state: &Arc<StudioState>,
    project: Arc<Project>,
    deadline: Deadline,
    observation: &AuthorityObservation,
    allow_read_only: bool,
) -> Result<(Arc<Project>, Grant), ServiceError> {
    let grant = authorize_as(
        state,
        &project.grant.thread_id,
        deadline,
        observation.pass(AuthorityPass::Final),
        allow_read_only,
    )
    .await?;
    if grant.local_epoch != project.grant.local_epoch
        || grant.account_epoch != project.grant.account_epoch
        || grant.actor != project.grant.actor
        || grant.worktree != project.grant.worktree
        || grant.read_only != project.grant.read_only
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

fn read_only() -> ServiceError {
    ServiceError::new(
        "read_only",
        "This chat is archived. Restore it to make changes.",
        false,
    )
}

pub(crate) fn same_grant(expected: &Grant, current: &Grant) -> Result<(), ServiceError> {
    if expected.local_epoch != current.local_epoch
        || expected.account_epoch != current.account_epoch
        || expected.actor != current.actor
        || expected.thread_id != current.thread_id
        || expected.worktree != current.worktree
        || expected.read_only != current.read_only
    {
        return Err(super::host::errors::unavailable());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grant(read_only: bool) -> Grant {
        Grant {
            thread_id: "thread".into(),
            actor: "person:test".into(),
            local_epoch: 1,
            account_epoch: 1,
            worktree: PathBuf::from("/tmp/scope"),
            roots: vec!["/tmp/scope".into()],
            read_only,
        }
    }

    #[test]
    fn a_view_only_grant_is_never_the_same_as_a_writable_one() {
        assert!(same_grant(&grant(true), &grant(true)).is_ok());
        assert!(same_grant(&grant(false), &grant(true)).is_err());
        assert!(same_grant(&grant(true), &grant(false)).is_err());
    }
}
