//! Where opening a notification should go.
//!
//! The id is an opaque lookup key and never authority: the target is read from
//! this person's own saved notice and checked against what they still own, so
//! nothing a native notice or a link says can open someone else's Run.

use rusqlite::{params, OptionalExtension};
use serde::Serialize;

use super::super::{db_error, Store};

const GONE: &str = "That run no longer exists.";
const NEUTRAL: &str = "That notice is no longer available.";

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
    /// One of this person's own personal chats. Never a hidden worker.
    #[serde(rename_all = "camelCase")]
    PersonalChat {
        /// The Task thread, which names the chat to every worker and notice.
        chat_id: String,
        /// The chat's conversation, which is what the Tasks list opens.
        conversation_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        work_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        decision_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        result_id: Option<String>,
    },
    /// Tasks, with a sentence when what the notice named is gone.
    PersonalIndex { notice: Option<&'static str> },
}

impl NotificationTarget {
    fn index() -> Self {
        Self::LoopsIndex { notice: None }
    }

    /// Missing, foreign or unrecognised: Tasks with a sentence, never Loops, and
    /// nothing about what the row was.
    pub(super) fn neutral() -> Self {
        Self::PersonalIndex {
            notice: Some(NEUTRAL),
        }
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
                 WHERE id=?1 AND user_id=?2 AND organization_id=''",
                params![notification_id, user_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()
            .map_err(db_error)?;
        // Another account's notice, or none: nothing about it is revealed.
        let Some((kind, subject_kind, subject_id, params_json)) = notice else {
            return Ok(NotificationTarget::neutral());
        };
        if kind.starts_with("personal.") {
            return super::target_personal::resolve(&connection, user_id, &params_json);
        }
        if !kind.starts_with("loops.") {
            return Ok(NotificationTarget::neutral());
        }
        let loop_id = serde_json::from_str::<serde_json::Value>(&params_json)
            .ok()
            .and_then(|value| value.get("loopId")?.as_str().map(str::to_string))
            .filter(|id| !id.is_empty());
        let owned_loop = |loop_id: &str, historical: bool| -> Result<bool, String> {
            connection
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM loops lp JOIN repositories repo ON repo.id=lp.repository_id AND repo.user_id=lp.user_id AND repo.deleted_at IS NULL WHERE lp.id=?1 AND lp.user_id=?2 AND (?3 OR lp.archived_at_ms IS NULL))",
                    params![loop_id, user_id, historical],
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
                Ok(if belongs && owned_loop(&loop_id, true)? {
                    NotificationTarget::LoopRun {
                        loop_id,
                        run_id: subject_id,
                    }
                } else {
                    NotificationTarget::gone()
                })
            }
            ("loop", _) => Ok(if owned_loop(&subject_id, false)? {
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
#[path = "target_tests.rs"]
mod tests;
