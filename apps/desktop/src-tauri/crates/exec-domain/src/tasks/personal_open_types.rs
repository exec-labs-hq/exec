//! Wire types for listing, opening and saving personal Task resources. Nothing here carries a
//! path that confers authority: `relative_path` is display text, and ids are only lookup keys.
use crate::fs::{ContentKind, FileMode};
use crate::store::orchestration::{PersonalResourceKind, PersonalResourceState};
use serde::{Deserialize, Serialize};

/// The exact worker report a declared file was listed under. Open and save revalidate it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub struct PersonalClaim {
    pub worker_id: String,
    pub generation: i64,
    pub report_revision: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PersonalAccess {
    Edit,
    ReadOnly,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalResourceItem {
    pub resource_id: String,
    pub kind: PersonalResourceKind,
    pub title: String,
    pub version: String,
    pub state: PersonalResourceState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub surface: Option<&'static str>,
    pub claim: Option<ClaimView>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaimView {
    pub worker_id: String,
    pub generation: i64,
    pub report_revision: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalResourceList {
    pub thread_id: String,
    pub access: PersonalAccess,
    /// The native scan hit a bound: more files may exist than can be listed.
    pub truncated: bool,
    /// Opaque; pass back as `cursor` for the next page.
    pub next_cursor: Option<String>,
    pub resources: Vec<PersonalResourceItem>,
}

/// What the viewer may start, by kind. Artifact and Canvas hosts authorize the Task thread again.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum PersonalAdmission {
    #[serde(rename_all = "camelCase")]
    Artifact {
        artifact_id: String,
        slug: String,
        draft: bool,
        version_id: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Canvas {
        project_id: String,
        slug: String,
        draft: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        surface: Option<&'static str>,
    },
    #[serde(rename_all = "camelCase")]
    File {
        name: String,
        relative_path: String,
        size: u64,
        modified_at: u64,
        language: String,
        content_kind: ContentKind,
        mode: FileMode,
        content: Option<String>,
        /// SHA-256 of `content`; the save proof together with `modified_at`.
        sha256: Option<String>,
        read_only: bool,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalResourceOpened {
    pub thread_id: String,
    pub access: PersonalAccess,
    #[serde(flatten)]
    pub item: PersonalResourceItem,
    pub admission: PersonalAdmission,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalResourceSaved {
    pub resource_id: String,
    pub version: String,
    pub modified_at: u64,
    pub size: u64,
    pub sha256: String,
}
