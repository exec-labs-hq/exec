use std::path::Path;

use rusqlite::{params, OptionalExtension, TransactionBehavior};

use crate::exec::runs::report::{self, ReportRecord, TerminalReportSubject};
use crate::exec::runs::RecordBase;
use crate::goal::{title_from_objective, GoalSlug};

use super::super::{db_error, Store};

const MAX_REPORTS_PER_PASS: i64 = 8;

/// One settled Run whose final immutable report has not yet been recorded.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalRunReport {
    pub run_id: String,
    pub worktree_path: String,
    /// The owning Loop, or `None` for a standalone Run.
    pub loop_slug: Option<GoalSlug>,
    pub goal_title: String,
    pub objective: String,
    pub trigger: String,
    pub outcome: String,
    pub started_at_ms: i64,
    pub ended_at_ms: i64,
    pub max_run_seconds: i64,
}

impl Store {
    /// Return a bounded set of terminal Runs that still need their report.
    ///
    /// SQLite records the immutable digest only after the Store writes the
    /// filesystem effect, allowing a crash between the two steps to replay
    /// identical bytes safely.
    pub fn terminal_run_reports_needing_write(
        &self,
        limit: i64,
    ) -> Result<Vec<TerminalRunReport>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT run.id,thread.worktree_path,goal.slug,goal.title,run.brief_snapshot,
                        run.trigger,run.outcome,
                        COALESCE(run.started_at_ms,run.created_at_ms),
                        COALESCE(run.ended_at_ms,run.updated_at_ms),run.max_run_seconds
                 FROM runs AS run
                 LEFT JOIN goals AS goal ON goal.id=run.goal_id AND goal.user_id=run.user_id
                 JOIN threads AS thread ON thread.id=run.thread_id AND thread.user_id=run.user_id
                 WHERE run.phase='settled'
                   AND NOT EXISTS(SELECT 1 FROM run_reports AS report WHERE report.run_id=run.id)
                 ORDER BY run.ended_at_ms,run.id
                 LIMIT ?1",
            )
            .map_err(db_error)?;
        let reports = statement
            .query_map([limit.clamp(1, 32)], |row| {
                let slug = row
                    .get::<_, Option<String>>(2)?
                    .map(|slug| {
                        GoalSlug::parse(&slug).map_err(|error| {
                            rusqlite::Error::FromSqlConversionFailure(
                                2,
                                rusqlite::types::Type::Text,
                                error.into(),
                            )
                        })
                    })
                    .transpose()?;
                let objective: String = row.get(4)?;
                let title = match row.get::<_, Option<String>>(3)? {
                    Some(title) => title,
                    None => title_from_objective(&objective).unwrap_or_else(|| "Run".to_string()),
                };
                Ok(TerminalRunReport {
                    run_id: row.get(0)?,
                    worktree_path: row.get(1)?,
                    loop_slug: slug,
                    goal_title: title,
                    objective,
                    trigger: row.get(5)?,
                    outcome: row.get(6)?,
                    started_at_ms: row.get(7)?,
                    ended_at_ms: row.get(8)?,
                    max_run_seconds: row.get(9)?,
                })
            })
            .map_err(db_error)?;
        reports.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }

    /// Persist report metadata exactly once after the immutable file exists.
    ///
    /// A replay is a no-op only when the recorded digest and path agree. Any
    /// mismatch is corruption or an attempted rewrite, never a replacement.
    pub fn record_terminal_run_report(
        &self,
        run_id: &str,
        report: &ReportRecord,
        written_at_ms: i64,
    ) -> Result<bool, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let changed = transaction
            .execute(
                "INSERT INTO run_reports(
                   run_id,relative_path,byte_length,sha256,written_at_ms,commit_sha
                 ) SELECT ?1,?2,?3,?4,?5,?6
                   WHERE EXISTS(SELECT 1 FROM runs WHERE id=?1 AND phase='settled')
                 ON CONFLICT(run_id) DO NOTHING",
                params![
                    run_id,
                    &report.relative_path,
                    report.byte_length,
                    &report.sha256,
                    written_at_ms,
                    report.commit_sha.as_deref(),
                ],
            )
            .map_err(db_error)?;
        if changed == 1 {
            transaction.commit().map_err(db_error)?;
            return Ok(true);
        }
        let existing = transaction
            .query_row(
                "SELECT relative_path,byte_length,sha256,commit_sha FROM run_reports WHERE run_id=?1",
                [run_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Option<String>>(3)?,
                    ))
                },
            )
            .optional()
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        match existing {
            Some((path, bytes, digest, commit))
                if path == report.relative_path
                    && bytes == report.byte_length
                    && digest == report.sha256
                    && commit == report.commit_sha =>
            {
                Ok(false)
            }
            Some(_) => Err("Run report is already immutable.".to_string()),
            None => Err("Run is not terminal.".to_string()),
        }
    }

    /// Write a bounded batch of terminal reports that SQLite has not recorded.
    ///
    /// The report writer is Store-owned so the same production path serves the
    /// daemon reconciler and durable recovery tests. Filesystem and SQLite are
    /// deliberately separate effects: retrying writes identical immutable bytes
    /// before accepting the corresponding digest.
    pub fn write_terminal_run_reports(&self, now_ms: i64) -> usize {
        let reports = match self.terminal_run_reports_needing_write(MAX_REPORTS_PER_PASS) {
            Ok(reports) => reports,
            Err(_) => return 0,
        };
        reports.into_iter().fold(0, |written, report| {
            written + usize::from(self.write_terminal_run_report(report, now_ms))
        })
    }

    fn write_terminal_run_report(&self, report: TerminalRunReport, now_ms: i64) -> bool {
        let base = report
            .loop_slug
            .as_ref()
            .map_or(RecordBase::Standalone, |slug| {
                RecordBase::Loop(slug.as_str())
            });
        let relative = base.report_relative_path(&report.run_id);
        let body = report::render_terminal(&TerminalReportSubject {
            goal_slug: report.loop_slug.as_ref().map_or("", GoalSlug::as_str),
            run_id: &report.run_id,
            goal_title: &report.goal_title,
            objective: &report.objective,
            trigger: &report.trigger,
            outcome: &report.outcome,
            started_at_ms: report.started_at_ms,
            ended_at_ms: report.ended_at_ms,
            max_run_seconds: report.max_run_seconds,
        });
        let Ok(record) = report::write(Path::new(&report.worktree_path), &relative, &body) else {
            return false;
        };
        self.record_terminal_run_report(&report.run_id, &record, now_ms)
            .unwrap_or(false)
    }
}
