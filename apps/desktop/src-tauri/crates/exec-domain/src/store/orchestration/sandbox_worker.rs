//! Run snapshots and exact-attempt placement for isolated Swarm workers.

use rusqlite::{params, Connection, OptionalExtension};

use crate::store::{db_error, Store};

pub struct SandboxWorkerRun {
    pub profile: String,
    pub deadline_at_ms: i64,
}

pub struct SandboxWorker {
    pub user_id: String,
    pub thread_id: String,
    pub current: bool,
    pub path: Option<String>,
}

pub struct SandboxWorkerPlacement<'a> {
    pub user_id: &'a str,
    pub thread_id: &'a str,
    pub run_id: &'a str,
    pub worker_id: &'a str,
    pub generation: i64,
    pub conversation_id: &'a str,
    pub path: &'a str,
}

pub(super) fn worker_for_conversation(
    connection: &Connection,
    conversation_id: &str,
) -> Result<Option<SandboxWorker>, String> {
    connection
        .query_row(
            "SELECT r.user_id, r.thread_id, w.current_generation = a.generation,
                    a.sandbox_workspace_path
             FROM orchestration_worker_attempts a
             JOIN orchestration_workers w ON w.id = a.worker_id
             JOIN runs r ON r.id = w.run_id
             WHERE a.child_conversation_id = ?1 AND r.isolation_mode = 'sandbox_per_run'
               AND w.parent_worker_id IS NOT NULL
             ORDER BY (w.current_generation = a.generation) DESC
             LIMIT 1",
            [conversation_id],
            |row| {
                Ok(SandboxWorker {
                    user_id: row.get(0)?,
                    thread_id: row.get(1)?,
                    current: row.get(2)?,
                    path: row.get(3)?,
                })
            },
        )
        .optional()
        .map_err(db_error)
}

impl Store {
    pub fn orchestration_sandbox_run(
        &self,
        user_id: &str,
        thread_id: &str,
        run_id: &str,
    ) -> Result<Option<SandboxWorkerRun>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT COALESCE(sandbox_profile, ''),
                        MIN(COALESCE(deadline_at_ms, created_at_ms + max_run_seconds * 1000),
                            COALESCE(pursuit_deadline_at_ms, 9223372036854775807))
                 FROM runs
                 WHERE user_id = ?1 AND thread_id = ?2 AND id = ?3
                   AND isolation_mode = 'sandbox_per_run'",
                params![user_id, thread_id, run_id],
                |row| {
                    Ok(SandboxWorkerRun {
                        profile: row.get(0)?,
                        deadline_at_ms: row.get(1)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }

    pub fn orchestration_sandbox_worker(
        &self,
        conversation_id: &str,
    ) -> Result<Option<SandboxWorker>, String> {
        worker_for_conversation(&*self.lock_connection()?, conversation_id)
    }

    pub fn orchestration_record_sandbox_workspace(
        &self,
        placement: SandboxWorkerPlacement<'_>,
    ) -> Result<(), String> {
        let SandboxWorkerPlacement {
            user_id,
            thread_id,
            run_id,
            worker_id,
            generation,
            conversation_id,
            path,
        } = placement;
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE orchestration_worker_attempts AS a
             SET sandbox_workspace_path = ?7
             WHERE a.worker_id = ?4 AND a.generation = ?5 AND a.child_conversation_id = ?6
               AND a.state = 'running'
               AND (a.sandbox_workspace_path IS NULL OR a.sandbox_workspace_path = ?7)
               AND EXISTS(
                  SELECT 1 FROM orchestration_workers w JOIN runs r ON r.id = w.run_id
                  JOIN conversations c ON c.id = a.child_conversation_id AND c.user_id = r.user_id
                    AND c.thread_id = r.thread_id
                  WHERE r.user_id = ?1 AND r.thread_id = ?2 AND r.id = ?3
                    AND r.isolation_mode = 'sandbox_per_run' AND r.phase <> 'settled'
                    AND w.id = a.worker_id AND w.current_generation = a.generation
                    AND w.parent_worker_id IS NOT NULL)",
                params![
                    user_id,
                    thread_id,
                    run_id,
                    worker_id,
                    generation,
                    conversation_id,
                    path
                ],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err("The sandbox worker placement no longer matches its Run.".into());
        }
        Ok(())
    }
}
