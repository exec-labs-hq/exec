//! Lossless, read-only export of the supported OpenCode message/part schema.

use std::io::Write;
use std::path::Path;
use std::time::{Duration, Instant};

use rusqlite::OptionalExtension;
use serde_json::{json, Value};

use super::database::open_read_only;
use super::{db_path, validated_session_id, OpenCodeReadError};

pub fn export_transcript(
    home: &Path,
    session_id: &str,
    expected_directory: &Path,
    out: &mut impl Write,
) -> Result<(), OpenCodeReadError> {
    let id = validated_session_id(session_id).ok_or(OpenCodeReadError::IncompatibleSchema)?;
    let connection = open_read_only(&db_path(home), Instant::now() + Duration::from_secs(10))?;
    // One database snapshot keeps message/part relations consistent while the
    // original agent is still appending to this session.
    connection
        .execute_batch("BEGIN")
        .map_err(|_| OpenCodeReadError::Unavailable)?;
    let directory: Option<String> = connection
        .query_row("SELECT directory FROM session WHERE id=?1", [id], |row| {
            row.get(0)
        })
        .optional()
        .map_err(|_| OpenCodeReadError::IncompatibleSchema)?;
    if directory.as_deref().map(Path::new) != Some(expected_directory) {
        return Err(OpenCodeReadError::Unavailable);
    }
    let mut messages = connection
        .prepare("SELECT id,data FROM message WHERE session_id=?1 ORDER BY time_created,id")
        .map_err(|_| OpenCodeReadError::IncompatibleSchema)?;
    let mut parts = connection.prepare("SELECT id,data FROM part WHERE session_id=?1 AND message_id=?2 ORDER BY time_created,id")
        .map_err(|_| OpenCodeReadError::IncompatibleSchema)?;
    let rows = messages
        .query_map([id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|_| OpenCodeReadError::IncompatibleSchema)?;
    let mut count = 0;
    for row in rows {
        let (message_id, data) = row.map_err(|_| OpenCodeReadError::Unavailable)?;
        record(out, "message", &message_id, &message_id, &data)?;
        count += 1;
        let blocks = parts
            .query_map((id, &message_id), |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|_| OpenCodeReadError::IncompatibleSchema)?;
        for block in blocks {
            let (part_id, data) = block.map_err(|_| OpenCodeReadError::Unavailable)?;
            record(out, "part", &part_id, &message_id, &data)?;
        }
    }
    if count == 0 {
        return Err(OpenCodeReadError::Unavailable);
    }
    Ok(())
}

fn record(
    out: &mut impl Write,
    kind: &str,
    id: &str,
    message_id: &str,
    data: &str,
) -> Result<(), OpenCodeReadError> {
    let value: Value =
        serde_json::from_str(data).map_err(|_| OpenCodeReadError::IncompatibleSchema)?;
    writeln!(
        out,
        "{}",
        json!({"kind": kind, "id": id, "messageId": message_id, "data": value})
    )
    .map_err(|_| OpenCodeReadError::Unavailable)
}
