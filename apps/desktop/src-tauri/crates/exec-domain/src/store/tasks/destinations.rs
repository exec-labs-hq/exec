use std::time::{Duration, Instant};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use super::super::Store;
use super::identity::identity_from_row;
use super::identity_types::{PersonalDestinationPage, PersonalIdentityError, PersonalNameMatch};
use super::sql::VISIBLE_TASK_CONVERSATION_SQL;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Cursor {
    version: u8,
    query: String,
    matching: PersonalNameMatch,
    at: i64,
    id: String,
}

impl Store {
    /// A summary-only lookup. Neither paging nor a spoken name can hydrate transcript history.
    pub fn personal_destination_page(
        &self,
        user: &str,
        query: Option<&str>,
        matching: PersonalNameMatch,
        cursor: Option<&str>,
        limit: i64,
    ) -> Result<PersonalDestinationPage, PersonalIdentityError> {
        let query = query.unwrap_or_default().trim();
        if query.len() > 320
            || query.chars().count() > 80
            || query.chars().any(char::is_control)
            || !(1..=50).contains(&limit)
        {
            return Err(PersonalIdentityError::InvalidInput);
        }
        let cursor = cursor
            .map(|value| decode_cursor(value, query, matching))
            .transpose()?;
        let mut db = self
            .lock_connection()
            .map_err(|_| PersonalIdentityError::Failed)?;
        let deadline = QueryDeadline::start(&mut db)?;
        let pattern = if matching == PersonalNameMatch::Prefix && !query.is_empty() {
            format!(
                "{}%",
                query
                    .replace('\\', "\\\\")
                    .replace('%', "\\%")
                    .replace('_', "\\_")
            )
        } else {
            query.to_owned()
        };
        let mut statement = deadline.0.prepare(&destination_sql(query, matching))?;
        let mut rows = statement
            .query_map(
                params![
                    user,
                    pattern,
                    cursor.as_ref().map(|value| value.at),
                    cursor.as_ref().map(|value| value.id.as_str()),
                    limit + 1,
                ],
                |row| Ok((identity_from_row(row)?, row.get::<_, i64>(7)?)),
            )?
            .collect::<Result<Vec<_>, _>>()?;
        let next_cursor = if rows.len() > limit as usize {
            rows.truncate(limit as usize);
            rows.last()
                .map(|(identity, at)| {
                    serde_json::to_vec(&Cursor {
                        version: 1,
                        query: query.to_owned(),
                        matching,
                        at: *at,
                        id: identity.conversation_id.clone(),
                    })
                    .map(|value| URL_SAFE_NO_PAD.encode(value))
                    .map_err(|_| PersonalIdentityError::Failed)
                })
                .transpose()?
        } else {
            None
        };
        Ok(PersonalDestinationPage {
            items: rows.into_iter().map(|(identity, _)| identity).collect(),
            next_cursor,
        })
    }
}

/// One indexed projection shared with query-plan regression checks.
pub(super) fn destination_sql(query: &str, matching: PersonalNameMatch) -> String {
    let index = if query.is_empty() {
        "conversations_personal_recent_idx"
    } else {
        "conversations_personal_title_idx"
    };
    let named = if query.is_empty() {
        "1"
    } else if matching == PersonalNameMatch::Exact {
        "conversation.title=?2 COLLATE NOCASE"
    } else {
        "conversation.title LIKE ?2 ESCAPE '\\' COLLATE NOCASE"
    };
    format!(
        "SELECT conversation.id,conversation.thread_id,substr(conversation.title,1,256), \
                conversation.bot_appearance,conversation.harness_id,conversation.selected_model_id, \
                conversation.bot_description,conversation.updated_at \
         FROM conversations AS conversation INDEXED BY {index} \
         JOIN threads AS thread ON thread.id=conversation.thread_id \
         WHERE conversation.user_id=?1 AND conversation.purpose='personal' \
           AND conversation.deleted_at IS NULL AND conversation.archived_at IS NULL \
           AND thread.user_id=?1 AND thread.kind='task' AND thread.state='active' AND thread.deleted_at IS NULL \
           AND {VISIBLE_TASK_CONVERSATION_SQL} AND {named} \
           AND (?3 IS NULL OR conversation.updated_at<?3 OR (conversation.updated_at=?3 AND conversation.id<?4)) \
         ORDER BY conversation.updated_at DESC,conversation.id DESC LIMIT ?5"
    )
}

fn decode_cursor(
    value: &str,
    query: &str,
    matching: PersonalNameMatch,
) -> Result<Cursor, PersonalIdentityError> {
    let invalid = || PersonalIdentityError::InvalidInput;
    if value.len() > 1_024 {
        return Err(invalid());
    }
    let bytes = URL_SAFE_NO_PAD.decode(value).map_err(|_| invalid())?;
    let cursor: Cursor = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
    if cursor.version != 1 || cursor.query != query || cursor.matching != matching {
        return Err(invalid());
    }
    super::identity::validate_id(&cursor.id)?;
    Ok(cursor)
}

/// The connection is locked throughout this scope, so this cannot replace another query's handler.
struct QueryDeadline<'a>(&'a mut Connection);

impl<'a> QueryDeadline<'a> {
    fn start(db: &'a mut Connection) -> rusqlite::Result<Self> {
        let started = Instant::now();
        db.progress_handler(
            1_000,
            Some(move || started.elapsed() > Duration::from_millis(250)),
        )?;
        Ok(Self(db))
    }
}

impl Drop for QueryDeadline<'_> {
    fn drop(&mut self) {
        if self.0.progress_handler(0, None::<fn() -> bool>).is_err() {
            tracing::warn!(target: "storage", code = "progress_cleanup_failed", "Could not clear the query deadline");
        }
    }
}
