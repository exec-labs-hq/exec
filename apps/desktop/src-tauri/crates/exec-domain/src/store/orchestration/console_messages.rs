//! What the Console reads and writes in a Run's message ledger.
//!
//! A person reads every message of a Run they own and may speak to any agent in
//! it. Their message is stamped from the ledger, never from the caller: it is a
//! `user` sender with a `You` relation and the authority of an order.

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

use super::console_message_view::{console_message, ConsoleMessagesPage};
use super::identity::agent_by_path;
use super::message_rows::{message_by_id, read_message, COLUMNS};
use super::messages::{find_sent, insert_message, InsertOutcome, NewMessage, Sender};
use super::messages_questions::resolve_question;
use super::send::Delivered;
use crate::orchestration::address::AgentPath;
use crate::orchestration::authority::{authorize, Request, Sender as From};
use crate::orchestration::delegation_policy::TERMINAL_INPUT_MAX_CHARS;
use crate::orchestration::message::{MessageKind, Resolution, SenderKind};
use crate::orchestration::outgoing::{validate, Outgoing};
use crate::orchestration::refusal::ServiceRefusal;
use crate::store::{db_error, Store};

pub const CONSOLE_MESSAGES_PAGE: i64 = 100;
const USER_PATH: &str = "you";

#[path = "personal_answer_receipt.rs"]
mod personal_answer_receipt;

#[cfg(test)]
#[path = "personal_answer_receipt_tests.rs"]
mod personal_answer_receipt_tests;

/// Which messages of a Run to read, oldest first, after `after_seq`.
#[derive(Debug, Clone, Copy)]
pub struct MessagesQuery<'a> {
    pub run_id: &'a str,
    /// Only messages sent to or from this worker.
    pub worker_id: Option<&'a str>,
    pub questions_only: bool,
    pub after_seq: i64,
    pub limit: i64,
}

/// What a person sends.
#[derive(Debug, Clone)]
pub struct PersonSend {
    pub run_id: String,
    /// The recipient's agent path.
    pub to: String,
    pub kind: MessageKind,
    pub text: String,
    pub re: Option<String>,
    pub interrupt: bool,
    pub key: String,
}

fn owns_run(connection: &Connection, user_id: &str, run_id: &str) -> Result<bool, String> {
    connection
        .query_row(
            "SELECT 1 FROM runs WHERE id = ?1 AND user_id = ?2",
            params![run_id, user_id],
            |r| r.get::<_, i64>(0),
        )
        .optional()
        .map_err(db_error)
        .map(|found| found.is_some())
}

impl Store {
    /// The workspace a Run belongs to, for the owner only.
    pub fn orchestration_run_thread(
        &self,
        user_id: &str,
        run_id: &str,
    ) -> Result<Option<String>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT thread_id FROM runs WHERE id = ?1 AND user_id = ?2",
                params![run_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
    }

    /// The workspace a Run belongs to, for an already-authorized internal event.
    pub fn orchestration_run_thread_by_id(&self, run_id: &str) -> Result<Option<String>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT thread_id FROM runs WHERE id = ?1",
                params![run_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
    }

    /// A bounded page of a Run's messages for its owner, oldest first.
    pub fn orchestration_messages_list(
        &self,
        user_id: &str,
        query: &MessagesQuery<'_>,
    ) -> Result<ConsoleMessagesPage, String> {
        let connection = self.lock_connection()?;
        if !owns_run(&connection, user_id, query.run_id)? {
            return Err("That run is unavailable.".into());
        }
        let limit = query.limit.clamp(1, CONSOLE_MESSAGES_PAGE);
        let mut statement = connection
            .prepare(&format!(
                "SELECT {COLUMNS}, delivered_at_ms FROM orchestration_messages
                 WHERE run_id = ?1 AND run_seq > ?2
                   AND (?3 IS NULL OR to_worker_id = ?3 OR from_worker_id = ?3)
                   AND (?4 = 0 OR kind = 'question')
                 ORDER BY run_seq LIMIT ?5"
            ))
            .map_err(db_error)?;
        let mut rows = statement
            .query_map(
                params![
                    query.run_id,
                    query.after_seq,
                    query.worker_id,
                    query.questions_only,
                    limit + 1
                ],
                |row| {
                    Ok((
                        read_message(row)?,
                        row.get::<_, Option<i64>>("delivered_at_ms")?,
                    ))
                },
            )
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        let has_more = i64::try_from(rows.len()).is_ok_and(|len| len > limit);
        rows.truncate(usize::try_from(limit).unwrap_or(0));
        let messages = rows
            .into_iter()
            .map(|(row, delivered)| console_message(&connection, row, delivered))
            .collect::<Result<_, _>>()?;
        Ok(ConsoleMessagesPage { messages, has_more })
    }

