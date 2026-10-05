//! The one way a new Goal gets its repository-visible key, `EXE-<n>`.
//!
//! The database knows this machine's Goals, but committed plan folders can
//! arrive with a pull from people whose Goals it has never seen. A new key is
//! therefore above both, so a plan created here never reuses the key of a plan
//! already in a checkout.

use rusqlite::Connection;

use super::super::checkouts::repository_checkouts;
use crate::exec::plan::scan::highest_plan_number;
use crate::goal::{next_goal_key, GoalKey, KeyPrefix};

const KEY_PREFIX: &str = "EXE";

/// The next key for `repository_id`, above every local Goal and every plan
/// folder in the repository's checkouts. Call it inside the transaction that
/// inserts the Goal, so two allocations cannot pick the same database key.
pub(crate) fn allocate_goal_key(
    connection: &Connection,
    repository_id: &str,
) -> Result<GoalKey, String> {
    let prefix = KeyPrefix::parse(KEY_PREFIX).map_err(|error| error.to_string())?;
    let from_database =
        next_goal_key(connection, repository_id, &prefix).map_err(|error| error.to_string())?;
    let database_sequence: i64 = from_database
        .as_str()
        .strip_prefix("EXE-")
        .and_then(|number| number.parse().ok())
        .ok_or_else(|| "Goal key is malformed.".to_string())?;
    // A repository row that cannot be read leaves only the database floor.
    let disk_floor = repository_checkouts(connection, repository_id)
        .map(|checkouts| highest_plan_number(&checkouts.paths))
        .unwrap_or(0);
    let disk_sequence = i64::try_from(disk_floor).unwrap_or(i64::MAX - 1) + 1;
    if database_sequence >= disk_sequence {
        return Ok(from_database);
    }
    GoalKey::from_sequence(&prefix, disk_sequence).map_err(|error| error.to_string())
}

#[cfg(test)]
#[path = "key_allocation_tests.rs"]
mod tests;
