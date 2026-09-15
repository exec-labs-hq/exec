use super::*;

impl Store {
    /// Where to look at a Run.
    pub fn loop_run_location(&self, user_id: &str, run_id: &str) -> Result<RunLocation, String> {
        let connection = self.lock_connection()?;
        // Scoped by user, so a run id from another account resolves to nothing
        // rather than to somebody else's workspace.
        let owned: bool = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM loop_runs WHERE id = ?1 AND user_id = ?2)",
                params![run_id, user_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if !owned {
            return Err("That Run is no longer available.".to_string());
        }
        // Only a provisioned workspace is offered. A reservation that never
        // became a worktree would send a person to a thread that does not exist.
        //
        // The workspace belongs to the Loop, so an older Run opens the same
        // directory its successors use. That is the honest destination: it is
        // where that Run worked, and it still exists, which a directory per Run
        // would not after retention.
        let thread_id: Option<String> = connection
            .query_row(
                "SELECT w.thread_id FROM loop_workspaces w \
                 JOIN threads t ON t.id = w.thread_id AND t.deleted_at IS NULL \
                 WHERE w.loop_id = (SELECT loop_id FROM loop_runs WHERE id = ?1) \
                   AND w.state = 'provisioned'",
                params![run_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        let has_report: bool = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM loop_run_reports WHERE run_id = ?1)",
                params![run_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        Ok(RunLocation {
            run_id: run_id.to_string(),
            thread_id,
            report_available: has_report,
        })
    }

    /// Where a Run's report can be read from on this Mac.
    ///
    /// Two roots can hold it, and they are tried in that order. The Run's own
    /// worktree has it the moment the Run is ready, before anything is committed.
    /// The Project checkout has it once somebody has committed the report and
    /// this Mac has pulled that commit, which is how a teammate reads a report
    /// produced on a different machine.
    ///
    /// Returning both roots rather than one resolved path keeps the filesystem
    /// decision here and the file reading in the caller, which is what lets the
    /// command tell the difference between "not written" and "not pulled yet".
    ///
    /// Authorization is one joined question, not three. Checking that this
    /// person owns the Project, and separately that they own the Run, both pass
    /// for a request that pairs one person's Project with another of their Runs
    /// from an unrelated Loop. The chain person -> Project -> Loop -> Run has to
    /// hold as a whole, or there is no report to point at.
    pub fn loop_report_sources(
        &self,
        user_id: &str,
        organization_id: &str,
        project_id: &str,
        loop_id: &str,
        run_id: &str,
    ) -> Result<ReportSources, String> {
        let connection = self.lock_connection()?;
        // The chain has to hold as a whole before any path is resolved. A
        // Project row that exists is not evidence that it owns this Loop, a Run
        // that exists is not evidence that it belongs to either, and all three
        // belonging to this person is not evidence they are in the workspace
        // that owns them.
        let chain_holds: bool = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM loop_runs r \
                   JOIN loops l ON l.id = r.loop_id AND l.user_id = r.user_id \
                 WHERE r.id = ?1 AND r.user_id = ?2 AND r.loop_id = ?3 \
                   AND r.repository_id = ?4 AND l.repository_id = ?4 \
                   AND l.organization_id = ?5)",
                params![run_id, user_id, loop_id, project_id, organization_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if !chain_holds {
            // Saying this once, without distinguishing which link is wrong,
            // keeps the command from being a probe for what exists.
            return Err("That report is no longer available.".to_string());
        }
        let project_path: Option<String> = connection
            .query_row(
                "SELECT path FROM repositories \
                 WHERE id = ?1 AND user_id = ?2 AND deleted_at IS NULL",
                params![project_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        // The worktree is offered only for a Run this Mac actually owns and
        // provisioned; a run id from another account resolves to nothing.
        //
        // And only for the Run that used it last. The Loop's Runs share one
        // directory, so an older Run's report is no longer the file in it -
        // reading the path would show the wrong Run's report, which is worse
        // than reading the commit.
        let worktree_path: Option<String> = connection
            .query_row(
                "SELECT t.worktree_path FROM loop_workspaces w \
                 JOIN loop_runs r ON r.id = w.last_run_id \
                 JOIN threads t ON t.id = w.thread_id AND t.deleted_at IS NULL \
                 WHERE w.last_run_id = ?1 AND r.user_id = ?2 AND r.loop_id = ?3 \
                   AND w.state = 'provisioned'",
                params![run_id, user_id, loop_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        // The commit is the copy that survives the workspace. Once the report
        // is committed on the Run's branch it lives in the repository's object
        // store, so it stays readable after the worktree has been reclaimed and
        // before anybody has merged or pulled anything.
        let committed: Option<String> = connection
            .query_row(
                "SELECT commit_sha FROM loop_run_reports WHERE run_id = ?1",
                params![run_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?
            .flatten();
        Ok(ReportSources {
            worktree_path,
            project_path,
            commit_sha: committed.filter(|sha| {
                sha.len() == 40 && sha.chars().all(|character| character.is_ascii_hexdigit())
            }),
        })
    }
}
