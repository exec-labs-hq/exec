use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

use super::super::Store;
use super::appearance::{effective_appearance, valid_preset, AppearancePatch};
use super::identity_types::{
    PersonalIdentity, PersonalIdentityError, PersonalIdentityPatch, PersonalIdentityResult,
};
use super::sql::VISIBLE_TASK_CONVERSATION_SQL;

type IdentityResult<T> = Result<T, PersonalIdentityError>;

impl Store {
    /// Resolve ownership and the current engine binding without opening or resuming a chat.
    pub fn personal_identity(&self, user: &str, id: &str) -> IdentityResult<PersonalIdentity> {
        validate_id(id)?;
        let db = self
            .lock_connection()
            .map_err(|_| PersonalIdentityError::Failed)?;
        select_identity(&db, user, id).map(|(identity, _)| identity)
    }

    /// Resolve ownership for UI presentation: archived owned bots stay `ok: false` (`read_only`)
    /// for Voice/editor admission while carrying read-only visual identity for their header.
    pub fn personal_identity_result(&self, user: &str, id: &str) -> PersonalIdentityResult {
        if let Err(code) = validate_id(id) {
            return code.into();
        }
        let Ok(db) = self.lock_connection() else {
            return PersonalIdentityError::Failed.into();
        };
        match select_identity_row(&db, user, id) {
            Ok((identity, _, archived_at, thread_state))
                if archived_at.is_some() || thread_state != "active" =>
            {
                PersonalIdentityResult {
                    ok: false,
                    identity: Some(identity),
                    code: Some(PersonalIdentityError::ReadOnly),
                }
            }
            Ok((identity, _, _, _)) => Ok(identity).into(),
            Err(code) => code.into(),
        }
    }

    /// Metadata changes are atomic and do not change activity ordering or the engine binding.
    pub fn update_personal_identity(
        &self,
        user: &str,
        id: &str,
        patch: PersonalIdentityPatch,
    ) -> IdentityResult<PersonalIdentity> {
        validate_id(id)?;
        let title = patch
            .title
            .as_deref()
            .map(|value| {
                if value.len() > 1_024 {
                    return Err(PersonalIdentityError::InvalidInput);
                }
                Store::user_conversation_title(value).ok_or(PersonalIdentityError::InvalidInput)
            })
            .transpose()?;
        let description = patch
            .description
            .as_deref()
            .map(super::profile::description)
            .transpose()?;
        if let AppearancePatch::Set(value) = &patch.appearance {
            if !valid_preset(value) {
                return Err(PersonalIdentityError::InvalidInput);
            }
        }
        let mut db = self
            .lock_connection()
            .map_err(|_| PersonalIdentityError::Failed)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (current, stored) = select_identity(&tx, user, id)?;
        let appearance = match patch.appearance {
            AppearancePatch::Unchanged => stored.clone(),
            AppearancePatch::Reset => None,
            AppearancePatch::Set(value) => Some(value),
        };
        let title_changed = title.as_ref().is_some_and(|value| value != &current.title);
        let description_changed = description
            .as_ref()
            .is_some_and(|value| value != &current.description);
        if title_changed || description_changed || appearance != stored {
            let title = title.filter(|_| title_changed);
            tx.execute(
                "UPDATE conversations SET title=COALESCE(?1,title), \
                   title_source=CASE WHEN ?1 IS NULL THEN title_source ELSE 'user' END, \
                   bot_appearance=?2,bot_description=COALESCE(?5,bot_description), \
                   entity_version=entity_version+1 WHERE id=?3 AND user_id=?4",
                params![title, appearance, id, user, description],
            )?;
        }
        let (updated, _) = select_identity(&tx, user, id)?;
        tx.commit()?;
        Ok(updated)
    }
}

pub(super) fn validate_id(id: &str) -> IdentityResult<()> {
    if id.is_empty() || id.len() > 128 || id.chars().any(char::is_control) {
        Err(PersonalIdentityError::InvalidInput)
    } else {
        Ok(())
    }
}

fn select_identity(
    db: &Connection,
    user: &str,
    id: &str,
) -> IdentityResult<(PersonalIdentity, Option<String>)> {
    let (identity, stored, archived_at, thread_state) = select_identity_row(db, user, id)?;
    if archived_at.is_some() || thread_state != "active" {
        return Err(PersonalIdentityError::ReadOnly);
    }
    Ok((identity, stored))
}

fn select_identity_row(
    db: &Connection,
    user: &str,
    id: &str,
) -> IdentityResult<(PersonalIdentity, Option<String>, Option<i64>, String)> {
    db.query_row(
        &format!("SELECT conversation.id,conversation.thread_id, \
                   CASE WHEN length(CAST(conversation.title AS BLOB))<=1024 THEN conversation.title ELSE NULL END, \
                   conversation.bot_appearance,conversation.harness_id,conversation.selected_model_id, \
                   conversation.bot_description,conversation.archived_at,thread.state \
                 FROM conversations AS conversation JOIN threads AS thread ON thread.id=conversation.thread_id \
                 WHERE conversation.id=?1 AND conversation.user_id=?2 AND thread.user_id=?2 \
                   AND conversation.purpose='personal' AND conversation.deleted_at IS NULL \
                   AND thread.kind='task' AND thread.deleted_at IS NULL AND {VISIBLE_TASK_CONVERSATION_SQL}"),
        params![id, user],
        |row| {
            Ok((
                identity_from_row(row)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<i64>>(7)?,
                row.get::<_, String>(8)?,
            ))
        },
    )
    .optional()?
    .ok_or(PersonalIdentityError::Unavailable)
}

pub(super) fn identity_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<PersonalIdentity> {
    let id: String = row.get(0)?;
    let stored: Option<String> = row.get(3)?;
    Ok(PersonalIdentity {
        appearance: effective_appearance(&id, stored.as_deref()),
        conversation_id: id,
        scope_id: row.get(1)?,
        title: row.get(2)?,
        description: row.get(6)?,
        harness_id: row.get(4)?,
        model_id: row.get(5)?,
    })
}
