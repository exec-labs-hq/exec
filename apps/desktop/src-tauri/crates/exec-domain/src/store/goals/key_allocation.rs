//! The one way a new Goal gets its repository-visible key, `EXE-<n>`.
//!
//! The key is local to this machine's Goals. Plan folders have their own
//! number space in `store/plans`, so the two never constrain each other.

use rusqlite::Connection;

use crate::goal::{next_goal_key, GoalKey, KeyPrefix};

const KEY_PREFIX: &str = "EXE";

/// The next key for `repository_id`, above every local Goal. Call it inside the
/// transaction that inserts the Goal, so two allocations cannot pick the same
/// database key.
pub(crate) fn allocate_goal_key(
    connection: &Connection,
    repository_id: &str,
) -> Result<GoalKey, String> {
    let prefix = KeyPrefix::parse(KEY_PREFIX).map_err(|error| error.to_string())?;
    next_goal_key(connection, repository_id, &prefix).map_err(|error| error.to_string())
}
