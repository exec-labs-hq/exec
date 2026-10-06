//! Fair account-owned health observations; no filesystem or authority inside SQL.
use super::super::{db_error, Store};
use super::RunHealth;
use rusqlite::params;

/// The existing runs_board_idx includes rowid as its final stable tie breaker.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RunHealthCursor {
    pub repository_id: String,
    pub updated_at_ms: i64,
    pub rowid: i64,
}
impl Default for RunHealthCursor {
    fn default() -> Self {
        Self {
            repository_id: String::new(),
            updated_at_ms: i64::MIN,
            rowid: i64::MIN,
        }
    }
}
const HEALTH_SQL: &str =
"SELECT run.user_id,run.id,COALESCE(conversation.id,run.parent_conversation_id,''),
                    COALESCE(conversation.state,'closed'),thread.state,thread.worktree_path,
                    MAX(COALESCE(conversation.updated_at,run.updated_at_ms / 1000),
                        COALESCE((SELECT MAX(item.created_at) FROM conversation_items AS item
                                  WHERE item.conversation_id=conversation.id AND item.user_id=?1),0)),
                    (SELECT turn.terminal_state FROM conversation_turns AS turn
                     WHERE turn.conversation_id=conversation.id ORDER BY turn.ordinal DESC LIMIT 1),
                    (SELECT COALESCE(item.text_content,item.payload_json) FROM conversation_items AS item
                     WHERE item.conversation_id=conversation.id AND item.user_id=?1 AND item.kind='error'
                     ORDER BY item.sequence DESC LIMIT 1),
                    EXISTS(SELECT 1 FROM conversation_turns WHERE conversation_id=conversation.id AND terminal_state IS NULL),
                    COALESCE(conversation.harness_id,'agent'),run.repository_id,run.updated_at_ms,run.rowid
             FROM runs AS run
             LEFT JOIN conversations AS conversation ON conversation.id=run.parent_conversation_id
               AND conversation.user_id=run.user_id AND conversation.thread_id=run.thread_id
             LEFT JOIN threads AS thread ON thread.id=run.thread_id AND thread.deleted_at IS NULL
               AND thread.user_id=run.user_id AND thread.repository_id=run.repository_id
             WHERE run.user_id=?1 AND run.loop_id IS NOT NULL AND run.phase='running'
               AND (run.repository_id,run.phase,run.updated_at_ms,run.rowid)>(?2,'running',?3,?4)
             ORDER BY run.repository_id,run.phase,run.updated_at_ms,run.rowid LIMIT ?5";
impl Store {
    pub fn running_run_health_for_user(
        &self,
        user_id: &str,
        after: Option<&RunHealthCursor>,
        limit: i64,
    ) -> Result<Vec<(RunHealth, RunHealthCursor)>, String> {
        let first = RunHealthCursor::default();
        let after = after.unwrap_or(&first);
        let connection = self.lock_connection()?;
        let mut statement = connection.prepare(HEALTH_SQL).map_err(db_error)?;
        let rows = statement
            .query_map(
                params![
                    user_id,
                    after.repository_id,
                    after.updated_at_ms,
                    after.rowid,
                    limit.clamp(1, 200)
                ],
                |row| {
                    Ok((
                        RunHealth {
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
                        },
                        RunHealthCursor {
                            repository_id: row.get(11)?,
                            updated_at_ms: row.get(12)?,
                            rowid: row.get(13)?,
                        },
                    ))
                },
            )
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn health_keyset_uses_the_existing_account_index() {
        let store = Store::open_in_memory().unwrap();
        let connection = store.lock_connection().unwrap();
        let mut query = connection
            .prepare(&format!("EXPLAIN QUERY PLAN {HEALTH_SQL}"))
            .unwrap();
        let plan = query
            .query_map(params!["user", "repo", 1, 1, 20], |row| {
                row.get::<_, String>(3)
            })
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap()
            .join("\n");
        assert!(plan.contains("runs_board_idx"), "{plan}");
        eprintln!("{plan}");
    }
}
