//! Everything the Run page shows: what happened, why the pursuit paused, what
//! the person can do next, and whether they can do it.

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use super::super::runs::LoopRunSkipReason;
use super::super::{db_error, Store};
use super::pursuit::read_startable;
use super::resume::{is_waiting_on_person, resume_gate, Gate, RESUMED_BY};
use crate::loops::failure::{PauseCode, PauseFacts};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunPage {
    #[serde(rename = "loop")]
    pub loop_info: PageLoop,
    pub run: PageRun,
    pub pause: Option<PagePause>,
    pub events: Vec<PageEvent>,
    pub workspace: Option<PageWorkspace>,
    pub resume: PageResume,
    /// The agent's recap, continuation handoff, or blocked question.
    pub summary: Option<String>,
    pub report: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageLoop {
    pub id: String,
    pub name: String,
    pub goal: String,
    pub schedule_paused: bool,
    pub pause_source: Option<String>,
    pub pause_reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageRun {
    pub id: String,
    pub number: i64,
    pub pursuit_id: String,
    pub phase: String,
    pub outcome: Option<String>,
    pub verdict: Option<String>,
    pub started_at_ms: Option<i64>,
    pub ended_at_ms: Option<i64>,
    /// The Run that resumed this pursuit, when a person already did.
    pub resumed_by: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PagePause {
    pub code: String,
    pub title: String,
    pub happened: String,
    pub issue: String,
    pub next: String,
    pub detail: Option<String>,
    pub occurred_at_ms: Option<i64>,
    pub awaiting_input: bool,
    /// The agent's own question, when it asked one.
    pub question: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageEvent {
    pub at_ms: i64,
    pub kind: String,
    pub code: Option<String>,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageWorkspace {
    pub thread_id: String,
    pub conversation_id: Option<String>,
    pub branch: String,
    pub archived: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageResume {
    pub allowed: bool,
    /// `not_paused`, `loop_working`, `workspace_removed`, `too_close_to_next_time`,
    /// `agent_not_chosen`, or `loop_unavailable`.
    pub refusal: Option<&'static str>,
    pub message_required: bool,
}

fn events(connection: &Connection, run_id: &str) -> Result<Vec<PageEvent>, String> {
    let mut statement = connection
        .prepare(
            "SELECT at_ms,kind,code,text FROM loop_run_events WHERE run_id=?1 AND kind<>'private_close_budget' ORDER BY seq LIMIT 200",
        )
        .map_err(db_error)?;
    let rows = statement
        .query_map([run_id], |row| {
            Ok(PageEvent {
                at_ms: row.get(0)?,
                kind: row.get(1)?,
                code: row.get(2)?,
                text: row.get(3)?,
            })
        })
        .map_err(db_error)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
}

impl Store {
    /// The Run page of one Run the person owns, or `None` when it is not theirs.
    pub fn loop_run_page(
        &self,
        user_id: &str,
        loop_id: &str,
        run_id: &str,
        now_ms: i64,
    ) -> Result<Option<RunPage>, String> {
        let connection = self.lock_connection()?;
        let row = connection
            .query_row(
                &format!("SELECT lp.name,lp.goal,lp.schedule_state,lp.pause_source,lp.pause_reason,
                        run.attempt_no,run.pursuit_id,run.phase,run.outcome,run.started_at_ms,run.ended_at_ms,
                        run.pause_code,run.pause_summary,run.pause_detail,run.verdict_summary,run.thread_id,
                        {RESUMED_BY},run.verdict
                 FROM runs AS run JOIN loops AS lp ON lp.id=run.loop_id AND lp.user_id=run.user_id
                 JOIN repositories AS repo ON repo.id=lp.repository_id AND repo.user_id=run.user_id AND repo.deleted_at IS NULL
                 WHERE run.id=?1 AND run.loop_id=?2 AND run.user_id=?3 AND run.pursuit_id IS NOT NULL"),
                params![run_id, loop_id, user_id],
                |row| {
                    Ok((
                        (row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, Option<String>>(2)?,
                         row.get::<_, Option<String>>(3)?, row.get::<_, Option<String>>(4)?),
                        PageRun {
                            id: run_id.to_string(),
                            number: row.get(5)?,
                            pursuit_id: row.get(6)?,
                            phase: row.get(7)?,
                            outcome: row.get(8)?,
                            started_at_ms: row.get(9)?,
                            ended_at_ms: row.get(10)?,
                            resumed_by: row.get(16)?,
                            verdict: row.get(17)?,
                        },
                        (row.get::<_, Option<String>>(11)?, row.get::<_, Option<String>>(12)?,
                         row.get::<_, Option<String>>(13)?, row.get::<_, Option<String>>(14)?,
                         row.get::<_, Option<String>>(15)?),
                    ))
                },
            )
            .optional()
            .map_err(db_error)?;
        let Some((
            (name, goal, state, pause_source, pause_reason),
            run,
            (code, summary, detail, verdict_summary, thread_id),
        )) = row
        else {
            return Ok(None);
        };
        let pause = code.as_deref().and_then(PauseCode::parse).map(|code| {
            let copy = code.copy(&PauseFacts::default(), None);
            PagePause {
                code: code.as_str().to_string(),
                title: format!("{name} paused: {}", copy.cause),
                happened: copy.happened.to_string(),
                issue: summary.clone().unwrap_or(copy.issue),
                next: copy.next.to_string(),
                detail: detail.clone(),
                occurred_at_ms: run.ended_at_ms,
                awaiting_input: copy.awaiting_input,
                question: (code == PauseCode::Blocked)
                    .then(|| verdict_summary.clone())
                    .flatten(),
            }
        });
        let workspace = match thread_id {
            Some(thread_id) => connection
                .query_row(
                    "SELECT branch,state,deleted_at,(SELECT parent_conversation_id FROM runs WHERE id=?3 AND user_id=?2) FROM threads WHERE id=?1 AND user_id=?2",
                    params![thread_id, user_id, run_id],
                    |row| {
                        let state: String = row.get(1)?;
                        let deleted: Option<i64> = row.get(2)?;
                        Ok(PageWorkspace {
                            thread_id: thread_id.clone(),
                            branch: row.get(0)?,
                            conversation_id: row.get(3)?,
                            archived: state != "active" || deleted.is_some(),
                        })
                    },
                )
                .optional()
                .map_err(db_error)?,
            None => None,
        };
        let report: Option<String> = connection
            .query_row(
                "SELECT markdown FROM loop_run_reports WHERE run_id=?1",
                [run_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        let resume = resume_state(&connection, user_id, loop_id, &run, pause.as_ref(), now_ms)?;
        Ok(Some(RunPage {
            loop_info: PageLoop {
                id: loop_id.to_string(),
                name,
                goal,
                schedule_paused: state.as_deref() == Some("paused"),
                pause_source,
                pause_reason,
            },
            events: events(&connection, run_id)?,
            run,
            pause: pause.clone(),
            workspace,
            resume,
            summary: verdict_summary,
            report,
        }))
    }
}

fn resume_state(
    connection: &Connection,
    user_id: &str,
    loop_id: &str,
    run: &PageRun,
    pause: Option<&PagePause>,
    now_ms: i64,
) -> Result<PageResume, String> {
    let refused = |refusal: &'static str| PageResume {
        allowed: false,
        refusal: Some(refusal),
        message_required: false,
    };
    let Some(startable) = read_startable(connection, user_id, loop_id)? else {
        return Ok(refused("loop_unavailable"));
    };
    let gate = resume_gate(connection, user_id, &startable, &run.pursuit_id, now_ms)?;
    // The pursuit's newest paused Run is the only one that can be resumed.
    let this_run_is_paused =
        is_waiting_on_person(&run.phase, pause.is_some(), run.resumed_by.as_deref());
    Ok(match gate {
        Gate::Live(_) => refused("loop_working"),
        Gate::Refused(reason) => refused(reason.code()),
        Gate::Open { paused, .. } if this_run_is_paused && paused.run_id == run.id => PageResume {
            allowed: true,
            refusal: None,
            message_required: pause.is_some_and(|pause| pause.awaiting_input),
        },
        Gate::Open { .. } => refused(LoopRunSkipReason::NotPaused.code()),
    })
}
