//! Bounded health and idle-turn observations for live Loop Runs.

use super::super::{db_error, Store};

/// What Exec can see of a working Run's session, work tree, and last turn.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunHealth {
    pub user_id: String,
    pub run_id: String,
    pub conversation_id: String,
    /// `ready`, `working`, `waiting`, `idle`, `failed`, or `closed`.
    pub conversation_state: String,
    /// `None` when the thread row is gone.
    pub thread_state: Option<String>,
    pub worktree_path: Option<String>,
    /// Seconds. The newest of the conversation's own update and its newest item.
    pub last_activity_s: i64,
    pub last_turn_state: Option<String>,
    pub turn_in_flight: bool,
    pub harness_id: String,
    /// The text of the newest error the conversation recorded.
    pub last_error: Option<String>,
}

/// A live Run whose agent finished a turn and has not reported.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AwaitingReport {
    pub user_id: String,
    pub run_id: String,
    pub conversation_id: String,
    pub reminders_sent: i64,
}

impl Store {
    /// Live Runs whose agent is idle, with a turn it has not been reminded about.
    ///
    /// The first turn is the prompt and each reminder starts another, so an idle
    /// agent has been handled once it has no more turns than it was reminded.
    /// A turn still in flight is never interrupted by a reminder.
    pub fn runs_awaiting_report(&self, limit: i64) -> Result<Vec<AwaitingReport>, String> {
        self.awaiting_reports(None, limit)
    }

    pub fn runs_awaiting_report_for_user(
        &self,
        user: &str,
        limit: i64,
    ) -> Result<Vec<AwaitingReport>, String> {
        self.awaiting_reports(Some(user), limit)
    }

    fn awaiting_reports(
        &self,
        user: Option<&str>,
        limit: i64,
    ) -> Result<Vec<AwaitingReport>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT run.user_id,run.id,run.parent_conversation_id,run.reminder_count
                 FROM runs AS run
                 JOIN conversations c ON c.id=run.parent_conversation_id AND c.user_id=run.user_id AND c.deleted_at IS NULL
                 JOIN threads t ON t.id=run.thread_id AND t.user_id=run.user_id AND t.deleted_at IS NULL AND t.state='active'
                 JOIN loops lp ON lp.id=run.loop_id AND lp.user_id=run.user_id AND lp.archived_at_ms IS NULL
                 JOIN repositories repo ON repo.id=lp.repository_id AND repo.user_id=run.user_id AND repo.deleted_at IS NULL
                 WHERE (?2 IS NULL OR run.user_id=?2) AND run.phase='running' AND run.verdict IS NULL
                   AND run.parent_conversation_id IS NOT NULL
                   AND (SELECT COUNT(*) FROM conversation_turns AS turn
                        WHERE turn.conversation_id=run.parent_conversation_id) > run.reminder_count
                   AND (SELECT terminal_state FROM conversation_turns
                        WHERE conversation_id=run.parent_conversation_id ORDER BY ordinal DESC LIMIT 1)='completed'
                   AND NOT EXISTS(SELECT 1 FROM conversation_turns AS turn
                                  WHERE turn.conversation_id=run.parent_conversation_id
                                    AND turn.terminal_state IS NULL)
                 ORDER BY run.updated_at_ms LIMIT ?1",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(rusqlite::params![limit.clamp(1, 50), user], |row| {
                Ok(AwaitingReport {
                    user_id: row.get(0)?,
                    run_id: row.get(1)?,
                    conversation_id: row.get(2)?,
                    reminders_sent: row.get(3)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    /// The live Runs whose session and work tree the engine should look at.
    pub fn running_run_health(&self, limit: i64) -> Result<Vec<RunHealth>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT run.user_id,run.id,COALESCE(conversation.id,run.parent_conversation_id,''),
                        COALESCE(conversation.state,'closed'),thread.state,thread.worktree_path,
                        MAX(COALESCE(conversation.updated_at,run.updated_at_ms / 1000),COALESCE((SELECT MAX(item.created_at) FROM conversation_items AS item
                                                              WHERE item.conversation_id=conversation.id),0)),
                        (SELECT turn.terminal_state FROM conversation_turns AS turn
                         WHERE turn.conversation_id=conversation.id ORDER BY turn.ordinal DESC LIMIT 1),
                        (SELECT COALESCE(item.text_content,item.payload_json) FROM conversation_items AS item
                         WHERE item.conversation_id=conversation.id AND item.kind='error'
                         ORDER BY item.sequence DESC LIMIT 1),
                        EXISTS(SELECT 1 FROM conversation_turns WHERE conversation_id=conversation.id AND terminal_state IS NULL),
                        COALESCE(conversation.harness_id,'agent')
                 FROM runs AS run
                 LEFT JOIN conversations AS conversation ON conversation.id=run.parent_conversation_id AND conversation.user_id=run.user_id
                 LEFT JOIN threads AS thread ON thread.id=run.thread_id AND thread.deleted_at IS NULL
                 WHERE run.loop_id IS NOT NULL AND run.phase='running'
                 ORDER BY run.updated_at_ms LIMIT ?1",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([limit.clamp(1, 200)], |row| {
                Ok(RunHealth {
                    user_id: row.get(0)?,
                    run_id: row.get(1)?,
                    conversation_id: row.get(2)?,
                    conversation_state: row.get(3)?,
                    thread_state: row.get(4)?,
                    worktree_path: row.get(5)?,
                    last_activity_s: row.get(6)?,
                    last_turn_state: row.get(7)?,
                    last_error: row.get(8)?,
                    turn_in_flight: row.get(9)?,
                    harness_id: row.get(10)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    /// What child work a Run still has, for deciding whether to nudge its agent.
    pub fn run_children(
        &self,
        run_id: &str,
    ) -> Result<crate::store::child_gate::Outstanding, String> {
        crate::store::child_gate::outstanding(&*self.lock_connection()?, run_id)
    }

    /// Drop every queued child of a Run that ended without it. Idempotent.
    pub fn cancel_run_children(&self, run_id: &str) -> Result<usize, String> {
        super::super::child_gate::cancel_queued(&*self.lock_connection()?, run_id)
    }
}
