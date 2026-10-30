//! Reports: a result kept whole, and read back a page at a time.
//!
//! A report belongs to the Run of the agent that wrote it, and only agents of that Run may read
//! it. It is immutable: it is written once, in the same transaction as the message that names it,
//! so a message never points at a report that is not there. Reading never touches another Run,
//! whatever id it is given.

use rusqlite::{params, Connection, OptionalExtension};

use super::identity::{agent_for_conversation, Agent};
use crate::orchestration::refusal::ServiceRefusal;
use crate::orchestration::report::{page_bounds, ReportRef, RUN_REPORT_BYTES_MAX};
use crate::orchestration::role_snapshot::sha256_hex;
use crate::store::db_error;
use crate::store::Store;

/// One page of a report.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReportPage {
    pub id: String,
    pub author_path: String,
    /// The length of the whole report.
    pub chars: usize,
    pub sha256: String,
    pub offset: usize,
    pub text: String,
    /// Where the next page starts, or `None` on the last one.
    pub next_offset: Option<usize>,
}

/// Keep `body` as report `id` for the Run of `author`.
///
/// Refused as a bad `text` when the Run has used up its budget, which is the same answer a
/// sender already gets for text that is too long, and is cured the same way: send less.
pub(super) fn insert_report(
    connection: &Connection,
    id: &str,
    author: &Agent,
    body: &str,
    now_ms: i64,
) -> Result<(), ServiceRefusal> {
    let bytes = body.len() as i64;
    let used: i64 = connection
        .query_row(
            "SELECT COALESCE(SUM(bytes), 0) FROM orchestration_reports WHERE run_id = ?1",
            params![author.run_id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    if used + bytes > RUN_REPORT_BYTES_MAX {
        return Err(ServiceRefusal::invalid_argument("text"));
    }
    connection
        .execute(
            "INSERT INTO orchestration_reports(
               id, run_id, author_worker_id, author_path, chars, bytes, sha256, created_at_ms)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                id,
                author.run_id,
                author.worker_id,
                author.path.as_str(),
                body.chars().count() as i64,
                bytes,
                sha256_hex(body),
                now_ms
            ],
        )
        .map_err(db_error)?;
    connection
        .execute(
            "INSERT INTO orchestration_report_bodies(report_id, body) VALUES(?1, ?2)",
            params![id, body],
        )
        .map_err(db_error)?;
    Ok(())
}

/// The first `chars` characters of report `id` and its whole length, for a dependent's brief.
pub(super) fn report_head(
    connection: &Connection,
    id: &str,
    chars: usize,
) -> Result<Option<(ReportRef, String)>, String> {
    connection
        .query_row(
            "SELECT report.chars, substr(body.body, 1, ?2)
             FROM orchestration_reports AS report
             JOIN orchestration_report_bodies AS body ON body.report_id = report.id
             WHERE report.id = ?1",
            params![id, chars as i64],
            |row| {
                Ok((
                    ReportRef {
                        id: id.to_string(),
                        chars: row.get::<_, i64>(0)? as usize,
                    },
                    row.get::<_, String>(1)?,
                ))
            },
        )
        .optional()
        .map_err(db_error)
}

impl Store {
    /// One page of report `id`, for the agent behind `conversation_id`.
    ///
    /// A report of another Run, an unknown id, and one that has gone with its Run all answer the
    /// same `not_found`, so an id says nothing about what else exists.
    pub fn orchestration_report(
        &self,
        conversation_id: &str,
        id: &str,
        offset: usize,
    ) -> Result<ReportPage, ServiceRefusal> {
        let connection = self.lock_connection()?;
        let caller = agent_for_conversation(&connection, conversation_id)?
            .ok_or_else(|| ServiceRefusal::new("not_found"))?;
        let found = connection
            .query_row(
                "SELECT author_path, chars, sha256 FROM orchestration_reports
                 WHERE id = ?1 AND run_id = ?2",
                params![id, caller.run_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)? as usize,
                        row.get::<_, String>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(db_error)?;
        let (author_path, chars, sha256) = found.ok_or_else(|| ServiceRefusal::new("not_found"))?;
        if offset > chars {
            return Err(ServiceRefusal::invalid_argument("offset"));
        }
        let (take, next_offset) = page_bounds(chars, offset);
        let text: String = connection
            .query_row(
                "SELECT substr(body, ?2, ?3) FROM orchestration_report_bodies WHERE report_id = ?1",
                params![id, offset as i64 + 1, take as i64],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        Ok(ReportPage {
            id: id.to_string(),
            author_path,
            chars,
            sha256,
            offset,
            text,
            next_offset,
        })
    }
}

#[cfg(test)]
#[path = "reports_tests.rs"]
mod tests;
