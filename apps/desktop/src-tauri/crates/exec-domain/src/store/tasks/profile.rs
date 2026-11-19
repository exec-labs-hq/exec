//! One bounded setup profile shared by creation and later metadata edits.
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::{appearance::valid_preset, PersonalIdentityError};
use crate::store::Store;

impl Store {
    /// A deliberate engine continuation inherits only its owned personal coordinator's profile.
    /// The legacy shared Task scope has no personal coordinator and therefore no profile.
    pub fn personal_profile_for_scope(
        &self,
        user: &str,
        scope: &str,
    ) -> Result<Option<PersonalBotProfile>, PersonalIdentityError> {
        let id = {
            let db = self
                .lock_connection()
                .map_err(|_| PersonalIdentityError::Failed)?;
            db.query_row(
                &format!(
                    "SELECT conversation.id FROM conversations AS conversation \
                 WHERE conversation.thread_id=?1 AND conversation.user_id=?2 \
                   AND conversation.purpose='personal' AND conversation.deleted_at IS NULL \
                   AND {} ORDER BY conversation.created_at,conversation.id LIMIT 1",
                    super::sql::VISIBLE_TASK_CONVERSATION_SQL
                ),
                params![scope, user],
                |row| row.get::<_, String>(0),
            )
            .optional()?
        };
        let Some(id) = id else {
            return Ok(None);
        };
        let identity = self.personal_identity(user, &id)?;
        Ok(Some(
            PersonalBotProfile {
                title: identity.title,
                description: identity.description,
                appearance: identity.appearance.preset,
            }
            .validated()?,
        ))
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct PersonalBotProfile {
    pub title: String,
    pub description: String,
    pub appearance: String,
}

impl PersonalBotProfile {
    pub fn validated(mut self) -> Result<Self, PersonalIdentityError> {
        if self.title.len() > 1024 || !valid_preset(&self.appearance) {
            return Err(PersonalIdentityError::InvalidInput);
        }
        self.title = Store::user_conversation_title(&self.title)
            .ok_or(PersonalIdentityError::InvalidInput)?;
        self.description = description(&self.description)?;
        Ok(self)
    }

    pub(super) fn fingerprint(&self) -> String {
        let mut hash = Sha256::new();
        for field in [&self.title, &self.description, &self.appearance] {
            hash.update((field.len() as u64).to_be_bytes());
            hash.update(field.as_bytes());
        }
        format!("{:x}", hash.finalize())
    }
}

pub(super) fn description(value: &str) -> Result<String, PersonalIdentityError> {
    if value.len() > 16000
        || value.chars().count() > 4000
        || value
            .chars()
            .any(|c| c.is_control() && c != '\n' && c != '\t' && c != '\r')
    {
        return Err(PersonalIdentityError::InvalidInput);
    }
    Ok(value.trim().to_owned())
}
