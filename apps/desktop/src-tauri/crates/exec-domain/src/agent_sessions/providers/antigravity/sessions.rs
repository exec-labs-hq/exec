use std::path::{Path, PathBuf};
use std::time::Instant;

use rusqlite::{params, OptionalExtension};
use serde_json::Value;

use super::database::{database_error, ensure_database, open_read_only};
use super::types::{
    MAX_SESSIONS_PER_REFRESH, MAX_TITLE_BYTES, MAX_WORKSPACE_URIS_BYTES, MIN_USABLE_UNIX_SECONDS,
    RESUME_QUERY_TIMEOUT,
};
use super::{
    db_path, validated_session_id, AntigravityRead, AntigravityReadError, AntigravitySessionFact,
};

/// Parse one unambiguous absolute local workspace URI.
pub fn parse_workspace_directory(raw: &str) -> Option<PathBuf> {
    let values: Vec<String> = match serde_json::from_str::<Value>(raw).ok()? {
        Value::String(value) => vec![value],
        Value::Array(values) => values
            .into_iter()
            .map(|value| value.as_str().map(str::to_string))
            .collect::<Option<Vec<_>>>()?,
        _ => return None,
    };
    if values.is_empty() {
        return None;
    }

    let mut directory: Option<PathBuf> = None;
    for value in values {
        let url = url::Url::parse(&value).ok()?;
        if url.scheme() != "file" {
            return None;
        }
        let candidate = url.to_file_path().ok()?;
        if !candidate.is_absolute() {
            return None;
        }
        match &directory {
            Some(existing) if existing != &candidate => return None,
            Some(_) => {}
            None => directory = Some(candidate),
        }
    }
    directory
}

pub fn has_usable_timestamp(timestamp: i64) -> bool {
    let latest = chrono::Utc::now().timestamp();
    (MIN_USABLE_UNIX_SECONDS..=latest).contains(&timestamp)
}

/// Read every valid summary, newest first, with an explicit bounded result.
pub fn list_sessions(
    home: &Path,
    deadline: Instant,
) -> Result<AntigravityRead, AntigravityReadError> {
    let path = db_path(home);
    ensure_database(&path)?;

    let connection = open_read_only(&path, deadline)?;
    let mut statement = connection
        .prepare(
            "SELECT CASE WHEN length(conversation_id) BETWEEN 1 AND 128 THEN conversation_id END, \
                    CASE WHEN length(title) <= ?1 THEN title END, \
                    CASE WHEN length(workspace_uris) BETWEEN 1 AND ?2 THEN workspace_uris END, \
                    CAST(strftime('%s', last_modified_time) AS INTEGER) \
             FROM conversation_summaries \
             ORDER BY last_modified_time DESC LIMIT ?3",
        )
        .map_err(|error| database_error(error, AntigravityReadError::IncompatibleSchema))?;
    let rows = statement
        .query_map(
            params![
                MAX_TITLE_BYTES as i64,
                MAX_WORKSPACE_URIS_BYTES as i64,
                (MAX_SESSIONS_PER_REFRESH + 1) as i64
            ],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<i64>>(3)?,
                ))
            },
        )
        .map_err(|error| database_error(error, AntigravityReadError::IncompatibleSchema))?;

    let mut result = AntigravityRead::default();
    for row in rows {
        if Instant::now() >= deadline {
            return Err(AntigravityReadError::TimedOut);
        }
        let (id, title, uris, updated_at) =
            row.map_err(|error| database_error(error, AntigravityReadError::IncompatibleSchema))?;
        if result.examined >= MAX_SESSIONS_PER_REFRESH {
            result.limited = true;
            break;
        }
        result.examined += 1;
        let Some(session_id) = id.as_deref().and_then(validated_session_id) else {
            result.omitted += 1;
            continue;
        };
        let Some(directory) = uris.as_deref().and_then(parse_workspace_directory) else {
            result.omitted += 1;
            continue;
        };
        let Some(updated_at) = updated_at.filter(|timestamp| has_usable_timestamp(*timestamp))
        else {
            result.omitted += 1;
            continue;
        };
        result.facts.push(AntigravitySessionFact {
            session_id: session_id.to_string(),
            title: title.and_then(|title| (!title.trim().is_empty()).then_some(title)),
            directory,
            updated_at,
        });
    }
    Ok(result)
}

/// Re-read one summary's workspace immediately before a resume.
pub fn session_directory(
    home: &Path,
    session_id: &str,
) -> Result<Option<PathBuf>, AntigravityReadError> {
    let Some(session_id) = validated_session_id(session_id) else {
        return Err(AntigravityReadError::IncompatibleSchema);
    };
    let path = db_path(home);
    ensure_database(&path)?;
    let connection = open_read_only(&path, Instant::now() + RESUME_QUERY_TIMEOUT)?;
    let workspace_uris = connection
        .query_row(
            "SELECT CASE WHEN length(workspace_uris) BETWEEN 1 AND ?2 THEN workspace_uris END \
             FROM conversation_summaries WHERE conversation_id=?1 LIMIT 1",
            params![session_id, MAX_WORKSPACE_URIS_BYTES as i64],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()
        .map_err(|error| database_error(error, AntigravityReadError::IncompatibleSchema))?;
    Ok(workspace_uris
        .flatten()
        .and_then(|uris| parse_workspace_directory(&uris)))
}
