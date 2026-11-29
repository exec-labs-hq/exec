//! Whose work a Run is: the person its settings and roles belong to.
//!
//! Read from the Run behind a verified conversation, never from an argument, so a
//! tool call can only ever use the settings and roles of the person it runs for.

use rusqlite::{params, OptionalExtension};

use super::identity::agent_for_conversation;
use crate::orchestration::refusal::ServiceRefusal;
use crate::store::{db_error, Store};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Audience {
    pub run_id: String,
    pub user_id: String,
    /// The Run is a chat's own, and that chat has not switched Swarm on. A scheduled loop is no chat
    /// and a worker belongs to the chat that started it, so neither is held back by a chat's switch.
    pub swarm_off: bool,
}

impl Store {
    /// The audience of the Run the agent behind `conversation_id` works in.
    pub fn orchestration_audience(
        &self,
        conversation_id: &str,
    ) -> Result<Audience, ServiceRefusal> {
        let connection = self.lock_connection()?;
        let agent = agent_for_conversation(&connection, conversation_id)?
            .ok_or_else(|| ServiceRefusal::new("not_found"))?;
        drop(connection);
        Ok(self.orchestration_run_audience(&agent.run_id)?)
    }

    pub fn orchestration_run_audience(&self, run_id: &str) -> Result<Audience, String> {
        self.lock_connection()?
            .query_row(
                "SELECT run.id, run.user_id,
                        run.trigger = 'chat' AND COALESCE(
                          (SELECT chat.swarm_enabled FROM conversations AS chat
                            WHERE chat.id = run.parent_conversation_id), 0) = 0
                   FROM runs AS run WHERE run.id = ?1",
                params![run_id],
                |r| {
                    Ok(Audience {
                        run_id: r.get(0)?,
                        user_id: r.get(1)?,
                        swarm_off: r.get(2)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)?
            .ok_or_else(|| "That Run does not exist.".to_string())
    }
}
