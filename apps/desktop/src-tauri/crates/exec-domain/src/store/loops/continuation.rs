//! What follows a settled Loop Run: the next Run of the same pursuit.

use rusqlite::{params, OptionalExtension, Transaction};

use super::super::db_error;
use super::super::runs::{RunRecord, RunTrigger};
use super::pursuit::{launch_spec, read_startable, MIN_PURSUIT_MS};
use super::run_insert::{insert_run, NewRun};
use super::run_job_types::parse_run_isolation;
use crate::loops::brief::{build_brief, BriefContext};
use crate::loops::verdict::MAX_RUNS_PER_PURSUIT;
use crate::sessions::spec::Workspace;

/// The Run that just settled, as far as continuing is concerned.
pub(super) struct Settled<'a> {
    pub run_id: &'a str,
    pub loop_id: &'a str,
    pub user_id: &'a str,
    pub pursuit_id: &'a str,
    pub thread_id: &'a str,
    pub trigger: RunTrigger,
    pub scheduled_for_ms: Option<i64>,
    pub deadline_at_ms: i64,
    pub summary: &'a str,
    pub now_ms: i64,
}

/// Why the pursuit cannot go on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum CannotContinue {
    RunLimit,
    TimeLimit,
    /// The Loop was archived or its project removed while the Run worked.
    Unavailable,
}

/// Whether the pursuit may have another Run. Read only, so a pursuit that
/// cannot go on is paused with its Run still open, exactly as any other pause.
pub(super) fn check_can_continue(
    transaction: &Transaction<'_>,
    settled: &Settled<'_>,
) -> Result<Result<(), CannotContinue>, String> {
    let runs: i64 = transaction
        .query_row(
            "SELECT COUNT(*) FROM runs WHERE loop_id=?1 AND pursuit_id=?2",
            params![settled.loop_id, settled.pursuit_id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    if runs >= MAX_RUNS_PER_PURSUIT {
        return Ok(Err(CannotContinue::RunLimit));
    }
    if settled.deadline_at_ms - settled.now_ms < MIN_PURSUIT_MS {
        return Ok(Err(CannotContinue::TimeLimit));
    }
    if read_startable(transaction, settled.user_id, settled.loop_id)?.is_none() {
        return Ok(Err(CannotContinue::Unavailable));
    }
    Ok(Ok(()))
}

/// Admit the next Run of the pursuit, queued, in the same work tree. The
/// settled Run must already be settled: a Loop has one live Run at a time.
pub(super) fn admit_next_run(
    transaction: &Transaction<'_>,
    settled: &Settled<'_>,
) -> Result<RunRecord, String> {
    let startable = read_startable(transaction, settled.user_id, settled.loop_id)?
        .ok_or_else(|| "Loop is unavailable.".to_string())?;
    let brief = build_brief(
        &startable.goal,
        &BriefContext {
            previous_summary: Some(settled.summary),
            person_message: None,
            continuing: true,
        },
    );
    let run_id = format!("run_{}", uuid::Uuid::new_v4());
    let (previous, settled_mode, settled_profile) = transaction
        .query_row(
            "SELECT start_spec_json,isolation_mode,sandbox_profile FROM runs WHERE id=?1 AND user_id=?2",
            params![settled.run_id, settled.user_id],
            |row| {
                let (mode, profile) = parse_run_isolation(row.get(1)?, row.get(2)?)?;
                Ok((row.get::<_, Option<String>>(0)?, mode, profile))
            },
        )
        .map_err(db_error)?;
    let fallback = launch_spec(
        &startable,
        &run_id,
        Workspace::Existing {
            thread_id: settled.thread_id.to_string(),
        },
        None,
        &brief,
        settled_mode,
        settled_profile.as_deref(),
    )?;
    let spec = if let Some(previous) = previous {
        let mut prior = crate::sessions::spec::AgentStartSpec::from_json(&previous)
            .map_err(|_| "The admitted launch is unreadable.")?;
        let first_brief: Option<String> = transaction
            .query_row(
                "SELECT brief_snapshot FROM runs WHERE id=?1 AND user_id=?2",
                params![settled.pursuit_id, settled.user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        let original = match first_brief {
            Some(brief) => brief,
            None => transaction
                .query_row(
                    "SELECT brief_snapshot FROM runs WHERE id=?1 AND user_id=?2",
                    params![settled.run_id, settled.user_id],
                    |row| row.get(0),
                )
                .map_err(db_error)?,
        };
        prior.prompt = format!("{original}\n\nWhat the previous Run said:\n{}\n\nContinue the same goal in this workspace. Call loop_status and report when you stop.", settled.summary);
        prior.workspace = Workspace::Existing {
            thread_id: settled.thread_id.into(),
        };
        prior.planning_request = None;
        prior.tags.retain(|tag| !tag.starts_with("run:"));
        prior.tags.push(format!("run:{run_id}"));
        if let Some(iso) = &mut prior.isolation {
            iso.run_id = Some(run_id.clone());
        }
        prior
            .freeze()
            .map_err(|_| "The admitted launch is invalid.")?
    } else {
        fallback
    };
    let activation_key = format!("continue:{}", settled.run_id);
    let existing: Option<String> = transaction
        .query_row(
            "SELECT id FROM runs WHERE activation_key=?1",
            [&activation_key],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    if existing.is_some() {
        return Err("The next Run was already admitted.".to_string());
    }
    insert_run(
        transaction,
        &NewRun {
            run_id: &run_id,
            loop_id: settled.loop_id,
            loop_version: startable.version,
            user_id: settled.user_id,
            organization_id: &startable.organization_id,
            repository_id: &startable.repository_id,
            trigger: settled.trigger,
            activation_key: &activation_key,
            scheduled_for_ms: settled.scheduled_for_ms,
            thread_id: Some(settled.thread_id),
            brief: &brief,
            deadline_at_ms: settled.deadline_at_ms,
            now_ms: settled.now_ms,
            pursuit_id: settled.pursuit_id,
            resumes_pursuit_id: None,
            previous_run_id: Some(settled.run_id),
            isolation_mode: settled_mode,
            sandbox_profile: settled_profile.as_deref(),
            spec: &spec,
        },
    )
}
