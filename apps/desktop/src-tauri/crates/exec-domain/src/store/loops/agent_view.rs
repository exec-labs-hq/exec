//! What a Loop agent may read about its own Run and its Loop's past.
//!
//! Both views start from the Run the caller's capability names, never from an
//! argument, so an agent can read only its own Loop. Everything comes from
//! Exec's database, because an earlier pursuit's workspace may be archived.

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use super::super::{db_error, Store};
use crate::loops::plan_progress::read_progress;

/// One pursuit's report is cut to this, and the whole answer to `TOTAL_BYTES`.
const REPORT_BYTES: usize = 16 * 1024;
const TOTAL_BYTES: usize = 64 * 1024;
pub const MAX_HISTORY: i64 = 10;
pub const DEFAULT_HISTORY: i64 = 3;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoopStatus {
    #[serde(rename = "loop")]
    pub loop_info: LoopInfo,
    pub run: RunInfo,
    pub plan: Option<PlanInfo>,
    pub previous: Option<Previous>,
    pub workspace: Option<WorkspaceInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LoopInfo {
    pub name: String,
    pub goal: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunInfo {
    pub number: i64,
    pub pursuit_run: i64,
    pub deadline_at_ms: Option<i64>,
    pub time_limit_seconds: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PlanInfo {
    pub folder: String,
    pub status: String,
    pub done: usize,
    pub total: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Previous {
    pub status: String,
    pub summary: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WorkspaceInfo {
    pub branch: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPursuit {
    pub started_at_ms: i64,
    pub ended_at_ms: Option<i64>,
    pub trigger: String,
    pub occurrence_ms: Option<i64>,
    pub status: String,
    pub runs: i64,
    pub summary: String,
    pub plan_folder: Option<String>,
    pub report: Option<String>,
}

/// The plan the pursuit's workspace holds, newest first.
fn plan_of(
    connection: &Connection,
    user_id: &str,
    thread_id: &str,
) -> Result<Option<(String, Option<crate::loops::plan_progress::PlanProgress>)>, String> {
    let row: Option<(String, String)> = connection
        .query_row(
            "SELECT thread.worktree_path,session.plan_folder
             FROM plan_sessions AS session JOIN threads AS thread ON thread.id=session.thread_id
             WHERE session.thread_id=?1 AND session.user_id=?2
             ORDER BY session.created_at_ms DESC LIMIT 1",
            params![thread_id, user_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(db_error)?;
    Ok(row.map(|(worktree, folder)| {
        let progress =
            crate::exec::plan::provision::existing(std::path::Path::new(&worktree), &folder)
                .ok()
                .flatten()
                .and_then(|directory| read_progress(&directory));
        (folder, progress)
    }))
}

fn cut(text: String, limit: usize) -> String {
    if text.len() <= limit {
        return text;
    }
    let mut end = limit;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_string()
}

impl Store {
    pub fn loop_status(&self, user_id: &str, run_id: &str) -> Result<Option<LoopStatus>, String> {
        let connection = self.lock_connection()?;
        let row = connection
            .query_row(
                "SELECT lp.name,lp.goal,lp.time_limit_seconds,run.attempt_no,run.pursuit_id,
                        run.pursuit_deadline_at_ms,run.thread_id,run.previous_run_id,run.loop_id
                 FROM runs AS run JOIN loops AS lp ON lp.id=run.loop_id
                 WHERE run.id=?1 AND run.user_id=?2 AND run.pursuit_id IS NOT NULL",
                params![run_id, user_id],
                |row| {
                    Ok((
                        LoopInfo {
                            name: row.get(0)?,
                            goal: row.get(1)?,
                        },
                        row.get::<_, Option<i64>>(2)?,
                        row.get::<_, i64>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, Option<i64>>(5)?,
                        row.get::<_, Option<String>>(6)?,
                        row.get::<_, Option<String>>(7)?,
                        row.get::<_, String>(8)?,
                    ))
                },
            )
            .optional()
            .map_err(db_error)?;
        let Some((loop_info, limit, number, pursuit_id, deadline, thread_id, previous_id, loop_id)) =
            row
        else {
            return Ok(None);
        };
        let pursuit_run: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM runs WHERE loop_id=?1 AND pursuit_id=?2 AND attempt_no<=?3",
                params![loop_id, pursuit_id, number],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        let previous = match previous_id {
            Some(previous_id) => connection
                .query_row(
                    "SELECT verdict,verdict_summary,pause_summary FROM runs WHERE id=?1",
                    [previous_id],
                    |row| {
                        let verdict: Option<String> = row.get(0)?;
                        let summary: Option<String> = row.get(1)?;
                        let pause: Option<String> = row.get(2)?;
                        Ok(Previous {
                            status: verdict.unwrap_or_else(|| "no_report".to_string()),
                            summary: summary.or(pause).unwrap_or_default(),
                        })
                    },
                )
                .optional()
                .map_err(db_error)?,
            None => None,
        };
        let (plan, workspace) = match thread_id.as_deref() {
            Some(thread_id) => {
                let plan =
                    plan_of(&connection, user_id, thread_id)?.map(|(folder, progress)| PlanInfo {
                        folder,
                        status: progress
                            .map(|progress| progress.status.as_str().to_string())
                            .unwrap_or_else(|| "unknown".to_string()),
                        done: progress.map_or(0, |progress| progress.done),
                        total: progress.map_or(0, |progress| progress.total),
                    });
                let branch: Option<String> = connection
                    .query_row(
                        "SELECT branch FROM threads WHERE id=?1 AND user_id=?2",
                        params![thread_id, user_id],
                        |row| row.get(0),
                    )
                    .optional()
                    .map_err(db_error)?;
                (plan, branch.map(|branch| WorkspaceInfo { branch }))
            }
            None => (None, None),
        };
        Ok(Some(LoopStatus {
            loop_info,
            run: RunInfo {
                number,
                pursuit_run,
                deadline_at_ms: deadline,
                time_limit_seconds: limit,
            },
            plan,
            previous,
            workspace,
        }))
    }

    /// Earlier pursuits of the caller's Loop, newest first, bounded in count and size.
    pub fn loop_history(
        &self,
        user_id: &str,
        run_id: &str,
        limit: i64,
    ) -> Result<Option<Vec<HistoryPursuit>>, String> {
        let limit = limit.clamp(1, MAX_HISTORY);
        let connection = self.lock_connection()?;
        let own: Option<(String, String)> = connection
            .query_row(
                "SELECT loop_id,pursuit_id FROM runs
                 WHERE id=?1 AND user_id=?2 AND loop_id IS NOT NULL AND pursuit_id IS NOT NULL",
                params![run_id, user_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(db_error)?;
        let Some((loop_id, pursuit_id)) = own else {
            return Ok(None);
        };
        let mut statement = connection
            .prepare(
                "SELECT pursuit_id,MIN(created_at_ms),MAX(attempt_no),COUNT(*),
                        SUM(CASE WHEN phase<>'settled' THEN 1 ELSE 0 END),MAX(ended_at_ms)
                 FROM runs WHERE loop_id=?1 AND user_id=?2 AND pursuit_id IS NOT NULL AND pursuit_id<>?3
                 GROUP BY pursuit_id ORDER BY MAX(attempt_no) DESC LIMIT ?4",
            )
            .map_err(db_error)?;
        let groups = statement
            .query_map(params![loop_id, user_id, pursuit_id, limit], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, Option<i64>>(5)?,
                ))
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        let mut pursuits = Vec::new();
        let mut budget = TOTAL_BYTES;
        for (pursuit, started, last_attempt, runs, live, ended) in groups {
            let last = connection
                .query_row(
                    "SELECT run.id,run.trigger,run.scheduled_for_ms,run.verdict,run.verdict_summary,
                            run.pause_code,run.pause_summary,run.outcome,run.thread_id,
                            (SELECT markdown FROM loop_run_reports WHERE run_id=run.id)
                     FROM runs AS run WHERE run.loop_id=?1 AND run.pursuit_id=?2 AND run.attempt_no=?3",
                    params![loop_id, pursuit, last_attempt],
                    |row| {
                        Ok((
                            row.get::<_, String>(1)?,
                            row.get::<_, Option<i64>>(2)?,
                            row.get::<_, Option<String>>(3)?,
                            row.get::<_, Option<String>>(4)?,
                            row.get::<_, Option<String>>(5)?,
                            row.get::<_, Option<String>>(6)?,
                            row.get::<_, Option<String>>(7)?,
                            row.get::<_, Option<String>>(8)?,
                            row.get::<_, Option<String>>(9)?,
                        ))
                    },
                )
                .map_err(db_error)?;
            let (
                trigger,
                occurrence,
                verdict,
                summary,
                pause_code,
                pause_summary,
                outcome,
                thread,
                report,
            ) = last;
            let status = if live > 0 {
                "working"
            } else if verdict.as_deref() == Some("achieved") {
                "achieved"
            } else if pause_code.as_deref() == Some("time_limit") {
                "timed_out"
            } else if outcome.as_deref() == Some("stopped") {
                "stopped"
            } else {
                "needs_you"
            };
            let plan_folder = match thread.as_deref() {
                Some(thread) => plan_of(&connection, user_id, thread)?.map(|(folder, _)| folder),
                None => None,
            };
            let summary = summary.or(pause_summary).unwrap_or_default();
            let report = report.map(|text| cut(text, REPORT_BYTES.min(budget)));
            budget =
                budget.saturating_sub(summary.len() + report.as_ref().map_or(0, String::len) + 256);
            pursuits.push(HistoryPursuit {
                started_at_ms: started,
                ended_at_ms: if live > 0 { None } else { ended },
                trigger,
                occurrence_ms: occurrence,
                status: status.to_string(),
                runs,
                summary,
                plan_folder,
                report,
            });
        }
        Ok(Some(pursuits))
    }
}
