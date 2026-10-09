//! Durable L1-L3 curation scheduling and outcome transitions.

use chrono::Utc;
use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::{CurationStep, JudgeAnswers, JudgeError, Stage, StageResult};
use rusqlite::{params, Connection};
use serde_json::json;

use crate::judge::budget;
use crate::queue::lease::{lease_next_job, QueueLane};
use crate::queue::lifecycle::{fail_or_requeue, mark_running, set_blocked};

use super::checkpoint;
use super::gate;
use super::gates::{initial_backoff_secs, CurationGates};
use super::report_token;
use super::{tagging, triage, write_stage, writer};

const LEASE_SECS: i64 = 60;
/// Longest idle wait while the classifier gate is closed. Bounded so a gate
/// reset (sign-in) or a job at the writer stage is picked up promptly.
const MAX_GATE_WAIT_MS: u64 = 30_000;
const L2: &str = "l2";
const L3: &str = "l3";

/// Leases one curation job and returns its next daemon-authorized operation.
pub fn curation_next(
    conn: &mut Connection,
    gates: &CurationGates,
    judge_model: Option<&str>,
) -> Result<CurationStep, MemoryProtocolError> {
    let Some(job) = lease_next_job(conn, "curation", LEASE_SECS, QueueLane::Curation)? else {
        return Ok(CurationStep::Idle { retry_in_ms: 2_000 });
    };
    mark_running(conn, &job.id)?;
    let (trajectory_id, fingerprint) = checkpoint::subject_and_fingerprint(conn, &job.id)?;
    let checkpoint = checkpoint::load(conn, &job.id)?;
    match checkpoint.as_ref().map(|value| value.stage.as_str()) {
        None => request_l1(conn, gates, judge_model, &job.id, &trajectory_id),
        Some(L2) => request_l2(
            conn,
            gates,
            judge_model,
            &job.id,
            &trajectory_id,
            &fingerprint,
        ),
        Some(L3) => {
            write_stage::advance_l3(
                conn,
                &job.id,
                &trajectory_id,
                &fingerprint,
                checkpoint.as_ref(),
            )?;
            Ok(CurationStep::Idle { retry_in_ms: 250 })
        }
        Some(write_stage::L4) => write_stage::request_l4(conn, gates, &job.id, checkpoint.as_ref()),
        Some(_) => fail_invalid_stage(conn, &job.id),
    }
}

pub fn curation_report(
    conn: &mut Connection,
    gates: &CurationGates,
    job_id: &str,
    stage: Stage,
    token: &str,
    result: StageResult,
) -> Result<(), MemoryProtocolError> {
    report_token::validate(conn, job_id, stage, token, &result)?;
    let now = Utc::now().timestamp();
    match result {
        StageResult::Judge(Ok(answers)) => {
            conn.execute_batch("SAVEPOINT curation_judge_report")
                .map_err(internal)?;
            let outcome = (|| {
                budget::record_cost(conn, answers.cost_usd.as_deref())?;
                match stage {
                    Stage::L1 => report_l1(conn, job_id, answers, now),
                    Stage::L2 => report_l2(conn, job_id, answers),
                    _ => fail_invalid_stage(conn, job_id).map(|_| ()),
                }
            })();
            if let Err(error) = outcome {
                conn.execute_batch(
                    "ROLLBACK TO curation_judge_report; RELEASE curation_judge_report",
                )
                .map_err(internal)?;
                return Err(error);
            }
            conn.execute_batch("RELEASE curation_judge_report")
                .map_err(internal)?;
            gates.classifier_ok();
            Ok(())
        }
        StageResult::Judge(Err(error)) => handle_judge_error(conn, gates, job_id, error, now),
        StageResult::Write(Ok(lesson)) => {
            writer::commit_drafted_lesson(conn, job_id, &lesson, now)?;
            gates.writer_ok();
            Ok(())
        }
        StageResult::Write(Err(error)) => {
            use exec_memory_protocol::WriterError;
            match error {
                // The detail is not stored: it can quote the model's answer.
                WriterError::BadOutput(_) => {
                    let _ = fail_or_requeue(conn, job_id, "bad_output")?;
                    Ok(())
                }
                WriterError::Unavailable(reason) => {
                    gates.set_writer_reason(reason);
                    set_blocked(conn, job_id, reason.code(), gates.writer_failed(now, None))
                }
                WriterError::NoRoute => {
                    set_blocked(conn, job_id, "no_writer", gates.writer_failed(now, None))
                }
            }
        }
    }
}

fn request_l1(
    conn: &mut Connection,
    gates: &CurationGates,
    model: Option<&str>,
    job_id: &str,
    trajectory_id: &str,
) -> Result<CurationStep, MemoryProtocolError> {
    let Some(model) = available_model(conn, gates, model, job_id)? else {
        return Ok(gate_closed_idle(gates));
    };
    let request = triage::request(conn, trajectory_id, model)?;
    request_classifier(conn, job_id, request, Stage::L1)
}

