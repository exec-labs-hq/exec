//! Personal progress receipts derive only from the current generation's result ledger.
use std::collections::HashMap;

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::store::{db_error, thread_from_row, Store, Thread};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PersonalReceiptStatus {
    Checking,
    Ready,
    PartlyFinished,
    FinishedWithoutReport,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PersonalReportSource {
    Explicit,
    Fallback,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PersonalResourceKind {
    File,
    Document,
    Artifact,
    Canvas,
    Browser,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PersonalResourceState {
    Saved,
    Draft,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PersonalResourceSurface {
    Editor,
}

/// Descriptor authority only: an id to look up natively under the owned Task, never a path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalResource {
    pub resource_id: String,
    pub kind: PersonalResourceKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub surface: Option<PersonalResourceSurface>,
    pub title: String,
    pub version: String,
    pub state: PersonalResourceState,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalWorkerReceipt {
    pub generation: i64,
    pub report_revision: Option<i64>,
    pub source: Option<PersonalReportSource>,
    pub status: PersonalReceiptStatus,
    pub declared_artifacts: usize,
    pub resolved_artifacts: usize,
    /// Resolved results and discovered manifests, kept even when the work did not fully finish.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub resources: Vec<PersonalResource>,
    /// Bounded display names of declared results that did not resolve, never paths.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub missing_artifacts: Vec<String>,
}

pub(crate) struct PersonalResult {
    pub generation: i64,
    pub revision: Option<i64>,
    pub source: Option<String>,
    pub outcome: Option<String>,
    pub artifacts: Option<String>,
}

pub(crate) struct PersonalReceiptInputs {
    pub thread: Thread,
    pub results: HashMap<String, PersonalResult>,
}

impl Store {
    pub(crate) fn personal_receipt_inputs(
        &self,
        user: &str,
        thread: &str,
        run: &str,
    ) -> Result<Option<PersonalReceiptInputs>, String> {
        let db = self.lock_connection()?;
        let owned: Option<Thread> = db.query_row(
            "SELECT thread.id,thread.repository_id,thread.title,thread.branch,thread.worktree_path,
              thread.last_active,thread.pinned,thread.created_at,thread.updated_at,thread.state,
              thread.archive_commit,thread.archived_at,thread.kind
            FROM runs AS run JOIN threads AS thread ON thread.id=run.thread_id AND thread.user_id=run.user_id
            JOIN conversations AS root ON root.id=run.parent_conversation_id AND root.user_id=run.user_id AND root.thread_id=thread.id
            WHERE run.id=?1 AND run.user_id=?2 AND thread.id=?3 AND thread.kind='task'
              AND thread.repository_id IS NULL AND thread.branch='' AND thread.state='active'
              AND thread.deleted_at IS NULL AND root.purpose='personal' AND root.deleted_at IS NULL",
            params![run,user,thread],thread_from_row).optional().map_err(db_error)?;
        let Some(thread) = owned else {
            return Ok(None);
        };
        let mut statement = db
            .prepare(
                "SELECT worker.id,worker.current_generation,message.run_seq,message.result_source,
              message.outcome,substr(message.artifacts_json,1,8193)
            FROM orchestration_workers AS worker
            LEFT JOIN orchestration_messages AS message ON message.message_id=(
              SELECT message_id FROM orchestration_messages
              WHERE run_id=worker.run_id AND from_worker_id=worker.id
                AND from_generation=worker.current_generation AND kind='result'
              ORDER BY run_seq DESC LIMIT 1)
            WHERE worker.run_id=?1 AND worker.parent_worker_id IS NOT NULL",
            )
            .map_err(db_error)?;
        let results = statement
            .query_map([run], |row| {
                Ok((
                    row.get(0)?,
                    PersonalResult {
                        generation: row.get(1)?,
                        revision: row.get(2)?,
                        source: row.get(3)?,
                        outcome: row.get(4)?,
                        artifacts: row.get(5)?,
                    },
                ))
            })
            .map_err(db_error)?
            .collect::<Result<HashMap<_, _>, _>>()
            .map_err(db_error)?;
        Ok(Some(PersonalReceiptInputs { thread, results }))
    }
}
