use crate::reliability::ServiceError;
use crate::store::tasks::TaskPage;
use crate::store::Store;

/// The signed-in person's bots, newest activity first. Every bot owns its own folder, so there is
/// no shared scope to prepare before listing.
pub fn load_tasks_for_user(
    store: &Store,
    user_id: &str,
    cursor: Option<&str>,
    limit: i64,
) -> Result<TaskPage, ServiceError> {
    store.tasks_page(user_id, cursor, limit).map_err(|error| {
        if error == "Task cursor is malformed" {
            ServiceError::new(
                "invalid_cursor",
                "The bot list could not continue. Reload it and try again.",
                true,
            )
        } else {
            ServiceError::internal()
        }
    })
}

/// Archives remain readable even if their folder is missing.
pub fn load_archived_tasks_for_user(
    store: &Store,
    user: &str,
    cursor: Option<&str>,
    limit: i64,
) -> Result<TaskPage, ServiceError> {
    store
        .archived_tasks_page(user, cursor, limit)
        .map_err(|_| ServiceError::internal())
}
