use crate::store::creation_requests::{creation_request_hash, CREATION_REQUEST_CONFLICT};
use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::super::ledger::NewConversationBinding;
use super::super::{db_error, thread_from_row, Store, Thread, ThreadKind};
use super::sql::PERSONAL_TASK_THREAD_SQL;
use super::PersonalBotProfile;

const THREAD_COLUMNS: &str = "id,repository_id,title,branch,worktree_path,last_active,pinned, \
     created_at,updated_at,state,archive_commit,archived_at,kind";

impl Store {
    /// A personal chat's own Task thread, only for its owner.
    pub fn personal_task_thread(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Result<Option<Thread>, String> {
        let connection = self.lock_connection()?;
        select_personal(&connection, user_id, thread_id)
    }

    /// The thread of an earlier identical creation, for a retry. `Ok(None)` when
    /// the conversation does not exist, and an error when it exists for a
    /// different request.
    pub fn personal_creation_retry(
        &self,
        binding: &NewConversationBinding<'_>,
    ) -> Result<Option<Thread>, String> {
        let connection = self.lock_connection()?;
        existing_creation(&connection, binding)
    }

    /// Setup retries compare the original profile, rather than mutable current metadata.
    pub fn personal_bot_creation_retry(
        &self,
        binding: &NewConversationBinding<'_>,
        profile: &PersonalBotProfile,
    ) -> Result<Option<Thread>, String> {
        let connection = self.lock_connection()?;
        let existing = existing_creation(&connection, binding)?;
        if existing.is_some() {
            let saved: Option<String> = connection
                .query_row(
                    "SELECT bot_creation_hash FROM conversations WHERE id=?1 AND user_id=?2",
                    params![binding.id, binding.user_id],
                    |row| row.get(0),
                )
                .map_err(db_error)?;
            if saved.as_deref() != Some(profile.fingerprint().as_str()) {
                return Err(CREATION_REQUEST_CONFLICT.to_string());
            }
        }
        Ok(existing)
    }

    /// Create a personal chat in one transaction: its own Task thread
    /// (`binding.thread_id`, folder `candidate.worktree_path`) and its
    /// conversation with `purpose = 'personal'`. A thread therefore never
    /// exists unmarked. A retry of the same conversation returns the existing
    /// thread, and the bool is true only for the creating call. A thread id
    /// owned by anyone else or used by another conversation is refused.
    pub fn create_personal_task_conversation(
        &self,
        binding: NewConversationBinding<'_>,
        candidate: &Thread,
    ) -> Result<(Thread, bool), String> {
        self.create_personal_task_with_profile(binding, candidate, None)
    }

    pub fn create_personal_task_with_profile(
        &self,
        binding: NewConversationBinding<'_>,
        candidate: &Thread,
        profile: Option<&PersonalBotProfile>,
    ) -> Result<(Thread, bool), String> {
        if candidate.id != binding.thread_id
            || candidate.kind != ThreadKind::Task
            || candidate.repository_id.is_some()
            || !candidate.branch.is_empty()
            || candidate.worktree_path.is_empty()
            || candidate.state != "active"
        {
            return Err("invalid Task scope".to_string());
        }
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        if let Some(thread) = existing_creation(&transaction, &binding)? {
            if let Some(profile) = profile {
                let saved: Option<String> = transaction
                    .query_row(
                        "SELECT bot_creation_hash FROM conversations WHERE id=?1 AND user_id=?2",
                        params![binding.id, binding.user_id],
                        |row| row.get(0),
                    )
                    .map_err(db_error)?;
                if saved.as_deref() != Some(profile.fingerprint().as_str()) {
                    return Err(CREATION_REQUEST_CONFLICT.to_string());
                }
            }
            return Ok((thread, false));
        }
        transaction
            .execute(
                "INSERT INTO threads( \
                   id,repository_id,user_id,title,pinned,last_active,created_at,updated_at, \
                   branch,worktree_path,state,archive_commit,archived_at,kind \
                 ) VALUES(?1,NULL,?2,?3,0,?4,?5,?6,'',?7,'active',NULL,NULL,'task')",
                params![
                    candidate.id,
                    binding.user_id,
                    candidate.title,
                    candidate.last_active,
                    candidate.created_at,
                    candidate.updated_at,
                    candidate.worktree_path,
                ],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "INSERT INTO conversations( \
                   id,thread_id,user_id,title,created_at,updated_at,harness_id, \
                   selected_model_id,adapter_version,transcript_protocol,state,title_source,purpose, \
                   creation_request_hash \
                 ) VALUES(?1,?2,?3,?4,?5,?5,?6,?7,?8,?9,'creating',?10,'personal',?11)",
                params![
                    binding.id,
                    binding.thread_id,
                    binding.user_id,
                    binding.title,
                    binding.now,
                    binding.harness_id,
                    binding.selected_model_id,
                    binding.adapter_version,
                    binding.transcript_protocol,
                    binding.title_source,
                    creation_request_hash(&binding, Some("personal"), None),
                ],
            )
            .map_err(db_error)?;
        if let Some(profile) = profile {
            transaction
                .execute(
                    "UPDATE conversations SET title=?1,title_source='user',bot_description=?2, \
                 bot_appearance=?3,bot_creation_hash=?4,state='idle' WHERE id=?5 AND user_id=?6",
                    params![
                        profile.title,
                        profile.description,
                        profile.appearance,
                        profile.fingerprint(),
                        binding.id,
                        binding.user_id
                    ],
                )
                .map_err(db_error)?;
        }
        let thread = select_personal(&transaction, binding.user_id, binding.thread_id)?
            .ok_or_else(|| "invalid Task scope".to_string())?;
        transaction.commit().map_err(db_error)?;
        Ok((thread, true))
    }
}

fn select_personal(
    connection: &rusqlite::Connection,
    user_id: &str,
    thread_id: &str,
) -> Result<Option<Thread>, String> {
    connection
        .query_row(
            &format!(
                "SELECT {THREAD_COLUMNS} FROM threads AS thread \
                 WHERE id=?1 AND user_id=?2 AND kind='task' AND state='active' \
                   AND deleted_at IS NULL AND {PERSONAL_TASK_THREAD_SQL}"
            ),
            params![thread_id, user_id],
            thread_from_row,
        )
        .optional()
        .map_err(db_error)
}

fn existing_creation(
    connection: &rusqlite::Connection,
    binding: &NewConversationBinding<'_>,
) -> Result<Option<Thread>, String> {
    let stored: Option<Option<String>> = connection
        .query_row(
            "SELECT creation_request_hash FROM conversations \
             WHERE id=?1 AND thread_id=?2 AND user_id=?3 AND purpose='personal'",
            params![binding.id, binding.thread_id, binding.user_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    match stored {
        None => Ok(None),
        Some(hash)
            if hash.as_deref()
                == Some(creation_request_hash(binding, Some("personal"), None).as_str()) =>
        {
            select_personal(connection, binding.user_id, binding.thread_id)
        }
        Some(_) => Err(CREATION_REQUEST_CONFLICT.to_string()),
    }
}
