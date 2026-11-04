use rusqlite::{params, Connection, OptionalExtension};

use super::{StopScope, StopTarget, StopTargetKind};
use crate::orchestration::types::WorkerRole;
use crate::store::db_error;

#[derive(Debug, Clone)]
pub(super) struct TargetMeta {
    pub run_id: String,
    pub worker_id: String,
    pub generation: i64,
    pub target_kind: StopTargetKind,
}

#[derive(Debug, Clone)]
pub(super) struct ScopeRow {
    pub worker_id: String,
    pub parent_worker_id: Option<String>,
    pub role: WorkerRole,
    pub generation: i64,
    pub attempt_state: Option<String>,
    pub may_have_mutated: bool,
}

pub(super) fn target_meta(
    connection: &Connection,
    user_id: &str,
    worker_id: &str,
) -> Result<Option<TargetMeta>, String> {
    connection
        .query_row(
            "SELECT worker.run_id,worker.id,worker.current_generation,worker.parent_worker_id,worker.role
             FROM orchestration_workers AS worker
             JOIN runs AS run ON run.id=worker.run_id
             WHERE worker.id=?1 AND run.user_id=?2",
            params![worker_id, user_id],
            |row| {
                let role: String = row.get(4)?;
                let parent_worker_id: Option<String> = row.get(3)?;
                let target_kind = match (role.as_str(), parent_worker_id.is_some()) {
                    ("orchestrator", false) => StopTargetKind::RootOrchestrator,
                    ("orchestrator", true) => StopTargetKind::SubOrchestrator,
                    ("worker", _) => StopTargetKind::LeafWorker,
                    _ => {
                        return Err(rusqlite::Error::InvalidColumnType(
                            4,
                            "role".to_string(),
                            rusqlite::types::Type::Text,
                        ));
                    }
                };
                Ok(TargetMeta {
                    run_id: row.get(0)?,
                    worker_id: row.get(1)?,
                    generation: row.get(2)?,
                    target_kind,
                })
            },
        )
        .optional()
        .map_err(db_error)
}

pub(super) fn scope_for(kind: StopTargetKind) -> StopScope {
    match kind {
        StopTargetKind::LeafWorker => StopScope::Worker,
        StopTargetKind::SubOrchestrator => StopScope::Branch,
        StopTargetKind::RootOrchestrator => StopScope::Run,
    }
}

pub(super) fn scope_rows(
    connection: &Connection,
    run_id: &str,
    worker_id: &str,
    scope: StopScope,
) -> Result<Vec<ScopeRow>, String> {
    let sql = match scope {
        StopScope::Worker => {
            "SELECT worker.id,worker.parent_worker_id,worker.role,worker.current_generation,
                    attempt.state,COALESCE(attempt.may_have_mutated,0)
             FROM orchestration_workers AS worker
             LEFT JOIN orchestration_worker_attempts AS attempt
               ON attempt.worker_id=worker.id AND attempt.generation=worker.current_generation
             WHERE worker.id=?1 AND worker.run_id=?2
             ORDER BY worker.id"
        }
        StopScope::Run => {
            "SELECT worker.id,worker.parent_worker_id,worker.role,worker.current_generation,
                    attempt.state,COALESCE(attempt.may_have_mutated,0)
             FROM orchestration_workers AS worker
             LEFT JOIN orchestration_worker_attempts AS attempt
               ON attempt.worker_id=worker.id AND attempt.generation=worker.current_generation
             WHERE worker.run_id=?2 AND EXISTS(
               SELECT 1 FROM orchestration_workers WHERE id=?1 AND run_id=?2)
             ORDER BY worker.id"
        }
        StopScope::Branch => {
            "WITH RECURSIVE tree(id) AS (
               SELECT id FROM orchestration_workers WHERE id=?1 AND run_id=?2
               UNION ALL
               SELECT child.id
               FROM orchestration_workers AS child
               JOIN tree ON child.parent_worker_id=tree.id
               WHERE child.run_id=?2
             )
             SELECT worker.id,worker.parent_worker_id,worker.role,worker.current_generation,
                    attempt.state,COALESCE(attempt.may_have_mutated,0)
             FROM tree
             JOIN orchestration_workers AS worker ON worker.id=tree.id
             LEFT JOIN orchestration_worker_attempts AS attempt
               ON attempt.worker_id=worker.id AND attempt.generation=worker.current_generation
             ORDER BY worker.id"
        }
    };
    let mut statement = connection.prepare(sql).map_err(db_error)?;
    let rows = statement
        .query_map(params![worker_id, run_id], |row| {
            let role: String = row.get(2)?;
            let role = WorkerRole::parse(&role).ok_or_else(|| {
                rusqlite::Error::InvalidColumnType(
                    2,
                    "role".to_string(),
                    rusqlite::types::Type::Text,
                )
            })?;
            Ok(ScopeRow {
                worker_id: row.get(0)?,
                parent_worker_id: row.get(1)?,
                role,
                generation: row.get(3)?,
                attempt_state: row.get(4)?,
                may_have_mutated: row.get::<_, i64>(5)? != 0,
            })
        })
        .map_err(db_error)?
        .map(|row| row.map_err(db_error))
        .collect();
    rows
}

pub(super) fn active_targets(rows: &[ScopeRow]) -> Vec<StopTarget> {
    rows.iter()
        .filter(|row| {
            matches!(
                row.attempt_state.as_deref(),
                Some("admitting") | Some("running")
            )
        })
        .map(|row| StopTarget {
            worker_id: row.worker_id.clone(),
            generation: row.generation,
            may_have_mutated: row.may_have_mutated,
        })
        .collect()
}

pub(super) fn tree_version(scope: StopScope, rows: &[ScopeRow]) -> String {
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    let mut write = |value: &str| {
        for byte in value.as_bytes() {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x100_0000_01b3);
        }
    };
    write(scope.as_str());
    for row in rows {
        write(&row.worker_id);
        write(row.parent_worker_id.as_deref().unwrap_or(""));
        write(row.role.as_str());
        write(&row.generation.to_string());
        write(row.attempt_state.as_deref().unwrap_or("none"));
        write(if row.may_have_mutated { "1" } else { "0" });
    }
    format!("tree-v1-{hash:016x}")
}
