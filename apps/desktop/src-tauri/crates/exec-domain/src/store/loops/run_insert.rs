//! Inserting one queued Loop Run and its job: the one place a Loop Run row is born.

use rusqlite::{params, Transaction};

use super::super::db_error;
use super::super::runs::{row_to_run, RunRecord, RunTrigger, RUN_COLUMNS};
use crate::loops::settings::IsolationMode;
use crate::sessions::spec::FrozenSpec;

/// Everything a Run is admitted with. The brief and the launch specification
/// are frozen here, so editing the Loop later never changes this Run.
pub(super) struct NewRun<'a> {
    pub run_id: &'a str,
    pub loop_id: &'a str,
    pub loop_version: i64,
    pub user_id: &'a str,
    pub organization_id: &'a str,
    pub repository_id: &'a str,
    pub trigger: RunTrigger,
    pub activation_key: &'a str,
    pub scheduled_for_ms: Option<i64>,
    pub thread_id: Option<&'a str>,
    pub brief: &'a str,
    pub deadline_at_ms: i64,
    pub now_ms: i64,
    pub pursuit_id: &'a str,
    pub resumes_pursuit_id: Option<&'a str>,
    pub previous_run_id: Option<&'a str>,
    pub isolation_mode: IsolationMode,
    pub sandbox_profile: Option<&'a str>,
    pub spec: &'a FrozenSpec,
}

pub(super) fn insert_run(
    transaction: &Transaction<'_>,
    run: &NewRun<'_>,
) -> Result<RunRecord, String> {
    let attempt_no: i64 = transaction
        .query_row(
            "SELECT COALESCE(MAX(attempt_no),0)+1 FROM runs WHERE loop_id=?1",
            [run.loop_id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    let remaining_seconds = ((run.deadline_at_ms - run.now_ms) / 1000).clamp(60, 2_592_000);
    let export_state = (run.isolation_mode == IsolationMode::SandboxPerRun).then_some("pending");
    transaction
        .execute(
            "INSERT INTO runs(
               id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
               activation_key,scheduled_for_ms,thread_id,parent_conversation_id,phase,brief_snapshot,
               max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms,
               pursuit_id,pursuit_deadline_at_ms,resumes_pursuit_id,previous_run_id,
               start_spec_json,start_spec_sha256,isolation_mode,sandbox_profile,sandbox_export_state
             ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,NULL,'queued',?12,?13,?14,?14,?14,
                      ?15,?16,?17,?18,?19,?20,?21,?22,?23)",
            params![
                run.run_id,
                run.loop_id,
                run.loop_version,
                run.user_id,
                run.organization_id,
                run.repository_id,
                attempt_no,
                run.trigger.as_str(),
                run.activation_key,
                run.scheduled_for_ms,
                run.thread_id,
                run.brief,
                remaining_seconds,
                run.now_ms,
                run.pursuit_id,
                run.deadline_at_ms,
                run.resumes_pursuit_id,
                run.previous_run_id,
                run.spec.json,
                run.spec.sha256,
                run.isolation_mode.as_str(),
                run.sandbox_profile,
                export_state,
            ],
        )
        .map_err(db_error)?;
    transaction
        .execute(
            "INSERT INTO run_jobs(run_id,state,attempt,fence,not_before_ms,created_at_ms,updated_at_ms)
             VALUES(?1,'queued',0,0,?2,?2,?2)",
            params![run.run_id, run.now_ms],
        )
        .map_err(db_error)?;
    transaction
        .query_row(
            &format!("SELECT {RUN_COLUMNS} FROM runs AS run WHERE run.id=?1"),
            [run.run_id],
            |row| row_to_run(row, 0).map(|run| run.expect("selected Run exists")),
        )
        .map_err(db_error)
}
