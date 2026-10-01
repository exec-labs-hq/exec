//! Durable local Memory settings.

use chrono::Utc;
use exec_memory_protocol::{MemoryProtocolError, MemorySettings, SettingsPatch};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

const SETTINGS_ID: i64 = 1;

/// Returns safe defaults when no local settings have been stored yet or an
/// older JSON document does not contain every current field.
pub fn get_settings(conn: &Connection) -> Result<MemorySettings, MemoryProtocolError> {
    let stored: Option<String> = conn
        .query_row(
            "SELECT settings_json FROM memory_settings WHERE id = ?1",
            [SETTINGS_ID],
            |row| row.get(0),
        )
        .optional()
        .map_err(storage_error)?;
    let mut settings = stored
        .as_deref()
        .and_then(parse_settings)
        .unwrap_or_default();
    if let Some(candidate) = settings.writer_route.candidates.first_mut() {
        if candidate.harness_id == "claude_code" && candidate.model_id.is_none() {
            candidate.harness_id = "opencode".into();
        }
    }
    Ok(settings)
}

/// Validates and atomically persists the requested fields over the current
/// local setting document.
pub fn update_settings(
    conn: &mut Connection,
    patch: SettingsPatch,
) -> Result<MemorySettings, MemoryProtocolError> {
    patch
        .validate()
        .map_err(MemoryProtocolError::InvalidRequest)?;

    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    let stored: Option<String> = tx
        .query_row(
            "SELECT settings_json FROM memory_settings WHERE id = ?1",
            [SETTINGS_ID],
            |row| row.get(0),
        )
        .optional()
        .map_err(storage_error)?;
    let mut settings = stored
        .as_deref()
        .and_then(parse_settings)
        .unwrap_or_default();
    settings.apply(patch);
    let settings_json = serde_json::to_string(&settings)
        .map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;

    tx.execute(
        "INSERT INTO memory_settings(id, settings_json, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at",
        params![SETTINGS_ID, settings_json, Utc::now().timestamp()],
    )
    .map_err(storage_error)?;
    tx.commit().map_err(storage_error)?;
    Ok(settings)
}

fn parse_settings(raw: &str) -> Option<MemorySettings> {
    let mut settings: MemorySettings = serde_json::from_str(raw).ok()?;
    // Preserve independent save limits when an older route names an adapter
    // that cannot enter the restricted writer mode.
    if (SettingsPatch {
        writer_route: Some(settings.writer_route.clone()),
        ..Default::default()
    })
    .validate()
    .is_err()
    {
        settings.writer_route = MemorySettings::default().writer_route;
    }
    settings.is_valid().then_some(settings)
}

fn storage_error(error: rusqlite::Error) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}
