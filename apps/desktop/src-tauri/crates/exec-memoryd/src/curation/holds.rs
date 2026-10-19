//! A chat's standing outcome when processing stopped: skipped by a person, or
//! unable to finish. It lives on the chat so that pruning the queue cannot lose it.
use chrono::Utc;
use exec_memory_protocol::MemoryProtocolError;
use rusqlite::{params, Connection};

/// The earlier attempt may already have spent credits, so the chat must not
/// run again until it has new messages.
pub const UNCONFIRMED: &str = "idempotency_outcome_unknown";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HoldKind {
    Skipped,
    Failed,
}

impl HoldKind {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "skipped" => Some(Self::Skipped),
            "failed" => Some(Self::Failed),
            _ => None,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Skipped => "skipped",
            Self::Failed => "failed",
        }
    }
}

/// Records why processing stopped. A protected code survives later changes of
/// kind, so skipping an uncertain chat never makes it safe to run again.
pub fn set(
    conn: &Connection,
    trajectory_id: &str,
    kind: HoldKind,
    code: Option<&str>,
) -> Result<(), MemoryProtocolError> {
    conn.execute(
        "UPDATE trajectories SET processing_hold = ?2, processing_hold_at = ?4,
                processing_hold_code = CASE WHEN processing_hold_code = ?5
                    THEN processing_hold_code ELSE ?3 END
         WHERE id = ?1",
        params![
            trajectory_id,
            kind.as_str(),
            code,
            Utc::now().timestamp(),
            UNCONFIRMED
        ],
    )
    .map_err(internal)?;
    Ok(())
}

/// Forgets the hold. Callers decide whether that is safe: a person's retry
/// checks `ChatProcessing::can_process`, and new messages always qualify.
pub fn clear(conn: &Connection, trajectory_id: &str) -> Result<(), MemoryProtocolError> {
    conn.execute(
        "UPDATE trajectories SET processing_hold = NULL, processing_hold_code = NULL,
                processing_hold_at = NULL
         WHERE id = ?1 AND processing_hold IS NOT NULL",
        [trajectory_id],
    )
    .map_err(internal)?;
    Ok(())
}

pub fn is_held(conn: &Connection, trajectory_id: &str) -> Result<bool, MemoryProtocolError> {
    conn.query_row(
        "SELECT processing_hold IS NOT NULL FROM trajectories WHERE id = ?1",
        [trajectory_id],
        |row| row.get(0),
    )
    .map_err(internal)
}

fn internal(error: rusqlite::Error) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}
