//! Checked native open and temporary ownership for a retained Canvas call.
use std::sync::Arc;

use exec_domain::reliability::ServiceError;

use super::{authority_call::Recheck, identity::hidden_client_id};
use crate::studio::{
    authority::{self, Grant},
    deadline::Deadline,
    files::Root,
    project_access,
    state::{Project, StudioState},
};

/// Saved sessions keep their existing hidden client. A private draft holds only this call's
/// binding, so an open chat cannot pin Save or Discard.
pub(super) async fn open_project(
    state: &Arc<StudioState>,
    session: &str,
    grant: &Grant,
    target: (&str, &str, Root),
    recheck: &Recheck,
    deadline: Deadline,
) -> Result<(Arc<Project>, ClientLease), ServiceError> {
    let (canvas, slug, root) = target;
    let temporary = root.is_draft();
    let id = if temporary {
        hidden_client_id(&uuid::Uuid::new_v4().to_string())
    } else {
        hidden_client_id(session)
    };
    let lease = ClientLease {
        state: state.clone(),
        project_id: canvas.to_owned(),
        id,
        temporary,
    };
    if let Ok(project) = state.project(canvas, Some(&lease.id)) {
        if project.root != root || project.slug != slug {
            return Err(ServiceError::new(
                "not_found",
                "That canvas was not found.",
                false,
            ));
        }
        authority::same_grant(grant, &project.grant)?;
        return Ok((project, lease));
    }
    let before_effect = |deadline: Deadline| {
        let (state, recheck, expected) = (state.clone(), recheck.clone(), grant.clone());
        async move {
            recheck(deadline).await?;
            let current = authority::authorize(&state, &expected.thread_id, deadline).await?;
            authority::same_grant(&expected, &current)
        }
    };
    let opened = project_access::open_checked_with_identity(
        state,
        grant,
        project_access::OpenTarget {
            root,
            slug,
            editor_project_id: None,
            observation: &mut project_access::OpeningObservation::inert(),
        },
        canvas,
        &lease.id,
        deadline,
        before_effect,
    )
    .await?;
    Ok((opened.project, lease))
}

pub(super) struct ClientLease {
    state: Arc<StudioState>,
    project_id: String,
    pub(super) id: String,
    temporary: bool,
}

impl Drop for ClientLease {
    fn drop(&mut self) {
        if self.temporary {
            let _ = self.state.retire_client(&self.project_id, &self.id);
        }
    }
}
