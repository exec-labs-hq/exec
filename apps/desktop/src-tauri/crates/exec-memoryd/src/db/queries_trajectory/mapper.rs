//! SQLite row mapping and timestamp normalization for trajectory queries.

use exec_memory_protocol::types::{CoverageLevel, TrajectoryRecord};

pub(super) fn normalize_ts_ms(timestamp: i64) -> i64 {
    if timestamp > 0 && timestamp < 100_000_000_000 {
        timestamp * 1000
    } else {
        timestamp
    }
}

pub(super) fn map_trajectory_row(row: &rusqlite::Row) -> rusqlite::Result<TrajectoryRecord> {
    let outcome: String = row.get(8)?;
    let coverage = match row.get::<_, String>(9)?.as_str() {
        "complete" | "full_auto" => CoverageLevel::Complete,
        "partial" | "import_manual" => CoverageLevel::Partial,
        "metadata_only" => CoverageLevel::MetadataOnly,
        _ => CoverageLevel::Unavailable,
    };
    let started_at: i64 = row.get(6)?;
    let ended_at: Option<i64> = row.get(7)?;
    let visible_event_count: i64 = row.get(14).unwrap_or(0);
    let judgement_json: Option<String> = row.get(12)?;
    let judgement = judgement_json
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(
                12,
                rusqlite::types::Type::Text,
                Box::new(error),
            )
        })?;

    Ok(TrajectoryRecord {
        id: row.get(0)?,
        harness_id: row.get(2)?,
        native_session_id: row.get(3)?,
        project_id: row.get(4)?,
        started_at: normalize_ts_ms(started_at),
        ended_at: ended_at.map(normalize_ts_ms),
        outcome,
        coverage,
        title: row.get(10)?,
        summary: None,
        visible_event_count: visible_event_count as usize,
        scan_points: row.get(11)?,
        judgement,
        judged_at: row.get(13)?,
        processing: None,
    })
}
