//! Durable parent-answer claim and completion state.

use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::super::super::{db_error, Store};
use super::{question_digest, QUESTION_MAX_SCALARS};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AnswerClaim {
    Claimed,
    Retry,
    AlreadyAnswered,
}

impl Store {
    pub fn claim_worker_question_answer(
        &self,
        worker_id: &str,
        generation: i64,
        question_id: &str,
        answer: &str,
        now_ms: i64,
    ) -> Result<AnswerClaim, String> {
        if answer.trim().is_empty() || answer.chars().count() > QUESTION_MAX_SCALARS {
            return Err("That parent answer is invalid.".to_string());
        }
        let answer_digest = question_digest(answer);
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let question: Option<(String, i64, Option<String>)> = transaction
            .query_row(
                "SELECT state,expires_at_ms,answer_digest
                 FROM orchestration_worker_questions
                 WHERE question_id=?1 AND worker_id=?2 AND generation=?3",
                params![question_id, worker_id, generation],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(db_error)?;
        let Some((state, expires_at_ms, recorded_digest)) = question else {
            return Err("That worker question is no longer waiting for an answer.".to_string());
        };
        let claim = match state.as_str() {
            "pending" if expires_at_ms > now_ms => {
                transaction
                    .execute(
                        "UPDATE orchestration_worker_questions
                         SET state='answering',answer_text=?2,answer_digest=?3
                         WHERE question_id=?1 AND state='pending'",
                        params![question_id, answer, answer_digest],
                    )
                    .map_err(db_error)?;
                AnswerClaim::Claimed
            }
            "answering"
                if expires_at_ms > now_ms
                    && recorded_digest.as_deref() == Some(answer_digest.as_str()) =>
            {
                AnswerClaim::Retry
            }
            "answered" if recorded_digest.as_deref() == Some(answer_digest.as_str()) => {
                AnswerClaim::AlreadyAnswered
            }
            "pending" | "answering" if expires_at_ms <= now_ms => {
                return Err(
                    "That worker question timed out before it could be answered.".to_string(),
                );
            }
            "answering" | "answered" => {
                return Err("That worker question already has a different answer.".to_string());
            }
            _ => return Err("That worker question is no longer waiting for an answer.".to_string()),
        };
        transaction.commit().map_err(db_error)?;
        Ok(claim)
    }

    pub fn complete_worker_question_answer(
        &self,
        question_id: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        let updated = self
            .lock_connection()?
            .execute(
                "UPDATE orchestration_worker_questions SET state='answered',answered_at_ms=?2
                 WHERE question_id=?1 AND state='answering'",
                params![question_id, now_ms],
            )
            .map_err(db_error)?;
        Ok(updated == 1)
    }
}
