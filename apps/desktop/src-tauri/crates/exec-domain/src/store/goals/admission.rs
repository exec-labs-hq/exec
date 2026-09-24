use rusqlite::{params, OptionalExtension, Transaction};
use sha2::{Digest, Sha256};

use super::super::db_error;
use super::{
    enqueue_goal_projection_by_id_in_transaction, enqueue_run_projection_by_id_in_transaction,
};
use crate::goal::{
    next_goal_key, slug_base_from_objective, title_from_objective, GoalSlug, KeyPrefix,
};

const KEY_PREFIX: &str = "EXE";
pub(crate) const CHAT_RUN_MAX_SECONDS: i64 = 3_600;

pub(crate) struct ConversationGoal {
    pub(crate) id: String,
    pub(crate) slug: GoalSlug,
    pub(crate) key: String,
    pub(crate) title: String,
    pub(crate) created: bool,
}

/// A conversational Run plus the one-time key for its parent to announce.
pub(crate) struct ChatRunAdmission {
    pub(crate) id: String,
    pub(crate) tracking_key: Option<String>,
}

/// Return the one live chat Run for a parent conversation, creating its
/// durable Goal and Run together when the first worker is admitted.
///
/// The caller holds an immediate transaction, so this lookup, key allocation,
/// and insert sequence cannot race another admission. Task threads intentionally
/// have no repository scope and therefore cannot enter the Goal-backed path.
pub(crate) fn ensure_chat_run(
    transaction: &Transaction<'_>,
    user_id: &str,
    thread_id: &str,
    parent_conversation_id: &str,
    objective: &str,
    now_ms: i64,
) -> Result<ChatRunAdmission, String> {
    let objective = objective.trim();
    if objective.is_empty() {
        return Err("Goal objective is not valid.".to_string());
    }
    let repository_id: Option<String> = transaction
        .query_row(
            "SELECT thread.repository_id
             FROM threads AS thread
             JOIN conversations AS parent
               ON parent.id = ?1
              AND parent.thread_id = thread.id
              AND parent.user_id = thread.user_id
              AND parent.deleted_at IS NULL
             WHERE thread.id = ?2 AND thread.user_id = ?3",
            params![parent_conversation_id, thread_id, user_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?
        .flatten();
    let repository_id = repository_id.ok_or_else(|| "That work is unavailable.".to_string())?;

    let existing: Option<String> = transaction
        .query_row(
            "SELECT id FROM runs
             WHERE parent_conversation_id = ?1 AND thread_id = ?2 AND user_id = ?3
               AND phase <> 'settled'",
            params![parent_conversation_id, thread_id, user_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    if let Some(id) = existing {
        transaction
            .execute(
                "UPDATE runs SET updated_at_ms = ?2 WHERE id = ?1",
                params![id, now_ms],
            )
            .map_err(db_error)?;
        return Ok(ChatRunAdmission {
            id,
            tracking_key: None,
        });
    }

    let goal = ensure_chat_goal(
        transaction,
        user_id,
        &repository_id,
        parent_conversation_id,
        objective,
        now_ms,
    )?;
    let goal_version: i64 = transaction
        .query_row(
            "SELECT version FROM goals WHERE id = ?1",
            [&goal.id],
            |row| row.get(0),
        )
        .map_err(db_error)?;

    let attempt_no: i64 = transaction
        .query_row(
            "SELECT COALESCE(MAX(attempt_no), 0) + 1 FROM runs WHERE goal_id = ?1",
            [&goal.id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    let run_id = format!("run_{}", uuid::Uuid::new_v4());
    transaction
        .execute(
            "INSERT INTO runs(
               id,goal_id,goal_version,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,
               parent_conversation_id,phase,brief_snapshot,max_run_seconds,
               report_timestamp_ms,created_at_ms,updated_at_ms
             ) VALUES(?1,?2,?3,?4,'',?5,?6,'chat',?7,?8,'running',?9,?10,?11,?11,?11)",
            params![
                run_id,
                goal.id,
                goal_version,
                user_id,
                repository_id,
                attempt_no,
                thread_id,
                parent_conversation_id,
                objective,
                CHAT_RUN_MAX_SECONDS,
                now_ms,
            ],
        )
        .map_err(db_error)?;
    enqueue_run_projection_by_id_in_transaction(transaction, user_id, &run_id, now_ms)?;
    Ok(ChatRunAdmission {
        id: run_id,
        tracking_key: goal.created.then_some(goal.key),
    })
}

/// Ensure the durable conversational Goal identity without starting a Run.
///
/// Both first delegation and explicit tracking use this exact allocation, so a
/// conversation can never acquire two Goals even when the requests race.
pub(crate) fn ensure_chat_goal(
    transaction: &Transaction<'_>,
    user_id: &str,
    repository_id: &str,
    parent_conversation_id: &str,
    objective: &str,
    now_ms: i64,
) -> Result<ConversationGoal, String> {
    let objective = objective.trim();
    if objective.is_empty() {
        return Err("Goal objective is not valid.".to_string());
    }
    let identity = format!("{:x}", Sha256::digest(parent_conversation_id.as_bytes()));
    let id = format!("goal_chat_{identity}");
    let existing: Option<(String, String, String)> = transaction
        .query_row(
            "SELECT slug,key,title FROM goals WHERE id = ?1 AND user_id = ?2",
            params![id, user_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(db_error)?;
    if let Some((slug, key, title)) = existing {
        return Ok(ConversationGoal {
            id,
            slug: GoalSlug::parse(&slug).map_err(|error| error.to_string())?,
            key,
            title,
            created: false,
        });
    }

    let title = title_from_objective(objective)
        .ok_or_else(|| "Goal objective is not valid.".to_string())?;
    let slug = allocate_goal_slug(transaction, user_id, repository_id, objective)?;
    let prefix = KeyPrefix::parse(KEY_PREFIX).map_err(|error| error.to_string())?;
    let key =
        next_goal_key(transaction, repository_id, &prefix).map_err(|error| error.to_string())?;
    transaction
        .execute(
            "INSERT INTO goals(
               id,user_id,organization_id,repository_id,slug,key,title,objective,origin,
               created_at_ms,updated_at_ms
             ) VALUES(?1,?2,'',?3,?4,?5,?6,?7,'chat',?8,?8)",
            params![
                id,
                user_id,
                repository_id,
                slug.as_str(),
                key.as_str(),
                title,
                objective,
                now_ms,
            ],
        )
        .map_err(db_error)?;
    enqueue_goal_projection_by_id_in_transaction(transaction, user_id, &id, now_ms)?;
    Ok(ConversationGoal {
        id,
        slug,
        key: key.as_str().to_owned(),
        title,
        created: true,
    })
}

/// Allocate a repository-unique slug from an objective, retrying with numeric
/// suffixes until one is free. Shared by conversational and terminal goals so a
/// slug collision can never abort admission.
pub(crate) fn allocate_goal_slug(
    transaction: &Transaction<'_>,
    user_id: &str,
    repository_id: &str,
    objective: &str,
) -> Result<GoalSlug, String> {
    let base = slug_base_from_objective(objective);
    for suffix in 1..=1_000_000_u32 {
        let candidate = if suffix == 1 {
            base.clone()
        } else {
            format!("{base}-{suffix}")
        };
        let taken: Option<i64> = transaction
            .query_row(
                "SELECT 1 FROM goals WHERE user_id = ?1 AND repository_id = ?2 AND slug = ?3",
                params![user_id, repository_id, candidate],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        if taken.is_none() {
            return GoalSlug::parse(&candidate).map_err(|error| error.to_string());
        }
    }
    Err("Goal slug allocation is unavailable.".to_string())
}
