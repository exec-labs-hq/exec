//! Persistence helpers for Run-level sandbox container and patch export state.

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::super::{db_error, Store};
use super::events::append_event;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SandboxExportState {
    Pending,
    Exported,
    Failed,
    NotApplicable,
}

impl SandboxExportState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Exported => "exported",
            Self::Failed => "failed",
            Self::NotApplicable => "not_applicable",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "pending" => Some(Self::Pending),
            "exported" => Some(Self::Exported),
            "failed" => Some(Self::Failed),
            "not_applicable" => Some(Self::NotApplicable),
            _ => None,
        }
    }
}

impl Store {
    pub fn record_run_sandbox_container(
        &self,
        user_id: &str,
        run_id: &str,
        container_id: &str,
        image_digest: Option<&str>,
        now_ms: i64,
    ) -> Result<bool, String> {
        if container_id.trim().is_empty()
            || container_id.len() > 256
            || image_digest.is_some_and(|d| d.trim().is_empty() || d.len() > 256)
        {
            return Err("Run sandbox container input is not valid.".into());
        }
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE runs SET sandbox_container_id=?3,sandbox_image_digest=COALESCE(?4,sandbox_image_digest),sandbox_export_state=COALESCE(sandbox_export_state,'pending'),version=version+1,updated_at_ms=?5 WHERE id=?1 AND user_id=?2",
                params![run_id, user_id, container_id.trim(), image_digest.map(str::trim), now_ms],
            )
            .map_err(db_error)?;
        Ok(changed == 1)
    }

    pub fn record_run_sandbox_export(
        &self,
        user_id: &str,
        run_id: &str,
        state: SandboxExportState,
        patch_path: Option<&str>,
        now_ms: i64,
    ) -> Result<bool, String> {
        if patch_path.is_some_and(|p| p.trim().is_empty() || p.len() > 1024) {
            return Err("Run sandbox export input is not valid.".into());
        }
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE runs SET sandbox_export_state=?3,sandbox_patch_path=?4,version=version+1,updated_at_ms=?5 WHERE id=?1 AND user_id=?2",
                params![run_id, user_id, state.as_str(), patch_path.map(str::trim), now_ms],
            )
            .map_err(db_error)?;
        Ok(changed == 1)
    }

    pub fn record_failed_run_sandbox_export(
        &self,
        user_id: &str,
        run_id: &str,
        recovery_path: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        let changed = transaction
            .execute(
                "UPDATE runs SET sandbox_export_state='failed',sandbox_patch_path=NULL,
                         version=version+1,updated_at_ms=?3
                 WHERE id=?1 AND user_id=?2 AND isolation_mode='sandbox_per_run'",
                params![run_id, user_id, now_ms],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Ok(false);
        }
        append_event(
            &transaction,
            run_id,
            "note",
            Some("sandbox_recovery_retained"),
            &format!("Sandbox export could not finish. The workspace is retained in the runner data directory at {recovery_path}."),
            now_ms,
        )?;
        transaction.commit().map_err(db_error)?;
        Ok(true)
    }

    pub fn latest_agent_start_request_for_thread(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Result<Option<(String, String)>, String> {
        let conn = self.lock_connection()?;
        conn.query_row(
            "SELECT spec_json, tags FROM agent_start_requests WHERE user_id=?1 AND thread_id=?2 ORDER BY created_at_ms DESC LIMIT 1",
            params![user_id, thread_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(db_error)
    }

    pub fn classify_session_loop_context(
        &self,
        user_id: &str,
        thread_id: &str,
        conversation_id: Option<&str>,
        run_id: Option<&str>,
    ) -> Result<(Option<String>, bool), String> {
        let conn = self.lock_connection()?;
        if let Some(rid) = run_id {
            let row: Option<(Option<String>, String)> = conn
                .query_row(
                    "SELECT loop_id, trigger FROM runs WHERE id=?1 AND user_id=?2",
                    params![rid, user_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(db_error)?;
            if let Some((Some(loop_id), _)) = row {
                return Ok((Some(loop_id), false));
            }
            if matches!(row, Some((None, ref t)) if t != "chat") {
                return Ok((None, true));
            }
        }
        let thread_loop: Option<Option<String>> = conn
            .query_row(
                "SELECT loop_id FROM threads WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL",
                params![thread_id, user_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(db_error)?;
        if let Some(Some(loop_id)) = thread_loop {
            return Ok((Some(loop_id), false));
        }
        if let Some(cid) = conversation_id {
            let parent_loop: Option<String> = conn
                .query_row(
                    "SELECT loop_id FROM runs WHERE parent_conversation_id=?1 AND user_id=?2 AND loop_id IS NOT NULL LIMIT 1",
                    params![cid, user_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(db_error)?;
            if let Some(loop_id) = parent_loop {
                return Ok((Some(loop_id), false));
            }
        }
        Ok((None, false))
    }

    pub fn conversation_thread_id_for_owner(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<Option<String>, String> {
        let conn = self.lock_connection()?;
        conn.query_row(
            "SELECT thread_id FROM conversations WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL",
            params![conversation_id, user_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(db_error)
    }

    pub fn latest_active_thread_for_repository(
        &self,
        user_id: &str,
        repository_id: &str,
    ) -> Result<Option<String>, String> {
        let conn = self.lock_connection()?;
        conn.query_row(
            "SELECT id FROM threads WHERE user_id=?1 AND repository_id=?2 AND deleted_at IS NULL AND state='active' ORDER BY updated_at DESC LIMIT 1",
            params![user_id, repository_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(db_error)
    }

    pub fn owns_active_loop(&self, user_id: &str, loop_id: &str) -> Result<bool, String> {
        let conn = self.lock_connection()?;
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM loops WHERE id=?1 AND user_id=?2 AND archived_at_ms IS NULL)",
            params![loop_id, user_id],
            |r| r.get(0),
        )
        .map_err(db_error)
    }
}