    /// Store a person's message to one agent of a Run they own. Repeating a send
    /// with the same key returns the first message. An answer is stored only if
    /// its question is still open, so the first of a parent and a person wins.
    pub fn orchestration_person_send(
        &self,
        user_id: &str,
        send: &PersonSend,
        now_ms: i64,
    ) -> Result<Delivered, ServiceRefusal> {
        let outgoing = Outgoing {
            to: send.to.clone(),
            kind: send.kind,
            text: send.text.clone(),
            re: send.re.clone(),
            interrupt: send.interrupt,
            artifacts: Vec::new(),
            outcome: None,
            metrics: None,
            key: send.key.clone(),
        };
        validate(&outgoing)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        if !owns_run(&transaction, user_id, &send.run_id)? {
            return Err(ServiceRefusal::new("not_found"));
        }
        let delivered = store_person_message(&transaction, send, now_ms)?;
        if !delivered.replayed {
            personal_answer_receipt::record(&transaction, user_id, &delivered.message, now_ms)?;
            crate::store::mcp_capabilities::personal_workers::renew_after_answer(
                &transaction,
                user_id,
                &delivered.message,
                now_ms,
            )?;
        }
        transaction.commit().map_err(db_error)?;
        Ok(delivered)
    }
}

fn store_person_message(
    connection: &Connection,
    send: &PersonSend,
    now_ms: i64,
) -> Result<Delivered, ServiceRefusal> {
    let invalid = || ServiceRefusal::new("invalid_recipient");
    let path = AgentPath::parse(&send.to).map_err(|_| invalid())?;
    let recipient = agent_by_path(connection, &send.run_id, &path)?.ok_or_else(invalid)?;
    if let Some(message) = find_sent(
        connection,
        &send.run_id,
        USER_PATH,
        &send.key,
        Some(&recipient.worker_id),
    )? {
        return Ok(Delivered {
            message,
            replayed: true,
        });
    }
    let asked = match send.re.as_deref() {
        Some(re) => Some(
            message_by_id(connection, re)?
                .filter(|q| q.kind == MessageKind::Question && q.run_id == send.run_id)
                .filter(|q| {
                    q.from_worker_id.as_deref() == Some(&recipient.worker_id)
                        || q.about_worker_id.as_deref() == Some(&recipient.worker_id)
                })
                .ok_or_else(|| ServiceRefusal::invalid_argument("re"))?,
        ),
        None => None,
    };
    if asked.as_ref().is_some_and(|q| q.resolved_at_ms.is_some()) {
        return Err(ServiceRefusal::new("already_answered"));
    }
    let verdict = authorize(&Request {
        sender: From::User,
        recipient: &recipient.path,
        kind: send.kind,
        interrupt: send.interrupt,
        answers_permission_prompt: asked
            .as_ref()
            .is_some_and(|q| q.from_kind == SenderKind::System),
    })
    .map_err(|refusal| ServiceRefusal::new(refusal.code()))?;
    if !recipient.live {
        return Err(ServiceRefusal::new("recipient_closed"));
    }
    if recipient.terminal && send.text.chars().count() > TERMINAL_INPUT_MAX_CHARS {
        return Err(ServiceRefusal::new("too_long_for_terminal"));
    }
    let new = NewMessage {
        run_id: &send.run_id,
        from: Sender {
            kind: SenderKind::User,
            worker_id: None,
            generation: None,
            path: USER_PATH,
        },
        to_worker_id: &recipient.worker_id,
        to_path: recipient.path.as_str(),
        relation: verdict.relation,
        kind: send.kind,
        authority: verdict.authority,
        re_message_id: send.re.as_deref(),
        interrupt: send.interrupt,
        outcome: None,
        metrics_json: None,
        text: &send.text,
        artifacts_json: "[]",
        idempotency_key: &send.key,
        event: None,
        about_worker_id: None,
        result_source: None,
        report_id: None,
        now_ms,
    };
    match insert_message(connection, &new)? {
        InsertOutcome::Inserted(message) => {
            if let Some(re) = send.re.as_deref() {
                resolve_question(connection, re, Resolution::Answered, now_ms)?;
            }
            Ok(Delivered {
                message,
                replayed: false,
            })
        }
        InsertOutcome::Replayed(message) => Ok(Delivered {
            message,
            replayed: true,
        }),
        InsertOutcome::InboxFull => Err(ServiceRefusal::new("inbox_full")),
    }
}
