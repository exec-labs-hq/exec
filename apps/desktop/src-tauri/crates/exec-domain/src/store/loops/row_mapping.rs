use super::*;

pub const LOOP_COLUMNS: &str =
    "id, organization_id, repository_id, name, objective, loop_type, state, \
     schedule_local_time, schedule_weekdays, schedule_timezone, max_run_seconds, version, \
     next_due_at_ms, created_at_ms, updated_at_ms";

pub fn loop_from_row(row: &Row<'_>) -> rusqlite::Result<LoopRecord> {
    let loop_type: String = row.get(5)?;
    let state: String = row.get(6)?;
    let local_time: Option<String> = row.get(7)?;
    let weekdays: Option<i64> = row.get(8)?;
    let timezone: Option<String> = row.get(9)?;
    Ok(LoopRecord {
        id: row.get(0)?,
        organization_id: row.get(1)?,
        project_id: row.get(2)?,
        name: row.get(3)?,
        objective: row.get(4)?,
        loop_type: if loop_type == "scheduled" {
            LoopType::Scheduled
        } else {
            LoopType::Goal
        },
        state: if state == "paused" {
            LoopState::Paused
        } else {
            LoopState::Enabled
        },
        schedule: match (local_time, weekdays, timezone) {
            (Some(local_time), Some(weekdays), Some(timezone)) => Some(Schedule {
                local_time,
                weekdays,
                timezone,
            }),
            _ => None,
        },
        max_run_seconds: row.get(10)?,
        version: row.get(11)?,
        next_due_at_ms: row.get(12)?,
        created_at_ms: row.get(13)?,
        updated_at_ms: row.get(14)?,
    })
}

pub const RUN_COLUMNS: &str =
    "id, loop_id, repository_id, trigger_kind, status, scheduled_for_ms, \
     version, definition_version, snapshot_name, snapshot_max_run_seconds, deadline_at_ms, \
     started_at_ms, terminal_at_ms, reason_code, created_at_ms, updated_at_ms";

pub fn run_from_row(row: &Row<'_>) -> rusqlite::Result<RunRecord> {
    let trigger: String = row.get(3)?;
    let status: String = row.get(4)?;
    let map_error = |message: String| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, message.into())
    };
    Ok(RunRecord {
        id: row.get(0)?,
        loop_id: row.get(1)?,
        project_id: row.get(2)?,
        trigger_kind: TriggerKind::parse(&trigger).map_err(map_error)?,
        status: RunStatus::parse(&status).map_err(map_error)?,
        scheduled_for_ms: row.get(5)?,
        version: row.get(6)?,
        definition_version: row.get(7)?,
        name: row.get(8)?,
        max_run_seconds: row.get(9)?,
        deadline_at_ms: row.get(10)?,
        started_at_ms: row.get(11)?,
        terminal_at_ms: row.get(12)?,
        reason_code: row.get(13)?,
        created_at_ms: row.get(14)?,
        updated_at_ms: row.get(15)?,
    })
}

// ---------------------------------------------------------------------------
// Capacity
// ---------------------------------------------------------------------------

/// Runs that are executing, expressed once so the dispatcher and every display
/// can never disagree about what "busy" means.
///
/// Executing is `preparing` or `ready`: Git work in flight, or a workspace on
/// disk that is live. Three states are deliberately absent.
///
/// `queued` is absent because a waiting Run consumes nothing. It has no
/// worktree, no process, and no lease. Counting it was the bug that turned a
/// bounded queue into a hard ceiling on how much work a Project could ever be
/// asked to do.
///
/// `blocked` is absent because it is a state that waits for a person, and a
/// person may take days. A blocked Run that still holds a worktree does occupy
/// disk, but disk is bounded by retention (the reaper), not by execution slots.
/// Charging an execution slot for it was how ten blocked Runs could stop a
/// The Run columns, qualified for a query that joins another table.
pub fn qualified_run_columns(alias: &str) -> String {
    RUN_COLUMNS
        .split(", ")
        .map(|column| format!("{alias}.{}", column.trim()))
        .collect::<Vec<_>>()
        .join(", ")
}
