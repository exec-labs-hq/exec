//! Feedback queries for memories in memory.db.

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use uuid::Uuid;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::{types::*, MemoryMutationAuthority};

use super::queries_memory::get_memory;

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}

fn rating_name(rating: FeedbackRating) -> &'static str {
    match rating {
        FeedbackRating::Helpful => "helpful",
        FeedbackRating::Harmful => "harmful",
        FeedbackRating::Incorrect => "incorrect",
        FeedbackRating::Outdated => "outdated",
    }
}

fn parse_rating(value: &str) -> Option<FeedbackRating> {
    match value {
        "helpful" => Some(FeedbackRating::Helpful),
        "harmful" => Some(FeedbackRating::Harmful),
        "incorrect" => Some(FeedbackRating::Incorrect),
        "outdated" => Some(FeedbackRating::Outdated),
        _ => None,
    }
}

/// Moves the ranking counters by one rating, in either direction.
fn adjust_counts(
    tx: &Transaction<'_>,
    memory_id: &str,
    rating: FeedbackRating,
    delta: i64,
) -> Result<(), MemoryProtocolError> {
    let column = match rating {
        FeedbackRating::Helpful => "helpful_count",
        FeedbackRating::Harmful => "harmful_count",
        FeedbackRating::Incorrect | FeedbackRating::Outdated => return Ok(()),
    };
    tx.execute(
        &format!("UPDATE memories SET {column} = MAX(0, {column} + ?1) WHERE id = ?2"),
        params![delta, memory_id],
    )
    .map_err(internal)?;
    Ok(())
}

/// Records feedback. A person holds one rating per memory that a later choice
/// replaces; agent ratings are independent, append-only signals.
pub fn submit_feedback(
    conn: &mut Connection,
    memory_id: &str,
    rating: FeedbackRating,
    note: Option<&str>,
    authority: &MemoryMutationAuthority,
) -> Result<(), MemoryProtocolError> {
    let now = Utc::now().timestamp();
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(internal)?;
    authorize_feedback(&tx, memory_id, authority)?;

    let is_person = matches!(authority, MemoryMutationAuthority::Person);
    let previous = if is_person {
        tx.query_row(
            "SELECT rating FROM memory_feedback WHERE memory_id = ?1 AND author = 'person'",
            params![memory_id],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(internal)?
    } else {
        None
    };

    match previous {
        Some(previous) => {
            if parse_rating(&previous) == Some(rating) {
                return tx.commit().map_err(internal);
            }
            tx.execute(
                "UPDATE memory_feedback SET rating = ?1, note = ?2, created_at = ?3
                 WHERE memory_id = ?4 AND author = 'person'",
                params![rating_name(rating), note, now, memory_id],
            )
            .map_err(internal)?;
            if let Some(previous) = parse_rating(&previous) {
                adjust_counts(&tx, memory_id, previous, -1)?;
            }
        }
        None => {
            tx.execute(
                "INSERT INTO memory_feedback (id, memory_id, rating, note, created_at, author)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    format!("fb_{}", Uuid::new_v4()),
                    memory_id,
                    rating_name(rating),
                    note,
                    now,
                    if is_person { "person" } else { "agent" },
                ],
            )
            .map_err(internal)?;
        }
    }
    adjust_counts(&tx, memory_id, rating, 1)?;
    tx.commit().map_err(internal)
}

/// The rating a person currently holds for a memory, if any.
pub fn person_feedback(
    conn: &Connection,
    memory_id: &str,
) -> Result<Option<FeedbackRating>, MemoryProtocolError> {
    let rating: Option<String> = conn
        .query_row(
            "SELECT rating FROM memory_feedback WHERE memory_id = ?1 AND author = 'person'",
            params![memory_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(internal)?;
    Ok(rating.as_deref().and_then(parse_rating))
}

fn authorize_feedback(
    conn: &Connection,
    memory_id: &str,
    authority: &MemoryMutationAuthority,
) -> Result<(), MemoryProtocolError> {
    let MemoryMutationAuthority::BoundProject { project_id } = authority else {
        return Ok(());
    };
    match get_memory(conn, memory_id, Some(project_id)) {
        Ok(_) => Ok(()),
        Err(MemoryProtocolError::NotFound(_)) => Err(MemoryProtocolError::Unauthorized(
            "Memory is outside the bound project".into(),
        )),
        Err(error) => Err(error),
    }
}
