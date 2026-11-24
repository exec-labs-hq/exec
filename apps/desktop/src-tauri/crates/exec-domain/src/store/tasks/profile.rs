//! One bounded setup profile shared by creation and later metadata edits.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::{appearance::valid_preset, PersonalIdentityError};
use crate::store::Store;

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
