use rusqlite::{params, OptionalExtension, Row, TransactionBehavior};

use super::super::{db_error, Store};
use super::{AcceptOutcome, NewStart, StartRequest, StartState, MAX_OPEN_STARTS_PER_USER};
use crate::sessions::spec::{
    conversation_id_for_key, thread_id_for_key, AgentStartSpec, Workspace,
};

pub(super) const COLUMNS: &str = "idempotency_key,user_id,repository_id,spec_json,spec_sha256,
  thread_id,conversation_id,worktree_path,branch_name,base_sha,state,reason_code,lease_epoch,
  lease_expires_at_ms,deadline_at_ms,stop_requested_at_ms,closed_at_ms,tags,reason_detail";

pub(super) fn read(row: &Row<'_>) -> rusqlite::Result<StartRequest> {
    let state: String = row.get(10)?;
    Ok(StartRequest {
        idempotency_key: row.get(0)?,
        user_id: row.get(1)?,
        repository_id: row.get(2)?,
        spec_json: row.get(3)?,
        spec_sha256: row.get(4)?,
        thread_id: row.get(5)?,
        conversation_id: row.get(6)?,
        worktree_path: row.get(7)?,
        branch_name: row.get(8)?,
        base_sha: row.get(9)?,
        state: StartState::parse(&state).ok_or_else(|| {
            rusqlite::Error::FromSqlConversionFailure(
                10,
                rusqlite::types::Type::Text,
                "state".into(),
            )
        })?,
        reason_code: row.get(11)?,
        lease_epoch: row.get(12)?,
        lease_expires_at_ms: row.get(13)?,
        deadline_at_ms: row.get(14)?,
        stop_requested_at_ms: row.get(15)?,
        closed_at_ms: row.get(16)?,
        tags: row.get(17)?,
        reason_detail: row.get(18)?,
    })
}

impl Store {
    /// The row for a key, if any.
    pub fn start_request(&self, key: &str) -> Result<Option<StartRequest>, String> {
        let connection = self.lock_connection()?;
        connection
            .query_row(
                &format!("SELECT {COLUMNS} FROM agent_start_requests WHERE idempotency_key=?1"),
                [key],
                read,
            )
            .optional()
            .map_err(db_error)
    }

    /// Record one start. Same key and same bytes is a replay, the same key with
    /// different bytes is a conflict, and a fourth open start is refused before
    /// any row exists.
    pub fn accept_start(&self, new: &NewStart<'_>) -> Result<AcceptOutcome, String> {
        let spec = AgentStartSpec::from_json(new.spec_json)
            .map_err(|_| "Start is not valid.".to_string())?;
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let existing: Option<StartRequest> = transaction
            .query_row(
                &format!("SELECT {COLUMNS} FROM agent_start_requests WHERE idempotency_key=?1"),
                [new.idempotency_key],
                read,
            )
            .optional()
            .map_err(db_error)?;
        if let Some(existing) = existing {
            transaction.commit().map_err(db_error)?;
            let same = existing.user_id == new.user_id && existing.spec_sha256 == new.spec_sha256;
            return Ok(if same {
                AcceptOutcome::Replay(existing)
            } else {
                AcceptOutcome::Conflict
            });
        }
        let repository_live: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM repositories WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL)",
                params![spec.repository_id, new.user_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if !repository_live {
            return Err("Repository is unavailable.".to_string());
        }
        let is_worker = matches!(spec.workspace, Workspace::Worker { .. });
        let limit = if is_worker {
            crate::store::orchestration::MAX_ACTIVE_WORKERS_CEILING
        } else {
            MAX_OPEN_STARTS_PER_USER
        };
        let open: i64 = transaction
            .query_row(
                "SELECT COUNT(*) FROM agent_start_requests
                 WHERE user_id=?1 AND state NOT IN ('prompted','failed') AND stop_requested_at_ms IS NULL",
                [new.user_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if open >= limit {
            transaction.commit().map_err(db_error)?;
            return Ok(AcceptOutcome::Busy);
        }
        let thread_id = match &spec.workspace {
            Workspace::New { .. } => thread_id_for_key(new.idempotency_key),
            Workspace::Existing { thread_id } | Workspace::Worker { thread_id, .. } => {
                thread_id.clone()
            }
        };
        transaction
            .execute(
                "INSERT INTO agent_start_requests(
                   idempotency_key,user_id,repository_id,spec_json,spec_sha256,thread_id,conversation_id,
                   state,deadline_at_ms,tags,created_at_ms,updated_at_ms
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,'accepted',?8,?9,?10,?10)",
                params![
                    new.idempotency_key,
                    new.user_id,
                    spec.repository_id,
                    new.spec_json,
                    new.spec_sha256,
                    thread_id,
                    conversation_id_for_key(new.idempotency_key),
                    new.deadline_at_ms,
                    spec.tags_json(),
                    new.now_ms,
                ],
            )
            .map_err(db_error)?;
        let created = transaction
            .query_row(
                &format!("SELECT {COLUMNS} FROM agent_start_requests WHERE idempotency_key=?1"),
                [new.idempotency_key],
                read,
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(AcceptOutcome::Created(created))
    }
}
