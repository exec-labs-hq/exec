//! The number of a new plan folder, `EXE-<n>`.
//!
//! `plan_sessions` knows this machine's plans, including ones whose folder was
//! later deleted, and committed folders can arrive with a pull from people whose
//! sessions it has never seen. A new number is therefore above both, so a plan
//! created here never reuses the number of a plan already in a checkout.

use rusqlite::{params, Connection};

use super::super::checkouts::repository_checkouts;
use crate::exec::plan::parse_folder_name;
use crate::exec::plan::scan::highest_plan_number;

/// The next plan number for `repository_id`, above every recorded session and
/// every plan folder in the repository's checkouts.
pub(super) fn next_plan_number(
    connection: &Connection,
    repository_id: &str,
) -> Result<u64, String> {
    let mut statement = connection
        .prepare("SELECT plan_folder FROM plan_sessions WHERE repository_id = ?1")
        .map_err(|error| error.to_string())?;
    let recorded = statement
        .query_map(params![repository_id], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?
        .filter_map(Result::ok)
        .filter_map(|folder| {
            parse_folder_name(&folder)
                .ok()?
                .strip_prefix("EXE-")?
                .parse::<u64>()
                .ok()
        })
        .max()
        .unwrap_or(0);
    // A repository row that cannot be read leaves only the recorded floor.
    let on_disk = repository_checkouts(connection, repository_id)
        .map(|checkouts| highest_plan_number(&checkouts.paths))
        .unwrap_or(0);
    Ok(recorded.max(on_disk) + 1)
}
