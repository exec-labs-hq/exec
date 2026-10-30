//! Store state helpers for managed conversation ownership and settled turns.

use super::super::executor_select::ExecutorError;
use exec_domain::harness_host::protocol::{
    HarnessFilePolicy, HarnessId, SessionCreateRequest, SessionCreateRequestTranscriptProtocol,
};
use exec_domain::store::Store;
use std::collections::HashMap;
use std::sync::Mutex;

pub(super) fn conversation_owner(store: &Store, cid: &str) -> Option<(String, String)> {
    let sql = "SELECT user_id, harness_id FROM conversations WHERE id = ?1 AND deleted_at IS NULL";
    store
        .lock_connection()
        .ok()?
        .query_row(sql, [cid], |r| Ok((r.get(0)?, r.get(1)?)))
        .ok()
}

pub(super) fn settle_open_turns(store: &Store, cid: &str) {
    let sql = "UPDATE conversation_turns SET terminal_state = 'completed', completed_at = ?2 WHERE conversation_id = ?1 AND terminal_state IS NULL";
    if let Ok(g) = store.lock_connection() {
        let _ = g.execute(sql, (cid, chrono::Utc::now().timestamp()));
    }
}

pub(super) fn build_session_create(
    store: &Store,
    tokens: &Mutex<HashMap<String, String>>,
    cid: &str,
) -> Result<(String, SessionCreateRequest, Option<String>), ExecutorError> {
    let g = store
        .lock_connection()
        .map_err(|e| ExecutorError::pre_start("store_unavailable", e))?;
    let sql =
        "SELECT c.user_id, c.thread_id, c.harness_id, c.selected_model_id, c.native_session_id,
                      COALESCE(w.child_worktree_path, t.worktree_path, ''), w.mutation_capability
                 FROM conversations AS c JOIN threads AS t ON t.id = c.thread_id
                 LEFT JOIN orchestration_worker_attempts AS a ON a.child_conversation_id = c.id
                 LEFT JOIN orchestration_workers AS w ON w.id = a.worker_id
                WHERE c.id = ?1 AND c.deleted_at IS NULL ORDER BY a.generation DESC LIMIT 1";
    let (uid, req, native_id) = g
        .query_row(sql, [cid], |r| {
            let cap: Option<String> = r.get(6)?;
            let file_policy = match cap.as_deref() {
                Some("read_only") => Some(HarnessFilePolicy::ReadOnly),
                Some("mutating") => Some(HarnessFilePolicy::Mutating),
                _ => None,
            };
            let req = SessionCreateRequest {
                custom_mcp_config: None,
                op: "session.create".into(),
                session_id: cid.to_string(),
                thread_id: r.get(1)?,
                harness_id: HarnessId(r.get(2)?),
                model_id: r.get(3)?,
                worktree_path: r.get(5)?,
                transcript_protocol: Some(SessionCreateRequestTranscriptProtocol::V2),
                session_mode: None,
                planning_environment: None,
                mcp_token: None,
                file_policy,
            };
            Ok((r.get::<_, String>(0)?, req, r.get::<_, Option<String>>(4)?))
        })
        .map_err(|e| ExecutorError::non_retryable("conversation_missing", e.to_string()))?;
    drop(g);
    let mut req = req;
    req.mcp_token = tokens.lock().unwrap_or_else(|p| p.into_inner()).remove(cid);
    Ok((uid, req, native_id))
}
