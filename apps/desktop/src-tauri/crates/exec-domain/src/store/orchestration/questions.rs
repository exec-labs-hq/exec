use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use sha2::{Digest, Sha256};

use super::super::{db_error, Store};
use super::admission_support::record_observation;
use super::attempts::settle_worker_attempt_in_transaction;
use super::mailbox::mailbox_insert_in_transaction;

pub const QUESTION_MAX_SCALARS: usize = 2_000;
pub const QUESTION_TIMEOUT_MS: i64 = 24 * 60 * 60 * 1_000;
/// Bound timeout recovery work in one scheduler heartbeat.
pub const QUESTION_EXPIRATIONS_PER_PASS: i64 = 64;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuestionInput<'a> {
    pub worker_id: &'a str,
    pub generation: i64,
    pub request_id: &'a str,
    pub question: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum QuestionDisposition {
    Created,
    Replayed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionWrite {
    pub question_id: String,
    pub disposition: QuestionDisposition,
    pub expires_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveQuestion {
    pub question_id: String,
    pub expires_at_ms: i64,
    pub state: ActiveQuestionState,
}

/// An answer in `answering` was durably claimed, but the worker may or may
/// not have received it before the process stopped. It must not be resent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ActiveQuestionState {
    Pending,
    Answering,
}

impl ActiveQuestionState {
    fn parse(value: &str) -> Result<Self, rusqlite::Error> {
        match value {
            "pending" => Ok(Self::Pending),
            "answering" => Ok(Self::Answering),
            _ => Err(rusqlite::Error::InvalidQuery),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExpiredQuestion {
    pub worker_id: String,
    pub generation: i64,
    pub thread_id: String,
}

mod answers;
pub use answers::AnswerClaim;

impl Store {
    pub fn record_worker_question(
        &self,
        input: QuestionInput<'_>,
        now_ms: i64,
    ) -> Result<QuestionWrite, String> {
        validate_question(&input)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let digest = question_digest(input.question);
        let existing: Option<(String, String, i64)> = transaction
            .query_row(
                "SELECT question_id,input_digest,expires_at_ms
                 FROM orchestration_worker_questions
                 WHERE worker_id=?1 AND generation=?2 AND request_id=?3",
                params![input.worker_id, input.generation, input.request_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(db_error)?;
        let written = if let Some((question_id, recorded_digest, expires_at_ms)) = existing {
            if recorded_digest != digest {
                return Err("That question request id was reused with different input.".to_string());
            }
            QuestionWrite {
                question_id,
                disposition: QuestionDisposition::Replayed,
                expires_at_ms,
            }
        } else {
            let active: Option<String> = transaction
                .query_row(
                    "SELECT question_id FROM orchestration_worker_questions
                     WHERE worker_id=?1 AND generation=?2
                       AND state IN ('pending','answering')",
                    params![input.worker_id, input.generation],
                    |row| row.get(0),
                )
                .optional()
                .map_err(db_error)?;
            if active.is_some() {
                return Err("This worker is already waiting for a parent answer.".to_string());
            }
            let question_id = format!("question_{}", uuid::Uuid::new_v4());
            let expires_at_ms = now_ms.saturating_add(QUESTION_TIMEOUT_MS);
            transaction
                .execute(
                    "INSERT INTO orchestration_worker_questions(
                       question_id,worker_id,generation,request_id,input_digest,question,state,created_at_ms,expires_at_ms
                     ) VALUES(?1,?2,?3,?4,?5,?6,'pending',?7,?8)",
                    params![question_id, input.worker_id, input.generation, input.request_id, digest, input.question, now_ms, expires_at_ms],
                )
                .map_err(db_error)?;
            mailbox_insert_in_transaction(
                &transaction,
                input.worker_id,
                input.generation,
                "question",
                input.question,
                &question_id,
                now_ms,
            )?;
            record_observation(
                &transaction,
                input.worker_id,
                input.generation,
                now_ms,
                "needs_parent",
                None,
                None,
            )?;
            QuestionWrite {
                question_id,
                disposition: QuestionDisposition::Created,
                expires_at_ms,
            }
        };
        transaction.commit().map_err(db_error)?;
        Ok(written)
    }

    pub fn active_worker_question(
        &self,
        worker_id: &str,
        generation: i64,
    ) -> Result<Option<ActiveQuestion>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT question_id,expires_at_ms,state FROM orchestration_worker_questions
                 WHERE worker_id=?1 AND generation=?2 AND state IN ('pending','answering')",
                params![worker_id, generation],
                |row| {
                    let state: String = row.get(2)?;
                    Ok(ActiveQuestion {
                        question_id: row.get(0)?,
                        expires_at_ms: row.get(1)?,
                        state: ActiveQuestionState::parse(&state)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }

    /// End a pending parent question because the worker is being stopped.
    ///
    /// This is the recovery exit for an `answering` question after a crash:
    /// the answer may have reached the worker, so resending is unsafe.  The
    /// person can end the worker explicitly instead of waiting for the 24-hour
    /// expiry.  Cancellation is durable and distinct from a timed-out answer.
    pub fn cancel_worker_question(
        &self,
        worker_id: &str,
        generation: i64,
        now_ms: i64,
    ) -> Result<bool, String> {
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE orchestration_worker_questions
                 SET state='cancelled',answered_at_ms=?3
                 WHERE worker_id=?1 AND generation=?2 AND state IN ('pending','answering')",
                params![worker_id, generation, now_ms],
            )
            .map_err(db_error)?;
        Ok(changed == 1)
    }

    pub fn expire_worker_questions(&self, now_ms: i64) -> Result<Vec<ExpiredQuestion>, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let expired = transaction
            .prepare(
                "SELECT question.worker_id,question.generation,run.thread_id
                 FROM orchestration_worker_questions AS question
                 JOIN orchestration_workers AS worker ON worker.id=question.worker_id
                 JOIN runs AS run ON run.id=worker.run_id
                 WHERE question.state IN ('pending','answering')
                   AND question.expires_at_ms<=?1
                 ORDER BY question.expires_at_ms,question.question_id
                 LIMIT ?2",
            )
            .map_err(db_error)?
            .query_map(params![now_ms, QUESTION_EXPIRATIONS_PER_PASS], |row| {
                Ok(ExpiredQuestion {
                    worker_id: row.get(0)?,
                    generation: row.get(1)?,
                    thread_id: row.get(2)?,
                })
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        for question in &expired {
            transaction
                .execute(
                    "UPDATE orchestration_worker_questions SET state='expired'
                     WHERE worker_id=?1 AND generation=?2 AND state IN ('pending','answering')",
                    params![question.worker_id, question.generation],
                )
                .map_err(db_error)?;
            settle_worker_attempt_in_transaction(
                &transaction,
                &question.worker_id,
                question.generation,
                "stopped",
                Some("parent_question_timeout"),
                now_ms,
            )?;
        }
        transaction.commit().map_err(db_error)?;
        Ok(expired)
    }
}

fn validate_question(input: &QuestionInput<'_>) -> Result<(), String> {
    if input.worker_id.is_empty() || input.generation < 1 || input.request_id.is_empty() {
        return Err("That question is incomplete.".to_string());
    }
    if input.request_id.chars().count() > 256
        || input.question.chars().count() > QUESTION_MAX_SCALARS
    {
        return Err("That question is too large.".to_string());
    }
    (!input.question.trim().is_empty())
        .then_some(())
        .ok_or_else(|| "That question is empty.".to_string())
}

pub(super) fn question_digest(question: &str) -> String {
    format!("{:x}", Sha256::digest(question.as_bytes()))
}
