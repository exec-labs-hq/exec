use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const MAX_LABEL_BYTES: usize = 512;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SafeTarget {
    File {
        path: String,
    },
    Url {
        url: String,
    },
    Source {
        path: String,
        line: u32,
        column: Option<u32>,
    },
    Unavailable,
}

#[derive(Debug, Clone)]
pub enum ContentBlockStorage<'a> {
    InlineText(&'a str),
    InlineJson(&'a str),
    PendingArtifact(&'a str),
    Artifact(&'a str),
    Reference(SafeTarget),
}

#[derive(Debug, Clone)]
pub struct ContentBlockMutation<'a> {
    pub id: &'a str,
    pub user_id: &'a str,
    pub conversation_item_id: &'a str,
    pub block_key: &'a str,
    pub ordinal: i64,
    pub content_model_version: i64,
    pub semantic_type: &'a str,
    pub relation: Option<&'a str>,
    pub label: Option<&'a str>,
    pub media_type: Option<&'a str>,
    pub revision: i64,
    pub storage: ContentBlockStorage<'a>,
    pub metadata_json: Option<&'a str>,
    pub complete: bool,
    pub now: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlockUpsertResult {
    Inserted,
    Updated,
    Duplicate,
    Stale,
    ConflictKeptCurrent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LedgerContentBlockStorage {
    InlineText {
        text: String,
    },
    InlineJson {
        value: Value,
    },
    Artifact {
        #[serde(rename = "artifactId")]
        artifact_id: String,
    },
    Reference {
        target: SafeTarget,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LedgerContentBlock {
    pub id: String,
    pub block_key: String,
    pub ordinal: i64,
    pub content_model_version: i64,
    pub semantic_type: String,
    pub relation: Option<String>,
    pub label: Option<String>,
    pub media_type: Option<String>,
    pub revision: i64,
    pub storage: LedgerContentBlockStorage,
    pub metadata: Option<Value>,
    pub complete: bool,
    pub content_sha256: Option<String>,
    pub byte_count: Option<i64>,
}

#[derive(Debug)]
pub struct PreparedBlock {
    pub storage_kind: &'static str,
    pub inline_text: Option<String>,
    pub inline_json: Option<String>,
    pub reference_json: Option<String>,
    pub artifact_id: Option<String>,
    pub pending_artifact_stream_key: Option<String>,
    pub metadata_json: Option<String>,
    pub content_sha256: Option<String>,
    pub byte_count: Option<i64>,
}

#[derive(Debug)]
pub struct ExistingBlock {
    pub id: String,
    pub ordinal: i64,
    pub revision: i64,
    pub content_model_version: i64,
    pub semantic_type: String,
    pub relation: Option<String>,
    pub label: Option<String>,
    pub media_type: Option<String>,
    pub storage_kind: String,
    pub inline_text: Option<String>,
    pub inline_json: Option<String>,
    pub reference_json: Option<String>,
    pub artifact_id: Option<String>,
    pub pending_artifact_stream_key: Option<String>,
    pub metadata_json: Option<String>,
    pub complete: bool,
    pub content_sha256: Option<String>,
    pub byte_count: Option<i64>,
}
