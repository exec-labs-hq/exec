//! execm stdio NDJSON protocol v1 — mirrors the shapes sketched in
//! `planning/technical-prds/2026-07-10-local-memory-engine.md` ("execm
//! Protocol") and the TS side in `packages/core/src/memory/execmClient.ts`.
//! One JSON object per line; every request carries an `id` echoed on the
//! response so the TS client can match replies out of order-independent I/O.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

use crate::model::{MemoryKind, MemoryScope, NewMemoryEdge, NewMemoryNode};

pub const PROTOCOL_VERSION: u32 = 1;

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "t")]
pub enum Request {
    #[serde(rename = "hello")]
    Hello { v: u32 },
    #[serde(rename = "search")]
    Search {
        id: String,
        query: String,
        #[serde(default)]
        filters: Option<SearchFilters>,
        #[serde(default)]
        limit: Option<u32>,
    },
    #[serde(rename = "open")]
    Open {
        id: String,
        #[serde(rename = "ref")]
        r#ref: String,
        #[serde(rename = "maxBytes", default)]
        max_bytes: Option<u32>,
    },
    #[serde(rename = "get")]
    Get { id: String, target: String },
    #[serde(rename = "list")]
    List {
        id: String,
        #[serde(default)]
        filters: Option<SearchFilters>,
        #[serde(default)]
        limit: Option<u32>,
        #[serde(default)]
        cursor: Option<String>,
    },
    #[serde(rename = "code_search")]
    CodeSearch {
        id: String,
        query: String,
        #[serde(rename = "workspaceId")]
        workspace_id: String,
        #[serde(default)]
        mode: Option<String>,
        #[serde(default)]
        limit: Option<u32>,
    },
    #[serde(rename = "write")]
    Write {
        id: String,
        node: NewMemoryNode,
        #[serde(default)]
        edges: Vec<NewMemoryEdge>,
    },
    #[serde(rename = "create")]
    Create {
        id: String,
        node: NewMemoryNode,
        #[serde(default)]
        edges: Vec<NewMemoryEdge>,
    },
    #[serde(rename = "update")]
    Update {
        id: String,
        target: String,
        patch: crate::service::MemoryPatch,
    },
    #[serde(rename = "delete")]
    Delete { id: String, target: String },
    #[serde(rename = "pin")]
    Pin {
        id: String,
        target: String,
        pinned: bool,
    },
    #[serde(rename = "forget")]
    Forget { id: String, target: String },
    #[serde(rename = "standing_context")]
    StandingContext { id: String, scope: MemoryScope },
    #[serde(rename = "prefetch")]
    Prefetch {
        id: String,
        partial: String,
        epoch: u64,
        scope: MemoryScope,
    },
    #[serde(rename = "consume_prefetch")]
    ConsumePrefetch {
        id: String,
        #[serde(rename = "finalText")]
        final_text: String,
        epoch: u64,
        scope: MemoryScope,
    },
    #[serde(rename = "index_workspace")]
    IndexWorkspace {
        id: String,
        #[serde(rename = "workspaceId")]
        workspace_id: String,
        root: String,
    },
    #[serde(rename = "stats")]
    Stats { id: String },
    #[serde(rename = "export")]
    Export {
        id: String,
        #[serde(rename = "userId", default)]
        user_id: Option<String>,
    },
    #[serde(rename = "import")]
    Import {
        id: String,
        nodes: Vec<crate::model::MemoryNode>,
        #[serde(default)]
        edges: Vec<crate::model::MemoryEdge>,
    },
    #[serde(rename = "cancel")]
    Cancel { target: String },
    #[serde(rename = "shutdown")]
    Shutdown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchFilters {
    #[serde(rename = "workspaceId", default)]
    pub workspace_id: Option<String>,
    #[serde(rename = "sessionId", default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub entities: Option<Vec<String>>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub since: Option<i64>,
    #[serde(default)]
    pub kinds: Option<Vec<MemoryKind>>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SearchHitWire {
    pub id: String,
    pub kind: MemoryKind,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    pub score: f64,
    pub source: crate::model::MemorySource,
    pub scope: MemoryScope,
    pub entities: Vec<String>,
    pub tags: Vec<String>,
    pub refs: Vec<String>,
    pub provenance: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CodeRefWire {
    pub id: String,
    #[serde(rename = "workspaceId")]
    pub workspace_id: String,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    #[serde(rename = "endLine", skip_serializing_if = "Option::is_none")]
    pub end_line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub symbol: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    pub snippet: String,
    pub score: f64,
    #[serde(rename = "indexFreshness")]
    pub index_freshness: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "t")]
pub enum Response {
    #[serde(rename = "ready")]
    Ready { v: u32 },
    #[serde(rename = "result")]
    Result {
        id: String,
        hits: Vec<SearchHitWire>,
        #[serde(rename = "latencyMs")]
        latency_ms: f64,
    },
    #[serde(rename = "open_result")]
    OpenResult { id: String, text: String },
    #[serde(rename = "get_result")]
    GetResult {
        id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        node: Option<crate::model::MemoryNode>,
    },
    #[serde(rename = "list_result")]
    ListResult {
        id: String,
        nodes: Vec<crate::model::MemoryNode>,
        #[serde(rename = "nextCursor", skip_serializing_if = "Option::is_none")]
        next_cursor: Option<String>,
    },
    #[serde(rename = "code_result")]
    CodeResult {
        id: String,
        refs: Vec<CodeRefWire>,
        #[serde(rename = "latencyMs")]
        latency_ms: f64,
    },
    #[serde(rename = "ack")]
    Ack { id: String },
    #[serde(rename = "node_result")]
    NodeResult {
        id: String,
        node: crate::model::MemoryNode,
    },
    #[serde(rename = "index_ack")]
    IndexAck { id: String, indexed: usize },
    #[serde(rename = "stats_result")]
    StatsResult { id: String, stats: StatsWire },
    #[serde(rename = "export_result")]
    ExportResult {
        id: String,
        nodes: Vec<crate::model::MemoryNode>,
        edges: Vec<crate::model::MemoryEdge>,
        truncated: bool,
    },
    #[serde(rename = "import_result")]
    ImportResult { id: String, imported: usize },
    #[serde(rename = "progress")]
    Progress { id: String, phase: String },
    #[serde(rename = "error")]
    Error { id: String, message: String },
}

#[derive(Debug, Clone, Serialize)]
pub struct StatsWire {
    #[serde(rename = "nodeCount")]
    pub node_count: usize,
    #[serde(rename = "edgeCount")]
    pub edge_count: usize,
    #[serde(rename = "walBytes")]
    pub wal_bytes: u64,
    #[serde(rename = "snapshotBytes")]
    pub snapshot_bytes: u64,
    #[serde(rename = "codeIndexWorkspaces")]
    pub code_index_workspaces: usize,
    #[serde(rename = "queryCacheEntries")]
    pub query_cache_entries: usize,
    #[serde(rename = "queryCacheHits")]
    pub query_cache_hits: u64,
    #[serde(rename = "queryCacheMisses")]
    pub query_cache_misses: u64,
}

pub fn parse_line(line: &str) -> anyhow::Result<Request> {
    Ok(serde_json::from_str(line)?)
}

pub fn encode(resp: &Response) -> String {
    // Serialization of our own well-formed structs cannot fail in practice;
    // degrade to an empty line rather than panic if it somehow does.
    serde_json::to_string(resp).unwrap_or_default()
}
