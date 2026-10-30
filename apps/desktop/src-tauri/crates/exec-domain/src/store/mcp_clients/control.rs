use crate::store::{db_error, orchestration::ControlRun, Store};
use rusqlite::{params, OptionalExtension, TransactionBehavior};

impl Store {
    /// Allocate a real control run for this verified connection session, with no chat or harness.
    pub fn ensure_external_control_run(
        &self,
        session_id: &str,
        objective: &str,
        now_ms: i64,
    ) -> Result<ControlRun, String> {
        let objective = objective.trim();
        if objective.is_empty() || objective.len() > 16384 {
            return Err("The control run objective is invalid.".into());
        }
        let mut guard = self.lock_connection()?;
        let tx = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let result = ensure_control_in(&tx, session_id, objective, now_ms)?;
        tx.commit().map_err(db_error)?;
        Ok(result)
    }
}

pub(super) fn ensure_control_in(
    connection: &rusqlite::Connection,
    session_id: &str,
    objective: &str,
    now_ms: i64,
) -> Result<ControlRun, String> {
    let session = super::sessions::session(connection, session_id, now_ms)?
        .ok_or("This external session has ended.")?;
    if !session.policy.has("swarm") {
        return Err("This connection does not allow Swarm.".into());
    }
    let existing: Option<(String, String)> = connection
        .query_row(
            "SELECT run_id,root_worker_id FROM mcp_external_sessions
            WHERE session_id=?1 AND run_id IS NOT NULL",
            [session_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(db_error)?;
    if let Some((run_id, worker_id)) = existing {
        let live: bool = connection
            .query_row(
                "SELECT phase<>'settled' AND children_closed_at_ms IS NULL FROM runs WHERE id=?1",
                [&run_id],
                |r| r.get(0),
            )
            .map_err(db_error)?;
        if !live {
            return Err("This external control run has ended.".into());
        }
        return Ok(ControlRun {
            run_id,
            worker_id,
            generation: 1,
        });
    }
    let run_id = format!("run_{}", uuid::Uuid::new_v4());
    let worker_id = format!("control_{}", uuid::Uuid::new_v4());
    connection.execute("INSERT INTO runs(id,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,
            phase,brief_snapshot,max_run_seconds,report_timestamp_ms,started_at_ms,created_at_ms,updated_at_ms,deadline_at_ms,external_session_id)
            VALUES(?1,?2,?3,?4,1,'external_mcp',?5,'running',?6,43200,?7,?7,?7,?7,?8,?9)",
            params![run_id,session.user_id,session.organization_id,session.project_id,session.thread_id,objective,now_ms,session.expires_at_ms,session.session_id]).map_err(db_error)?;
    connection.execute("INSERT INTO orchestration_workers(id,run_id,parent_worker_id,role,role_id,role_name,planner,
            mutation_capability,title,task,state,current_generation,created_at_ms,updated_at_ms,name,path)
            VALUES(?1,?2,NULL,'orchestrator','orchestrator','External client',0,?3,'External client',?4,'active',1,?5,?5,'root','/root')",
            params![worker_id,run_id,if session.policy.allow_write {"mutating"} else {"read_only"},objective,now_ms]).map_err(db_error)?;
    connection.execute("INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,harness_id,state,may_have_mutated,started_at_ms,external_session_id)
            VALUES(?1,1,0,'external',NULL,'running',0,?2,?3)",params![worker_id,now_ms,session.session_id]).map_err(db_error)?;
    connection
        .execute(
            "UPDATE mcp_external_sessions SET run_id=?2,root_worker_id=?3 WHERE session_id=?1",
            params![session_id, run_id, worker_id],
        )
        .map_err(db_error)?;
    Ok(ControlRun {
        run_id,
        worker_id,
        generation: 1,
    })
}
