//! Goal and Run admission for interactive terminal agents.
//!
//! A terminal agent that a person launches in a terminal tab is a first-class
//! board actor, but it is not a managed orchestration worker: nobody delegated
//! it, it holds no write lease, and it has no mailbox. So it gets its Goal and
//! Run in the same canonical tables as every other card, plus one small
//! `terminal_runs` row that ties the Run to its terminal slot and harness.
//!
//! Everything here is idempotent on the slot. A terminal tab hosts one live
//! session; re-prompting reuses the same Run until it settles, and only a fresh
//! session after settlement opens a new attempt.

use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};
use sha2::{Digest, Sha256};

use super::super::{db_error, Store};
use super::admission::allocate_goal_slug;
use super::{
    enqueue_goal_projection_by_id_in_transaction, enqueue_run_projection_by_id_in_transaction,
};
use crate::goal::{next_goal_key, title_from_objective, KeyPrefix};

const KEY_PREFIX: &str = "EXE";

/// A terminal session is bounded but generous: it can legitimately stay open for
/// a long working day before its ceiling is a safety net rather than a policy.
const TERMINAL_RUN_MAX_SECONDS: i64 = 86_400;

/// The Run admitted for a terminal session, and whether this call created it.
pub struct TerminalRunAdmission {
    pub run_id: String,
    pub created: bool,
}

