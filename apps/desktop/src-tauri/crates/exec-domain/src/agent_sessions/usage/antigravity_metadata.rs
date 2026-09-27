//! Conversation metadata loader for Antigravity CLI usage projection.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Instant;

use rusqlite::{params, Connection, OpenFlags};

use super::super::providers::antigravity::{parse_workspace_directory, validated_session_id};
use super::*;

pub(super) struct ConversationMeta {
    pub directory: Option<PathBuf>,
    pub updated_at: Option<i64>,
}

pub(super) struct ConversationMetadataScan {
    pub conversations: HashMap<String, ConversationMeta>,
    pub status: UsageSourceStatus,
}

pub(super) fn load_conversation_metadata(
    db_path: &Path,
    deadline: Instant,
) -> ConversationMetadataScan {
    let mut map = HashMap::new();
    let conn = match Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY) {
        Ok(conn) => conn,
        Err(_) => {
            return ConversationMetadataScan {
                conversations: map,
                status: UsageSourceStatus::Partial,
            }
        }
    };
    if conn
        .busy_timeout(std::time::Duration::from_millis(500))
        .is_err()
    {
        return ConversationMetadataScan {
            conversations: map,
            status: UsageSourceStatus::Unavailable,
        };
    }
    conn.progress_handler(10_000, Some(move || Instant::now() >= deadline));

    let query = "SELECT CASE WHEN length(CAST(conversation_id AS BLOB)) BETWEEN 1 AND 128 THEN conversation_id END, \
                        CASE WHEN length(CAST(workspace_uris AS BLOB)) BETWEEN 1 AND ?1 THEN workspace_uris END, \
                        CAST(strftime('%s', last_modified_time) AS INTEGER) \
                 FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT ?2";

    let mut stmt = match conn.prepare(query) {
        Ok(stmt) => stmt,
        Err(error) => {
            return ConversationMetadataScan {
                conversations: map,
                status: if super::sqlite_query_was_interrupted(&error) {
                    UsageSourceStatus::Limited
                } else {
                    UsageSourceStatus::Partial
                },
            }
        }
    };
    let rows = stmt.query_map(
        params![
            (MAX_DATABASE_DIRECTORY_BYTES * 4) as i64,
            MAX_FILES_PER_PROVIDER as i64 + 1
        ],
        |row| {
            Ok((
                row.get::<_, Option<String>>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<i64>>(2)?,
            ))
        },
    );
    let rows = match rows {
        Ok(rows) => rows,
        Err(error) => {
            return ConversationMetadataScan {
                conversations: map,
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
        let (id, uris, updated_at) = match row {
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
        let directory = uris
            .filter(|u| u.len() <= MAX_DATABASE_DIRECTORY_BYTES * 4)
            .as_deref()
            .and_then(parse_workspace_directory)
            .filter(|path| {
                path.as_os_str().as_encoded_bytes().len() <= MAX_DATABASE_DIRECTORY_BYTES
            });
        if directory.is_none() {
            status = UsageSourceStatus::Partial;
        }
        map.insert(
            validated_id.to_string(),
            ConversationMeta {
                directory,
                updated_at: updated_at.filter(|ts| has_usable_usage_timestamp(*ts)),
            },
        );
    }
    ConversationMetadataScan {
        conversations: map,
        status,
    }
}
