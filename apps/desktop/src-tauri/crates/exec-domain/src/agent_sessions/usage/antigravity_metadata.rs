//! Conversation metadata loader for Antigravity CLI usage projection.

use std::collections::HashMap;
use std::path::Path;
use std::time::Instant;

use rusqlite::{params, Connection, OpenFlags};

use super::super::providers::antigravity::validated_session_id;
use super::*;

pub(super) struct ConversationMetadataScan {
    /// Last-modified time per conversation, used when a task log has no timestamp.
    pub updated_at: HashMap<String, i64>,
    pub status: UsageSourceStatus,
}

pub(super) fn load_conversation_metadata(
    db_path: &Path,
    deadline: Instant,
) -> ConversationMetadataScan {
    let mut map = HashMap::new();
    let mut conn = match Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY) {
        Ok(conn) => conn,
        Err(_) => {
            return ConversationMetadataScan {
                updated_at: map,
                status: UsageSourceStatus::Partial,
            }
        }
    };
    if conn
        .busy_timeout(std::time::Duration::from_millis(500))
        .is_err()
        || conn
            .progress_handler(10_000, Some(move || Instant::now() >= deadline))
            .is_err()
    {
        return ConversationMetadataScan {
            updated_at: map,
            status: UsageSourceStatus::Unavailable,
        };
    }

    let query = "SELECT CASE WHEN length(CAST(conversation_id AS BLOB)) BETWEEN 1 AND 128 THEN conversation_id END, \
                        CAST(strftime('%s', last_modified_time) AS INTEGER) \
                 FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT ?1";

    let mut stmt = match conn.prepare(query) {
        Ok(stmt) => stmt,
        Err(error) => {
            return ConversationMetadataScan {
                updated_at: map,
                status: if super::sqlite_query_was_interrupted(&error) {
                    UsageSourceStatus::Limited
                } else {
                    UsageSourceStatus::Partial
                },
            }
        }
    };
    let rows = stmt.query_map(params![MAX_FILES_PER_PROVIDER as i64 + 1], |row| {
        Ok((
            row.get::<_, Option<String>>(0)?,
            row.get::<_, Option<i64>>(1)?,
        ))
    });
    let rows = match rows {
        Ok(rows) => rows,
        Err(error) => {
            return ConversationMetadataScan {
                updated_at: map,
                status: if super::sqlite_query_was_interrupted(&error) {
                    UsageSourceStatus::Limited
                } else {
                    UsageSourceStatus::Partial
                },
            }
        }
    };

    let mut status = UsageSourceStatus::Available;
    for (index, row) in rows.enumerate() {
        if Instant::now() >= deadline {
            status = UsageSourceStatus::Limited;
            break;
        }
        if index >= MAX_FILES_PER_PROVIDER {
            status = UsageSourceStatus::Limited;
            break;
        }
        let (id, updated_at) = match row {
            Ok(row) => row,
            Err(error) if super::sqlite_query_was_interrupted(&error) => {
                status = UsageSourceStatus::Limited;
                break;
            }
            Err(_) => {
                status = UsageSourceStatus::Partial;
                continue;
            }
        };
        let Some(id) = id else {
            status = UsageSourceStatus::Partial;
            continue;
        };
        if id.len() > 128 {
            status = UsageSourceStatus::Partial;
            continue;
        }
        let Some(validated_id) = validated_session_id(&id) else {
            status = UsageSourceStatus::Partial;
            continue;
        };
        if let Some(updated_at) = updated_at.filter(|ts| has_usable_usage_timestamp(*ts)) {
            map.insert(validated_id.to_string(), updated_at);
        }
    }
    ConversationMetadataScan {
        updated_at: map,
        status,
    }
}
