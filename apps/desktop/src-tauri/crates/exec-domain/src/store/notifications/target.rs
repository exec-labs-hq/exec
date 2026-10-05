//! Where opening a notification should go.
//!
//! The id is an opaque lookup key and never authority: the target is read from
//! this person's own saved notice and checked against what they still own, so
//! nothing a native notice or a link says can open someone else's Run.

use rusqlite::{params, OptionalExtension};
use serde::Serialize;

use super::super::{db_error, Store};

const GONE: &str = "That run no longer exists.";

/// The screen a notification opens. Never a workspace.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum NotificationTarget {
    #[serde(rename_all = "camelCase")]
    LoopRun { loop_id: String, run_id: String },
    #[serde(rename_all = "camelCase")]
    Loop { loop_id: String },
    /// The Loops list, with a sentence when what the notice named is gone.
    LoopsIndex { notice: Option<&'static str> },
}

impl NotificationTarget {
    fn index() -> Self {
        Self::LoopsIndex { notice: None }
    }

    fn gone() -> Self {
        Self::LoopsIndex { notice: Some(GONE) }
    }
}

impl Store {
    /// Resolve a saved notice of `user_id` to the screen it opens.
    pub fn resolve_notification_target(
        &self,
        user_id: &str,
        notification_id: &str,
    ) -> Result<NotificationTarget, String> {
        let connection = self.lock_connection()?;
        let notice: Option<(String, String, String, String)> = connection
            .query_row(
                "SELECT kind,subject_kind,subject_id,params FROM notifications
                 WHERE id=?1 AND user_id=?2",
                params![notification_id, user_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()
            .map_err(db_error)?;
        // Another account's notice, or none: nothing about it is revealed.
        let Some((kind, subject_kind, subject_id, params_json)) = notice else {
            return Ok(NotificationTarget::index());
        };
        if !kind.starts_with("loops.") {
            return Ok(NotificationTarget::index());
        }
        let loop_id = serde_json::from_str::<serde_json::Value>(&params_json)
            .ok()
            .and_then(|value| value.get("loopId")?.as_str().map(str::to_string))
            .filter(|id| !id.is_empty());
        let owned_loop = |loop_id: &str| -> Result<bool, String> {
            connection
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM loops WHERE id=?1 AND user_id=?2 AND archived_at_ms IS NULL)",
                    params![loop_id, user_id],
                    |row| row.get(0),
                )
                .map_err(db_error)
        };
        match (subject_kind.as_str(), loop_id) {
            ("run", Some(loop_id)) => {
                let belongs: bool = connection
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM runs WHERE id=?1 AND loop_id=?2 AND user_id=?3)",
                        params![subject_id, loop_id, user_id],
                        |row| row.get(0),
                    )
                    .map_err(db_error)?;
                Ok(if belongs {
                    NotificationTarget::LoopRun {
                        loop_id,
                        run_id: subject_id,
                    }
                } else {
                    NotificationTarget::gone()
                })
            }
            ("loop", _) => Ok(if owned_loop(&subject_id)? {
                NotificationTarget::Loop {
                    loop_id: subject_id,
                }
            } else {
                NotificationTarget::gone()
            }),
            _ => Ok(NotificationTarget::index()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> Store {
        let store = Store::open_in_memory().unwrap();
        store
            .lock_connection()
            .unwrap()
            .execute_batch(
                "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1),('user-2','b@example.test',1,1);
                 INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
                   VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);
                 INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,created_at_ms,updated_at_ms)
                   VALUES('loop-1','user-1','','repo-1','nightly','Nightly','Keep CI green',1,1);
                 INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,phase,
                                  brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms,pursuit_id)
                   VALUES('run-1','loop-1',1,'user-1','','repo-1',1,'manual','running','b',60,1,1,1,'run-1');",
            )
            .unwrap();
        store
    }

    fn notice(
        store: &Store,
        id: &str,
        user: &str,
        kind: &str,
        subject_kind: &str,
        subject: &str,
        params: &str,
    ) {
        store
            .lock_connection()
            .unwrap()
            .execute(
                "INSERT INTO notifications(id,user_id,organization_id,shape,source,kind,severity,dedupe_key,
                   subject_kind,subject_id,params,item_count,version,occurred_at_ms,observed_at_ms)
                 VALUES(?1,?2,'','alert','loops',?3,'action',?1,?4,?5,?6,1,1,1,1)",
                rusqlite::params![id, user, kind, subject_kind, subject, params],
            )
            .unwrap();
    }

    fn resolve(store: &Store, user: &str, id: &str) -> NotificationTarget {
        store.resolve_notification_target(user, id).unwrap()
    }

    #[test]
    fn a_paused_run_notice_opens_its_run_page() {
        let store = store();
        notice(
            &store,
            "n1",
            "user-1",
            "loops.run.blocked",
            "run",
            "run-1",
            r#"{"loopId":"loop-1"}"#,
        );
        assert_eq!(
            resolve(&store, "user-1", "n1"),
            NotificationTarget::LoopRun {
                loop_id: "loop-1".into(),
                run_id: "run-1".into()
            }
        );
    }

    #[test]
    fn a_missed_time_notice_opens_the_loop_and_not_a_run() {
        let store = store();
        notice(
            &store,
            "n2",
            "user-1",
            "loops.run.missed",
            "loop",
            "loop-1",
            r#"{"loopId":"loop-1"}"#,
        );
        assert_eq!(
            resolve(&store, "user-1", "n2"),
            NotificationTarget::Loop {
                loop_id: "loop-1".into()
            }
        );
    }

    #[test]
    fn a_deleted_run_or_loop_opens_the_index_with_the_notice() {
        let store = store();
        notice(
            &store,
            "n3",
            "user-1",
            "loops.run.failed",
            "run",
            "gone",
            r#"{"loopId":"loop-1"}"#,
        );
        notice(
            &store,
            "n4",
            "user-1",
            "loops.run.missed",
            "loop",
            "gone",
            "{}",
        );
        for id in ["n3", "n4"] {
            assert_eq!(
                resolve(&store, "user-1", id),
                NotificationTarget::LoopsIndex {
                    notice: Some("That run no longer exists.")
                }
            );
        }
    }

    #[test]
    fn a_run_named_under_the_wrong_loop_is_never_opened() {
        let store = store();
        notice(
            &store,
            "n5",
            "user-1",
            "loops.run.failed",
            "run",
            "run-1",
            r#"{"loopId":"another"}"#,
        );
        assert_eq!(
            resolve(&store, "user-1", "n5"),
            NotificationTarget::LoopsIndex {
                notice: Some("That run no longer exists.")
            }
        );
    }

    #[test]
    fn another_accounts_notice_reveals_nothing() {
        let store = store();
        notice(
            &store,
            "n6",
            "user-1",
            "loops.run.blocked",
            "run",
            "run-1",
            r#"{"loopId":"loop-1"}"#,
        );
        assert_eq!(
            resolve(&store, "user-2", "n6"),
            NotificationTarget::LoopsIndex { notice: None }
        );
        assert_eq!(
            resolve(&store, "user-1", "unknown"),
            NotificationTarget::LoopsIndex { notice: None }
        );
    }

    #[test]
    fn notices_that_are_not_loop_notices_open_nothing_in_particular() {
        let store = store();
        notice(
            &store,
            "n7",
            "user-1",
            "orchestration.worker.failed",
            "run",
            "run-1",
            r#"{"loopId":"loop-1"}"#,
        );
        assert_eq!(
            resolve(&store, "user-1", "n7"),
            NotificationTarget::LoopsIndex { notice: None }
        );
    }

    #[test]
    fn the_target_serializes_in_the_shape_the_console_reads() {
        let json = serde_json::to_value(NotificationTarget::LoopRun {
            loop_id: "l".into(),
            run_id: "r".into(),
        })
        .unwrap();
        assert_eq!(
            json,
            serde_json::json!({"kind":"loop_run","loopId":"l","runId":"r"})
        );
        let json =
            serde_json::to_value(NotificationTarget::LoopsIndex { notice: Some("x") }).unwrap();
        assert_eq!(json, serde_json::json!({"kind":"loops_index","notice":"x"}));
    }
}
