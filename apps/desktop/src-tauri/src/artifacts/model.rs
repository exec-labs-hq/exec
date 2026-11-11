//! Typed shapes returned to the UI and to agent tools (camelCase on the wire).
//!
//! The matching TypeScript lives in `ui/platform/tauri/artifacts.ts`; `model_tests` pins the wire names.
use serde::Serialize;

use exec_domain::manifests::artifact::ArtifactKind;

use super::manifest::ArtifactVersionRecord;

/// Identity of one artifact, returned by create, rename, and publish.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ArtifactRef {
    pub(crate) artifact_id: String,
    pub(crate) slug: String,
    pub(crate) title: String,
    pub(crate) draft: bool,
    pub(crate) folder: String,
    pub(crate) updated_at: String,
}

/// One entry of an artifact listing. `missing` marks a folder whose manifest is unreadable.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ArtifactRow {
    pub(crate) artifact_id: Option<String>,
    pub(crate) slug: String,
    pub(crate) title: String,
    pub(crate) entry: Option<String>,
    pub(crate) current_version: u32,
    pub(crate) files: Vec<String>,
    pub(crate) folder: String,
    pub(crate) updated_at: Option<String>,
    pub(crate) draft: bool,
    pub(crate) missing: bool,
    /// Present on the wire only for an explanation, so existing artifacts serialize unchanged.
    #[serde(skip_serializing_if = "ArtifactKind::is_artifact")]
    pub(crate) kind: ArtifactKind,
}

/// Everything the tab needs to show an artifact. File bytes are never included: the page
/// loads them through `exec-page://` and the inspector reads one file on demand.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ArtifactOpenSnapshot {
    pub(crate) artifact_id: String,
    pub(crate) slug: String,
    pub(crate) title: String,
    pub(crate) draft: bool,
    pub(crate) folder: String,
    pub(crate) entry: Option<String>,
    pub(crate) current_version: u32,
    pub(crate) active_version_id: Option<String>,
    /// The immutable version the page must serve, or `None` to serve the live files.
    pub(crate) served_version_id: Option<String>,
    pub(crate) versions: Vec<ArtifactVersionRecord>,
    pub(crate) files: Vec<String>,
    pub(crate) updated_at: String,
    #[serde(skip_serializing_if = "ArtifactKind::is_artifact")]
    pub(crate) kind: ArtifactKind,
}

/// A file read for the inspector or an agent.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ArtifactFile {
    pub(crate) path: String,
    pub(crate) content: String,
}
