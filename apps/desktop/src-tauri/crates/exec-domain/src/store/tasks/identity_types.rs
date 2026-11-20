use serde::{Deserialize, Serialize};

use super::appearance::{AppearancePatch, PersonalAppearance};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalIdentity {
    pub conversation_id: String,
    pub scope_id: String,
    pub title: String,
    pub description: String,
    pub appearance: PersonalAppearance,
    pub harness_id: String,
    pub model_id: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PersonalIdentityPatch {
    #[serde(default, deserialize_with = "optional_text")]
    pub title: Option<String>,
    #[serde(default, deserialize_with = "optional_text")]
    pub description: Option<String>,
    #[serde(default)]
    pub appearance: AppearancePatch,
}

fn optional_text<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    String::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PersonalIdentityError {
    Unavailable,
    ReadOnly,
    InvalidInput,
    Failed,
}

impl From<rusqlite::Error> for PersonalIdentityError {
    fn from(_: rusqlite::Error) -> Self {
        Self::Failed
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalIdentityResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub identity: Option<PersonalIdentity>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<PersonalIdentityError>,
}

impl From<Result<PersonalIdentity, PersonalIdentityError>> for PersonalIdentityResult {
    fn from(result: Result<PersonalIdentity, PersonalIdentityError>) -> Self {
        match result {
            Ok(identity) => Self {
                ok: true,
                identity: Some(identity),
                code: None,
            },
            Err(code) => Self {
                ok: false,
                identity: None,
                code: Some(code),
            },
        }
    }
}

impl From<PersonalIdentityError> for PersonalIdentityResult {
    fn from(code: PersonalIdentityError) -> Self {
        Err(code).into()
    }
}

#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PersonalNameMatch {
    Exact,
    #[default]
    Prefix,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalDestinationPage {
    pub items: Vec<PersonalIdentity>,
    pub next_cursor: Option<String>,
}
