//! A read of one agent's inbox that changes nothing, for waiting and the trailer.

use super::identity::agent_for_conversation;
use super::inbox::{acked_through, unread_count};
use super::message_rows::{read_message, MessageRow, COLUMNS};
use crate::orchestration::message::MessageKind;
use crate::store::db_error;
use crate::store::Store;
use rusqlite::params;

/// The most unread messages a peek returns.
pub const PEEK_LIMIT: i64 = 50;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Peek {
    pub worker_id: String,
    pub run_id: String,
    /// Whether the agent can still act. A finished one only has a read-back.
    pub live: bool,
    pub unread: i64,
    /// Up to [`PEEK_LIMIT`] unread messages; filtered waits put person input first.
    pub entries: Vec<MessageRow>,
}

impl Store {
    /// The inbox of the agent behind `conversation_id`, or `None` when it is no agent.
    /// Nothing is acknowledged.
    pub fn orchestration_peek(&self, conversation_id: &str) -> Result<Option<Peek>, String> {
        self.peek_inbox(conversation_id, None, false)
    }

    /// Filter before the page limit; person input takes priority over agent rows.
    pub fn orchestration_peek_for_wait(
        &self,
        conversation_id: &str,
        kinds: Option<&[MessageKind]>,
    ) -> Result<Option<Peek>, String> {
        self.peek_inbox(conversation_id, kinds, true)
    }

    fn peek_inbox(
        &self,
        conversation_id: &str,
        kinds: Option<&[MessageKind]>,
        person_first: bool,
    ) -> Result<Option<Peek>, String> {
        let connection = self.lock_connection()?;
        let Some(agent) = agent_for_conversation(&connection, conversation_id)? else {
            return Ok(None);
        };
        let after = acked_through(&connection, &agent.worker_id)?;
        let kinds_json = kinds
            .map(|kinds| {
                serde_json::to_string(&kinds.iter().map(|kind| kind.as_str()).collect::<Vec<_>>())
            })
            .transpose()
            .map_err(|error| error.to_string())?;
        let entries = connection
            .prepare(&format!(
                "SELECT {COLUMNS} FROM orchestration_messages
                 WHERE to_worker_id = ?1 AND run_seq > ?2
                   AND (?3 IS NULL OR from_kind = 'user'
                        OR kind IN (SELECT value FROM json_each(?3)))
                 ORDER BY (?5 AND from_kind = 'user') DESC, run_seq LIMIT ?4"
            ))
            .map_err(db_error)?
            .query_map(
                params![agent.worker_id, after, kinds_json, PEEK_LIMIT, person_first],
                read_message,
            )
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(Some(Peek {
            unread: unread_count(&connection, &agent.worker_id)?,
            entries,
            live: agent.live,
            run_id: agent.run_id,
            worker_id: agent.worker_id,
        }))
    }
}
