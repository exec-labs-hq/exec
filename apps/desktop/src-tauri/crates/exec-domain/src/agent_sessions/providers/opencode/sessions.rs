use std::path::{Path, PathBuf};
use std::time::Instant;

use rusqlite::{params, OptionalExtension};

use super::database::{database_error, ensure_database, open_read_only};
use super::types::{
    MAX_DIRECTORY_BYTES, MAX_SESSIONS_PER_REFRESH, MAX_TITLE_BYTES, MIN_USABLE_UNIX_SECONDS,
    RESUME_QUERY_TIMEOUT,
};
use super::{db_path, validated_session_id, OpenCodeRead, OpenCodeReadError, OpenCodeSessionFact};

pub fn has_usable_timestamp(timestamp: i64) -> bool {
    let latest = chrono::Utc::now().timestamp();
    (MIN_USABLE_UNIX_SECONDS..=latest).contains(&timestamp)
}

/// Every non-empty session in the database, newest first, bounded.
pub fn list_sessions(home: &Path, deadline: Instant) -> Result<OpenCodeRead, OpenCodeReadError> {
    let path = db_path(home);
    ensure_database(&path)?;
    let connection = open_read_only(&path, deadline)?;
    let mut statement = connection
        .prepare(
            "SELECT CASE WHEN length(id) BETWEEN 1 AND 128 THEN id END, \
                    CASE WHEN length(directory) BETWEEN 1 AND ?1 THEN directory END, \
                    CASE WHEN length(title) <= ?2 THEN title END, \
                    time_updated, \
                    EXISTS(SELECT 1 FROM message WHERE message.session_id=session.id) \
             FROM session \
             ORDER BY time_updated DESC LIMIT ?3",
        )
        .map_err(|error| database_error(error, OpenCodeReadError::IncompatibleSchema))?;
    let rows = statement
        .query_map(
            params![
                MAX_DIRECTORY_BYTES as i64,
                MAX_TITLE_BYTES as i64,
                (MAX_SESSIONS_PER_REFRESH + 1) as i64
            ],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<i64>>(3)?,
                    row.get::<_, i64>(4)?,
                ))
            },
        )
        .map_err(|error| database_error(error, OpenCodeReadError::IncompatibleSchema))?;
    let mut result = OpenCodeRead::default();
    for row in rows {
        if Instant::now() >= deadline {
            return Err(OpenCodeReadError::TimedOut);
        }
        if result.examined >= MAX_SESSIONS_PER_REFRESH {
            result.limited = true;
            break;
        }
        result.examined += 1;
        let (id, directory, title, updated_ms, has_activity) =
            row.map_err(|error| database_error(error, OpenCodeReadError::IncompatibleSchema))?;
        let Some(session_id) = id.as_deref().and_then(validated_session_id) else {
            result.omitted += 1;
            continue;
        };
        let Some(directory) = directory.map(PathBuf::from) else {
            result.omitted += 1;
            continue;
        };
        if !directory.is_absolute() {
            result.omitted += 1;
            continue;
        }
        if has_activity == 0 {
            result.omitted += 1;
            continue;
        }
        let Some(updated_at) = updated_ms
            .map(|timestamp| timestamp.div_euclid(1_000))
            .filter(|timestamp| has_usable_timestamp(*timestamp))
        else {
            result.omitted += 1;
            continue;
        };
        result.facts.push(OpenCodeSessionFact {
            session_id: session_id.to_string(),
            title: title.and_then(|title| (!title.trim().is_empty()).then_some(title)),
            directory,
            updated_at,
        });
    }
    Ok(result)
}

/// Re-read the directory of one session immediately before a resume.
pub fn session_directory(
    home: &Path,
    session_id: &str,
) -> Result<Option<PathBuf>, OpenCodeReadError> {
    let Some(session_id) = validated_session_id(session_id) else {
        return Err(OpenCodeReadError::IncompatibleSchema);
    };
    let path = db_path(home);
    ensure_database(&path)?;
    let connection = open_read_only(&path, Instant::now() + RESUME_QUERY_TIMEOUT)?;
    let row = connection
        .query_row(
            "SELECT CASE WHEN length(directory) BETWEEN 1 AND ?2 THEN directory END, \
                    EXISTS(SELECT 1 FROM message WHERE message.session_id=session.id) \
             FROM session WHERE id=?1 LIMIT 1",
            params![session_id, MAX_DIRECTORY_BYTES as i64],
            |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, i64>(1)?)),
        )
        .optional()
        .map_err(|error| database_error(error, OpenCodeReadError::IncompatibleSchema))?;
    Ok(row
        .and_then(|(directory, has_activity)| (has_activity != 0).then_some(directory).flatten())
        .and_then(|directory| {
            let directory = PathBuf::from(directory);
            directory.is_absolute().then_some(directory)
        }))
}