impl Store {
    /// Admit the Run for a terminal agent session, creating its durable Goal on
    /// first use and reusing the live Run on every later prompt in the same slot.
    ///
    /// Returns `None` when the slot's thread has no repository worktree to own a
    /// Goal, so a terminal in a repository-less thread simply stays off the board
    /// rather than failing to launch.
    pub fn admit_terminal_run(
        &self,
        user_id: &str,
        thread_id: &str,
        terminal_slot_id: &str,
        harness_id: &str,
        objective: &str,
        now_ms: i64,
    ) -> Result<Option<TerminalRunAdmission>, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let admission = ensure_terminal_run(
            &transaction,
            user_id,
            thread_id,
            terminal_slot_id,
            harness_id,
            objective,
            now_ms,
        )?;
        transaction.commit().map_err(db_error)?;
        Ok(admission)
    }

    /// Move a terminal session's Run to a new phase from a real, observed fact.
    ///
    /// Returns the affected run id only when the phase actually changed, so the
    /// caller emits exactly one board event per real transition. `settled` is
    /// terminal: a settled Run is never reopened, which keeps board history and
    /// the `settled == outcome present` invariant honest even if late output or a
    /// duplicate exit arrives after the process is gone.
    pub fn update_terminal_run_phase(
        &self,
        user_id: &str,
        thread_id: &str,
        terminal_slot_id: &str,
        phase: &str,
        outcome: Option<&str>,
        now_ms: i64,
    ) -> Result<Option<String>, String> {
        debug_assert_eq!(phase == "settled", outcome.is_some());
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;

        let active: Option<(String, String)> = transaction
            .query_row(
                "SELECT run.id, run.phase FROM runs AS run
                 JOIN terminal_runs AS tr ON tr.run_id = run.id
                 WHERE tr.thread_id = ?1 AND tr.terminal_slot_id = ?2
                   AND run.user_id = ?3 AND run.phase <> 'settled'
                 ORDER BY run.attempt_no DESC LIMIT 1",
                params![thread_id, terminal_slot_id, user_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(db_error)?;
        let Some((run_id, current_phase)) = active else {
            return Ok(None);
        };
        if current_phase == phase {
            return Ok(None);
        }

        let changed = if phase == "settled" {
            transaction.execute(
                "UPDATE runs
                 SET phase = 'settled', outcome = ?3, ended_at_ms = ?4,
                     version = version + 1, updated_at_ms = ?4
                 WHERE id = ?1 AND user_id = ?2 AND phase <> 'settled'",
                params![run_id, user_id, outcome, now_ms],
            )
        } else {
            transaction.execute(
                "UPDATE runs
                 SET phase = ?3, outcome = NULL, version = version + 1, updated_at_ms = ?4
                 WHERE id = ?1 AND user_id = ?2 AND phase <> 'settled'",
                params![run_id, user_id, phase, now_ms],
            )
        }
        .map_err(db_error)?;
        if changed == 0 {
            return Ok(None);
        }
        transaction
            .execute(
                "UPDATE terminal_runs SET updated_at_ms = ?2 WHERE run_id = ?1",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        enqueue_run_projection_by_id_in_transaction(&transaction, user_id, &run_id, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(Some(run_id))
    }
}

/// Ensure the live Run for one terminal slot, creating the Goal and Run together
/// on first use. The caller holds an immediate transaction, so the lookup, key
/// allocation, and inserts cannot race another admission for the same slot.
fn ensure_terminal_run(
    transaction: &Transaction<'_>,
    user_id: &str,
    thread_id: &str,
    terminal_slot_id: &str,
    harness_id: &str,
    objective: &str,
    now_ms: i64,
) -> Result<Option<TerminalRunAdmission>, String> {
    let objective = objective.trim();
    if objective.is_empty() {
        return Err("Goal objective is not valid.".to_string());
    }

    // A Goal owns durable files in a repository worktree. A thread without a
    // repository cannot host one, so its terminal simply stays off the board.
    let repository_id: Option<String> = transaction
        .query_row(
            "SELECT repository_id FROM threads WHERE id = ?1 AND user_id = ?2",
            params![thread_id, user_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    let Some(repository_id) = repository_id else {
        return Ok(None);
    };

    let existing: Option<String> = transaction
        .query_row(
            "SELECT run.id FROM runs AS run
             JOIN terminal_runs AS tr ON tr.run_id = run.id
             WHERE tr.thread_id = ?1 AND tr.terminal_slot_id = ?2
               AND run.user_id = ?3 AND run.phase <> 'settled'
             ORDER BY run.attempt_no DESC LIMIT 1",
            params![thread_id, terminal_slot_id, user_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    if let Some(run_id) = existing {
        transaction
            .execute(
                "UPDATE runs SET updated_at_ms = ?2 WHERE id = ?1",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        return Ok(Some(TerminalRunAdmission {
            run_id,
            created: false,
        }));
    }

    let goal_id = ensure_terminal_goal(
        transaction,
        user_id,
        &repository_id,
        thread_id,
        terminal_slot_id,
        objective,
        now_ms,
    )?;
    let goal_version: i64 = transaction
        .query_row(
            "SELECT version FROM goals WHERE id = ?1",
            [&goal_id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    let attempt_no: i64 = transaction
        .query_row(
            "SELECT COALESCE(MAX(attempt_no), 0) + 1 FROM runs WHERE goal_id = ?1",
            [&goal_id],
            |row| row.get(0),
        )
        .map_err(db_error)?;

    let run_id = format!("run_{}", uuid::Uuid::new_v4());
    transaction
        .execute(
            "INSERT INTO runs(
               id,goal_id,goal_version,user_id,organization_id,repository_id,attempt_no,trigger,
               thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,
               report_timestamp_ms,created_at_ms,updated_at_ms
             ) VALUES(?1,?2,?3,?4,'',?5,?6,'chat',?7,NULL,'running',?8,?9,?10,?10,?10)",
            params![
                run_id,
                goal_id,
                goal_version,
                user_id,
                repository_id,
                attempt_no,
                thread_id,
                objective,
                TERMINAL_RUN_MAX_SECONDS,
                now_ms,
            ],
        )
        .map_err(db_error)?;
    transaction
        .execute(
            "INSERT INTO terminal_runs(
               run_id,thread_id,terminal_slot_id,harness_id,created_at_ms,updated_at_ms
             ) VALUES(?1,?2,?3,?4,?5,?5)",
            params![run_id, thread_id, terminal_slot_id, harness_id, now_ms],
        )
        .map_err(db_error)?;
    enqueue_run_projection_by_id_in_transaction(transaction, user_id, &run_id, now_ms)?;

    Ok(Some(TerminalRunAdmission {
        run_id,
        created: true,
    }))
}

/// Ensure the durable Goal identity for one terminal slot. Keyed by the slot so
/// re-prompting a settled session reattaches to the same Goal and simply opens a
/// new Run attempt beneath it.
fn ensure_terminal_goal(
    transaction: &Transaction<'_>,
    user_id: &str,
    repository_id: &str,
    thread_id: &str,
    terminal_slot_id: &str,
    objective: &str,
    now_ms: i64,
) -> Result<String, String> {
    let identity = format!(
        "{:x}",
        Sha256::digest(format!("{thread_id}:{terminal_slot_id}").as_bytes())
    );
    let goal_id = format!("goal_term_{identity}");
    let exists: Option<i64> = transaction
        .query_row(
            "SELECT 1 FROM goals WHERE id = ?1 AND user_id = ?2",
            params![goal_id, user_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    if exists.is_some() {
        transaction
            .execute(
                "UPDATE goals SET updated_at_ms = ?2 WHERE id = ?1",
                params![goal_id, now_ms],
            )
            .map_err(db_error)?;
        return Ok(goal_id);
    }

    let title = title_from_objective(objective)
        .ok_or_else(|| "Goal objective is not valid.".to_string())?;
    let slug = allocate_goal_slug(transaction, user_id, repository_id, objective)?;
    let prefix = KeyPrefix::parse(KEY_PREFIX).map_err(|error| error.to_string())?;
    let key =
        next_goal_key(transaction, repository_id, &prefix).map_err(|error| error.to_string())?;
    transaction
        .execute(
            "INSERT INTO goals(
               id,user_id,organization_id,repository_id,slug,key,title,objective,origin,
               created_at_ms,updated_at_ms
             ) VALUES(?1,?2,'',?3,?4,?5,?6,?7,'chat',?8,?8)",
            params![
                goal_id,
                user_id,
                repository_id,
                slug.as_str(),
                key.as_str(),
                title,
                objective,
                now_ms,
            ],
        )
        .map_err(db_error)?;
    enqueue_goal_projection_by_id_in_transaction(transaction, user_id, &goal_id, now_ms)?;
    Ok(goal_id)
}
