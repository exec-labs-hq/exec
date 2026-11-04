//! An owned, active personal chat's Task folder as a Studio and Artifact worktree.
//!
//! Exactly that one folder is granted: it is never added to the registered roots, an archived
//! chat is refused (its host stays closed until restore), and a repository thread, the legacy
//! shared Task scope and another account's chat are not personal scopes.

use std::path::PathBuf;

use exec_domain::reliability::ServiceError;
use exec_domain::store::tasks::PersonalScopeAccess;

use crate::services::Services;

pub(super) struct PersonalFolder {
    pub(super) thread_id: String,
    pub(super) path: PathBuf,
}

/// `Ok(None)` for anything that is not the owner's active personal chat with a real folder.
pub(super) fn active(
    services: &Services,
    user: &str,
    thread_id: &str,
) -> Result<Option<PersonalFolder>, ServiceError> {
    Ok(readable(services, user, thread_id)?
        .filter(|(_, read_only)| !read_only)
        .map(|(folder, _)| folder))
}

/// The owner's personal chat folder, active (`false`) or archived (`true`, view only). Only a
/// caller that asked for a read-only grant may be handed the archived one.
pub(super) fn readable(
    services: &Services,
    user: &str,
    thread_id: &str,
) -> Result<Option<(PersonalFolder, bool)>, ServiceError> {
    let Some(scope) = services
        .store
        .personal_task_scope(user, thread_id)
        .map_err(|_| ServiceError::internal())?
    else {
        return Ok(None);
    };
    let read_only = scope.access != PersonalScopeAccess::Edit;
    Ok(services
        .tasks
        .resolve_execution_directory(&scope.thread)
        .ok()
        .filter(|path| path.is_dir())
        .map(|path| {
            (
                PersonalFolder {
                    thread_id: scope.thread.id,
                    path,
                },
                read_only,
            )
        }))
}
