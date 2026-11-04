//! Request-aware foreground sends use the canonical user item and turn as their receipt.
use super::*;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RequestedSendState {
    New,
    Completed,
    Unconfirmed,
    Conflict,
}

#[derive(Serialize, Deserialize, PartialEq, Eq)]
struct SendMetadata {
    version: u8,
    request_id: String,
    body_sha256: String,
}

impl Store {
    pub(crate) fn requested_send_state(
        &self,
        user: &str,
        conversation: &str,
        request: &str,
        body_sha256: &str,
    ) -> Result<Option<RequestedSendState>, LedgerError> {
        let connection = self.lock_connection().map_err(LedgerError::Database)?;
        lookup(&connection, user, conversation, request, body_sha256)
    }

    pub(crate) fn begin_requested_user_turn(
        &self,
        input: BeginUserTurn<'_>,
        attachments: &[NewUserAttachment<'_>],
        request: &str,
        body_sha256: &str,
    ) -> Result<RequestedSendState, LedgerError> {
        if input.item.id != request
            || input.turn.id != request
            || input.item.source != ItemSource::User
            || input.item.kind != ItemKind::UserMessage
            || input.item.content_origin != ContentOrigin::HumanProvided
        {
            return Err(LedgerError::InvalidEvent(
                "send request boundary is invalid".into(),
            ));
        }
        let mut connection = self.lock_connection().map_err(LedgerError::Database)?;
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(state) = lookup(
            &tx,
            input.item.user_id,
            input.item.conversation_id,
            request,
            body_sha256,
        )? {
            // A replay may be the first chance to queue memory intake that failed earlier.
            if state != RequestedSendState::Conflict {
                personal_memory_intake::enqueue_human_item(
                    &tx,
                    input.item.user_id,
                    input.item.conversation_id,
                    request,
                );
                tx.commit()?;
            }
            return Ok(state);
        }
        let metadata = serde_json::to_string(&SendMetadata {
            version: 1,
            request_id: request.into(),
            body_sha256: body_sha256.into(),
        })
        .map_err(|_| LedgerError::Database("send request metadata is invalid".into()))?;
        let input = BeginUserTurn {
            item: AppendItem {
                payload_json: Some(&metadata),
                ..input.item
            },
            turn: input.turn,
        };
        accept_user_turn_in_transaction(&tx, &input, attachments)?;
        tx.commit()?;
        Ok(RequestedSendState::New)
    }
}

struct StoredRequest {
    user: String,
    conversation: String,
    metadata: Option<String>,
    terminal: Option<String>,
    human: bool,
}

fn lookup(
    connection: &Connection,
    user: &str,
    conversation: &str,
    request: &str,
    body_sha256: &str,
) -> Result<Option<RequestedSendState>, LedgerError> {
    let owned: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM conversations AS c JOIN threads AS t ON t.id=c.thread_id
         WHERE c.id=?1 AND c.user_id=?2 AND t.user_id=?2 AND c.deleted_at IS NULL
           AND c.archived_at IS NULL AND t.deleted_at IS NULL AND t.state='active')",
        params![conversation, user],
        |row| row.get(0),
    )?;
    if !owned {
        return Err(LedgerError::NotOwned);
    }
    let stored = connection.query_row(
        "SELECT item.user_id,item.conversation_id,item.payload_json,turn.terminal_state,
           item.source='user' AND item.kind='user_message' AND item.content_origin='human_provided'
         FROM conversation_items AS item LEFT JOIN conversation_turns AS turn
           ON turn.id=item.turn_id AND turn.user_item_id=item.id AND turn.conversation_id=item.conversation_id
         WHERE item.id=?1",
        [request], |row| Ok(StoredRequest {
            user: row.get(0)?, conversation: row.get(1)?, metadata: row.get(2)?,
            terminal: row.get(3)?, human: row.get(4)?,
        }),
    ).optional()?;
    let Some(stored) = stored else {
        return Ok(None);
    };
    if stored.user != user {
        return Err(LedgerError::NotOwned);
    }
    let metadata = stored
        .metadata
        .as_deref()
        .and_then(|value| serde_json::from_str::<SendMetadata>(value).ok());
    let expected = SendMetadata {
        version: 1,
        request_id: request.into(),
        body_sha256: body_sha256.into(),
    };
    Ok(Some(
        if stored.conversation != conversation
            || !stored.human
            || metadata.as_ref() != Some(&expected)
        {
            RequestedSendState::Conflict
        } else if stored.terminal.as_deref() == Some("completed") {
            RequestedSendState::Completed
        } else {
            RequestedSendState::Unconfirmed
        },
    ))
}