fn request_l2(
    conn: &mut Connection,
    gates: &CurationGates,
    model: Option<&str>,
    job_id: &str,
    trajectory_id: &str,
    fingerprint: &str,
) -> Result<CurationStep, MemoryProtocolError> {
    let Some(model) = available_model(conn, gates, model, job_id)? else {
        return Ok(gate_closed_idle(gates));
    };
    if let Some(request) = tagging::next_request(conn, trajectory_id, model)? {
        return request_classifier(conn, job_id, request, Stage::L2);
    }
    let checkpoint = checkpoint::load(conn, job_id)?.expect("L2 checkpoint was just loaded");
    checkpoint::save(conn, job_id, fingerprint, L3, &checkpoint.data)?;
    checkpoint::requeue(conn, job_id, L3, &checkpoint.data)?;
    Ok(CurationStep::Idle { retry_in_ms: 250 })
}

fn request_classifier(
    conn: &mut Connection,
    job_id: &str,
    request: exec_memory_protocol::JudgeRequest,
    stage: Stage,
) -> Result<CurationStep, MemoryProtocolError> {
    budget::record_call(conn)?;
    let report_token = report_token::issue(conn, job_id)?;
    Ok(CurationStep::Judge {
        job_id: job_id.into(),
        stage,
        report_token,
        request,
    })
}

/// Waits for the closed gate instead of leasing and blocking the next job
/// every 250ms, which would refetch the model alias on each pass.
fn gate_closed_idle(gates: &CurationGates) -> CurationStep {
    let wait = gates.classifier_wait_ms(Utc::now().timestamp());
    CurationStep::Idle {
        retry_in_ms: wait.clamp(250, MAX_GATE_WAIT_MS),
    }
}

fn available_model<'a>(
    conn: &mut Connection,
    gates: &CurationGates,
    model: Option<&'a str>,
    job_id: &str,
) -> Result<Option<&'a str>, MemoryProtocolError> {
    let now = Utc::now().timestamp();
    if !gates.classifier_open(now) {
        set_blocked(conn, job_id, "connection", gates.classifier_until())?;
        return Ok(None);
    }
    let Some(model) = model.filter(|model| !model.trim().is_empty()) else {
        set_blocked(
            conn,
            job_id,
            "sign_in",
            gates.classifier_failed(now, Some(now + initial_backoff_secs())),
        )?;
        return Ok(None);
    };
    Ok(Some(model))
}

fn report_l1(
    conn: &mut Connection,
    job_id: &str,
    answers: JudgeAnswers,
    now: i64,
) -> Result<(), MemoryProtocolError> {
    let (trajectory_id, fingerprint) = checkpoint::subject_and_fingerprint(conn, job_id)?;
    match gate::evaluate(&answers) {
        Ok(triage) => {
            let data = json!({ "triage": triage, "answers": answers });
            checkpoint::save(conn, job_id, &fingerprint, L2, &data)?;
            checkpoint::requeue(conn, job_id, L2, &data)
        }
        Err(reason) => checkpoint::finish_terminal(
            conn,
            job_id,
            json!({ "trajectory_id": trajectory_id, "answers": answers, "gate_reason": reason }),
            now,
        ),
    }
}

fn report_l2(
    conn: &mut Connection,
    job_id: &str,
    answers: JudgeAnswers,
) -> Result<(), MemoryProtocolError> {
    let (trajectory_id, _) = checkpoint::subject_and_fingerprint(conn, job_id)?;
    tagging::record_answers(conn, &trajectory_id, &answers)?;
    let checkpoint = checkpoint::load(conn, job_id)?.ok_or_else(|| {
        MemoryProtocolError::InvalidRequest("Missing curation L2 checkpoint".into())
    })?;
    checkpoint::requeue(conn, job_id, L2, &checkpoint.data)
}

fn fail_invalid_stage(
    conn: &Connection,
    job_id: &str,
) -> Result<CurationStep, MemoryProtocolError> {
    conn.execute(
        "UPDATE sync_queue SET status = 'failed', diagnostic_code = 'invalid_curation_stage',
                lease_owner = NULL, lease_expiry = NULL, updated_at = ?1 WHERE id = ?2",
        params![Utc::now().timestamp(), job_id],
    )
    .map_err(internal)?;
    Ok(CurationStep::Idle { retry_in_ms: 250 })
}

fn handle_judge_error(
    conn: &mut Connection,
    gates: &CurationGates,
    job_id: &str,
    error: JudgeError,
    now: i64,
) -> Result<(), MemoryProtocolError> {
    match error {
        JudgeError::Unavailable | JudgeError::Timeout | JudgeError::RateLimited => set_blocked(
            conn,
            job_id,
            "connection",
            gates.classifier_failed(now, None),
        ),
        JudgeError::SignedOut => set_blocked(
            conn,
            job_id,
            "sign_in",
            gates.classifier_failed(now, Some(now + initial_backoff_secs())),
        ),
        JudgeError::Invalid(message) => {
            conn.execute(
                "UPDATE sync_queue SET status = 'failed', diagnostic_code = ?1, last_error_at = ?2,
                        lease_owner = NULL, lease_expiry = NULL, updated_at = ?2 WHERE id = ?3",
                params![message, now, job_id],
            )
            .map_err(internal)?;
            Ok(())
        }
    }
}

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}
