//! A personal chat's control root is durable bookkeeping, not a live process.
use std::collections::HashSet;

use rusqlite::{params, Transaction};

use crate::sessions::requirements::supports_exec_mcp;
use crate::store::db_error;
use crate::store::ledger::{settle_turn_in_transaction, TurnSettlement, TurnTerminalState};

pub(super) fn preserve(tx: &Transaction<'_>, now_ms: i64) -> Result<HashSet<String>, String> {
    let roots:Vec<(String,String,String)>=tx.prepare(
        "SELECT worker.id,chat.id,chat.harness_id FROM orchestration_workers worker
         JOIN runs run ON run.id=worker.run_id
         JOIN conversations chat ON chat.id=run.parent_conversation_id AND chat.user_id=run.user_id
         JOIN threads thread ON thread.id=run.thread_id AND thread.user_id=run.user_id
         JOIN orchestration_worker_attempts attempt ON attempt.worker_id=worker.id
           AND attempt.generation=worker.current_generation
         WHERE worker.parent_worker_id IS NULL AND worker.role='orchestrator' AND worker.state='active'
           AND worker.children_closed_at_ms IS NULL AND attempt.state='running'
           AND attempt.interface_mode='managed' AND attempt.child_conversation_id=chat.id
           AND run.trigger='chat' AND run.phase='running' AND run.children_closed_at_ms IS NULL
           AND run.repository_id IS NULL AND run.loop_id IS NULL
           AND chat.thread_id=thread.id AND chat.purpose='personal'
           AND chat.native_session_id IS NOT NULL AND chat.adapter_version IS NOT NULL
           AND chat.state IN ('ready','working','idle') AND chat.archived_at IS NULL AND chat.deleted_at IS NULL
           AND thread.kind='task' AND thread.repository_id IS NULL AND thread.branch=''
           AND thread.loop_id IS NULL AND thread.state='active' AND thread.deleted_at IS NULL
           AND NOT EXISTS(SELECT 1 FROM orchestration_stop_operation_targets target
             JOIN orchestration_stop_operations operation ON operation.operation_id=target.operation_id
             WHERE target.worker_id=worker.id AND target.generation=worker.current_generation
               AND operation.state='pending')"
    ).map_err(db_error)?.query_map([],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(db_error)?
        .collect::<Result<_,_>>().map_err(db_error)?;
    let mut preserved = HashSet::new();
    for (worker, chat, harness) in roots {
        if !supports_exec_mcp(&harness) {
            continue;
        }
        let turns:Vec<String>=tx.prepare("SELECT id FROM conversation_turns WHERE conversation_id=?1 AND terminal_state IS NULL")
            .map_err(db_error)?.query_map([&chat],|r|r.get(0)).map_err(db_error)?
            .collect::<Result<_,_>>().map_err(db_error)?;
        for turn in turns {
            settle_turn_in_transaction(
                tx,
                &TurnSettlement {
                    turn_id: &turn,
                    terminal_source_key: &format!("host-restart:{turn}"),
                    terminal_state: TurnTerminalState::Interrupted,
                    now: now_ms / 1000,
                },
            )
            .map_err(|e| e.to_string())?;
        }
        tx.execute("UPDATE orchestration_workers SET turn_phase='idle',idle_reason=NULL,updated_at_ms=?2 WHERE id=?1",
            params![worker,now_ms]).map_err(db_error)?;
        tx.execute("UPDATE mcp_conversation_capabilities SET revoked_at_ms=COALESCE(revoked_at_ms,?2) WHERE conversation_id=?1",
            params![chat,now_ms]).map_err(db_error)?;
        preserved.insert(worker);
    }
    Ok(preserved)
}
