//! Send budgets count accepted sends, independently of inbox retention.

use rusqlite::{params, Connection};

use super::identity::Agent;
use crate::orchestration::delegation_policy::{
    INTERRUPTS_PER_TARGET, SENDS_PER_AGENT, SENDS_PER_PAIR, SENDS_PER_RUN, SEND_WINDOW_MS,
};
use crate::orchestration::refusal::ServiceRefusal;
use crate::store::db_error;

fn count(connection: &Connection, sql: &str, args: &[&dyn rusqlite::ToSql]) -> Result<i64, String> {
    connection
        .query_row(sql, args, |row| row.get(0))
        .map_err(db_error)
}

/// `rate_limited` when `sender` has already sent too much, to anyone, to this
/// recipient, or in the Run, in the last window. Messages the system writes do
/// not count: an agent cannot be throttled by Exec's own announcements.
pub(super) fn check_rate(
    connection: &Connection,
    sender: &Agent,
    recipient_id: &str,
    interrupting: bool,
    now_ms: i64,
) -> Result<(), ServiceRefusal> {
    let since = now_ms - SEND_WINDOW_MS;
    let by_agent = count(
        connection,
        "SELECT COUNT(*) FROM orchestration_send_events
         WHERE run_id = ?1 AND from_path = ?2 AND created_at_ms > ?3",
        params![sender.run_id, sender.path.as_str(), since],
    )?;
    let by_pair = count(
        connection,
        "SELECT COUNT(*) FROM orchestration_send_events
         WHERE run_id = ?1 AND from_path = ?2 AND to_worker_id = ?3 AND created_at_ms > ?4",
        params![sender.run_id, sender.path.as_str(), recipient_id, since],
    )?;
    let in_run = count(
        connection,
        "SELECT COUNT(*) FROM orchestration_send_events
         WHERE run_id = ?1 AND created_at_ms > ?2",
        params![sender.run_id, since],
    )?;
    let interrupts = if interrupting {
        count(
            connection,
            "SELECT COUNT(*) FROM orchestration_send_events
             WHERE to_worker_id = ?1 AND interrupt = 1 AND created_at_ms > ?2",
            params![recipient_id, since],
        )?
    } else {
        0
    };
    let limited = by_agent >= SENDS_PER_AGENT
        || by_pair >= SENDS_PER_PAIR
        || in_run >= SENDS_PER_RUN
        || interrupts >= INTERRUPTS_PER_TARGET;
    if limited {
        return Err(ServiceRefusal::new("rate_limited"));
    }
    Ok(())
}

#[cfg(test)]
#[path = "send_limits_tests.rs"]
mod tests;
