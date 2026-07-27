//! Memory service for `execm`.
//!
//! This module owns the memory engine's application behavior: opening the
//! local store, searching/listing nodes, creating/updating/deleting memories,
//! invalidating caches after writes, and running extraction on its write
//! cadence. The stdio daemon is only the transport shell.
//!
//! Plain English: this is the memory engine's workbench. The daemon hands it a
//! typed request, and this service does the store/index/cache work without
//! knowing anything about stdin or stdout.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Instant;

use anyhow::{bail, Result};

use crate::cli::Args;
use crate::code_index::CodeIndex;
use crate::model::{now_ms, MemoryEdge, MemoryNode, NewMemoryEdge, NewMemoryNode};
use crate::protocol::{SearchFilters, SearchHitWire, StatsWire};
use crate::store::Store;
use crate::vault::{LocalKeyVault, PlaintextVault, Vault};

const EXTRACTION_INTERVAL: usize = 20;
const PINNED_TAG: &str = "pinned";

/// A partial node update for user-facing Memory CRUD.
#[derive(Debug, Clone, Default, serde::Deserialize)]
pub struct MemoryPatch {
    #[serde(default)]
    pub kind: Option<crate::model::MemoryKind>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub summary: Option<Option<String>>,
    #[serde(default)]
    pub source: Option<crate::model::MemorySource>,
    #[serde(default)]
    pub scope: Option<crate::model::MemoryScope>,
    #[serde(default)]
    pub entities: Option<Vec<String>>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub importance: Option<f64>,
    #[serde(default)]
    pub ttl: Option<Option<i64>>,
    #[serde(default)]
    pub refs: Option<Vec<String>>,
    #[serde(default)]
    pub provenance: Option<HashMap<String, String>>,
}

/// Result of a cached memory search.
pub struct SearchOutput {
    pub hits: Vec<SearchHitWire>,
    pub latency_ms: f64,
}

/// Result of a code index lookup.
pub struct CodeSearchOutput {
    pub refs: Vec<crate::protocol::CodeRefWire>,
    pub latency_ms: f64,
}

/// Paged list result for Hub memory management.
pub struct ListOutput {
    pub nodes: Vec<MemoryNode>,
    pub next_cursor: Option<String>,
}

/// The local memory engine state behind the stdio protocol.
pub struct MemoryService {
    store: Store,
    code_indexes: HashMap<String, CodeIndex>,
    prefetch_cache: crate::cache::PrefetchCache,
    query_cache: crate::cache::QueryCache,
    writes_since_extraction: usize,
}

impl MemoryService {
    /// Open the encrypted or plaintext local store and initialize hot caches.
    pub fn open(args: Args) -> Result<Self> {
        let vault: Arc<dyn Vault> = if args.dev_plaintext {
            Arc::new(PlaintextVault)
        } else {
            let key_path = crate::vault::default_key_path(&args.data_dir);
            match LocalKeyVault::open_or_create(&key_path) {
                Ok(v) => Arc::new(v),
                Err(e) => {
                    diag(&format!(
                        "vault init failed ({e}); falling back to plaintext dev mode"
                    ));
                    Arc::new(PlaintextVault)
                }
            }
        };

        diag(&format!(
            "encryption-at-rest: {}",
            if vault.enabled() {
                "on"
            } else {
                "off (dev-plaintext)"
            }
        ));

        Ok(Self {
            store: Store::open(&args.data_dir, vault)?,
            code_indexes: HashMap::new(),
            prefetch_cache: crate::cache::PrefetchCache::new(),
            query_cache: crate::cache::QueryCache::new(),
            writes_since_extraction: 0,
        })
    }

    /// Number of memory nodes currently loaded.
    pub fn len(&self) -> usize {
        self.store.len()
    }

    /// Search memory nodes using lexical/index matching plus graph expansion.
    pub fn search(
        &mut self,
        query: String,
        filters: Option<SearchFilters>,
        limit: Option<u32>,
    ) -> SearchOutput {
        let t0 = Instant::now();
        let cache_key = format!(
            "{}|{}|{}",
            query,
            serde_json::to_string(&filters).unwrap_or_default(),
            limit.unwrap_or(crate::index::MAX_HITS as u32),
        );
        let hits = if let Some(cached) = self.query_cache.get(&cache_key) {
            cached
        } else {
            let mut hits = crate::index::search(self.store.nodes(), &query, &filters, limit);
            if let Some(top) = hits.first().cloned() {
                for neighbor_id in crate::graph::expand(self.store.edges(), &top.id, 1) {
                    if hits.len() >= crate::index::MAX_HITS {
                        break;
                    }
                    if hits.iter().any(|h| h.id == neighbor_id) {
                        continue;
                    }
                    if let Some(n) = self.store.node(&neighbor_id) {
                        if crate::index::matches_filters(n, &filters) {
                            hits.push(crate::index::node_to_hit(n, 0.05));
                        }
                    }
                }
            }
            self.query_cache.put(cache_key, hits.clone());
            hits
        };
        SearchOutput {
            hits,
            latency_ms: t0.elapsed().as_secs_f64() * 1000.0,
        }
    }

    /// Return one full memory node by id.
    pub fn get(&self, id: &str) -> Option<MemoryNode> {
        self.store.node(id).cloned()
    }

    /// Return a bounded page of nodes for Hub management.
    pub fn list(
        &self,
        filters: Option<SearchFilters>,
        limit: Option<u32>,
        cursor: Option<String>,
    ) -> ListOutput {
        let limit = limit
            .unwrap_or(crate::index::MAX_HITS as u32)
            .clamp(1, crate::index::MAX_HITS as u32) as usize;
        let offset = cursor
            .as_deref()
            .and_then(|c| c.parse::<usize>().ok())
            .unwrap_or(0);
        let mut nodes: Vec<MemoryNode> = self
            .store
            .nodes()
            .filter(|n| crate::index::matches_filters(n, &filters))
            .cloned()
            .collect();
        nodes.sort_by(|a, b| {
            b.updated_at
                .cmp(&a.updated_at)
                .then_with(|| a.id.cmp(&b.id))
        });
        let total = nodes.len();
        let page: Vec<MemoryNode> = nodes.into_iter().skip(offset).take(limit).collect();
        let next = offset + page.len();
        ListOutput {
            nodes: page,
            next_cursor: (next < total).then(|| next.to_string()),
        }
    }

    /// Create one memory node and optional graph edges, returning the full node.
    pub fn create(&mut self, node: NewMemoryNode, edges: Vec<NewMemoryEdge>) -> Result<MemoryNode> {
        let id = uuid::Uuid::new_v4().to_string();
        let full = full_node(id, node);
        self.store.put_node(full.clone())?;
        for e in edges {
            self.store.put_edge(MemoryEdge {
                from: e.from.unwrap_or_else(|| full.id.clone()),
                to: e.to,
                relation: e.relation,
                weight: e.weight,
                created_at: full.created_at,
            })?;
        }
        self.after_write()?;
        Ok(full)
    }

    /// Legacy write path used by the turn memory queue.
    pub fn write(&mut self, node: NewMemoryNode, edges: Vec<NewMemoryEdge>) -> Result<()> {
        self.create(node, edges).map(|_| ())
    }

    /// Replace editable fields on one node and persist the replacement through the WAL.
    pub fn update(&mut self, id: &str, patch: MemoryPatch) -> Result<MemoryNode> {
        let mut node = self
            .store
            .node(id)
            .cloned()
            .ok_or_else(|| anyhow::anyhow!("memory node not found: {id}"))?;
        if let Some(kind) = patch.kind {
            node.kind = kind;
        }
        if let Some(text) = patch.text {
            node.text = text;
        }
        if let Some(summary) = patch.summary {
            node.summary = summary;
        }
        if let Some(source) = patch.source {
            node.source = source;
        }
        if let Some(scope) = patch.scope {
            node.scope = scope;
        }
        if let Some(entities) = patch.entities {
            node.entities = entities;
        }
        if let Some(tags) = patch.tags {
            node.tags = tags;
        }
        if let Some(importance) = patch.importance {
            node.importance = importance;
        }
        if let Some(ttl) = patch.ttl {
            node.ttl = ttl;
        }
        if let Some(refs) = patch.refs {
            node.refs = refs;
        }
        if let Some(provenance) = patch.provenance {
            node.provenance = provenance;
        }
        node.updated_at = now_ms();
        self.store.put_node(node.clone())?;
        self.after_write()?;
        Ok(node)
    }

    /// Delete one memory node and its edges.
    pub fn delete(&mut self, id: &str) -> Result<()> {
        self.store.forget(id)?;
        self.after_write()?;
        Ok(())
    }

    /// Set or clear the user-visible pinned marker.
    pub fn set_pinned(&mut self, id: &str, pinned: bool) -> Result<MemoryNode> {
        let mut node = self
            .store
            .node(id)
            .cloned()
            .ok_or_else(|| anyhow::anyhow!("memory node not found: {id}"))?;
        if pinned {
            if !node.tags.iter().any(|t| t == PINNED_TAG) {
                node.tags.push(PINNED_TAG.to_string());
            }
        } else {
            node.tags.retain(|t| t != PINNED_TAG);
        }
        node.updated_at = now_ms();
        self.store.put_node(node.clone())?;
        self.after_write()?;
        Ok(node)
    }

    /// Return bounded text for one memory ref.
    pub fn open_text(&self, id: &str, max_bytes: Option<u32>) -> String {
        let cap = max_bytes
            .unwrap_or(crate::model::MEMORY_OPEN_DEFAULT_MAX_BYTES)
            .min(crate::model::MEMORY_OPEN_HARD_MAX_BYTES) as usize;
        let text = self
            .store
            .node(id)
            .map(|n| n.text.clone())
            .unwrap_or_default();
        text.chars().take(cap).collect()
    }

    /// Search code refs from a previously built workspace index.
    pub fn code_search(
        &self,
        query: String,
        workspace_id: String,
        mode: Option<String>,
        limit: Option<u32>,
    ) -> CodeSearchOutput {
        let t0 = Instant::now();
        let refs = match self.code_indexes.get(&workspace_id) {
            Some(idx) => idx.search(&query, mode.as_deref().unwrap_or("hybrid"), limit),
            None => Vec::new(),
        };
        CodeSearchOutput {
            refs,
            latency_ms: t0.elapsed().as_secs_f64() * 1000.0,
        }
    }

    /// Build or replace a workspace code index.
    ///
    /// Returns `Ok(None)` when `cancel` was raised mid-walk: the previous index
    /// (if any) is left untouched rather than replaced by a partial one.
    pub fn index_workspace(
        &mut self,
        workspace_id: String,
        root: String,
        cancel: &crate::cancel::CancelToken,
    ) -> Result<Option<usize>> {
        let outcome =
            CodeIndex::build_cancellable(&workspace_id, std::path::Path::new(&root), cancel)
                .map_err(|e| anyhow::anyhow!("index failed: {e}"))?;
        match outcome {
            crate::code_index::IndexOutcome::Completed(index) => {
                let count = index.file_count();
                self.code_indexes.insert(workspace_id, index);
                Ok(Some(count))
            }
            crate::code_index::IndexOutcome::Cancelled => Ok(None),
        }
    }

    /// Resource counters for the Memory Hub.
    pub fn stats(&self) -> StatsWire {
        StatsWire {
            node_count: self.store.len(),
            edge_count: self.store.edges().len(),
            wal_bytes: self.store.wal_bytes(),
            snapshot_bytes: self.store.snapshot_bytes(),
            code_index_workspaces: self.code_indexes.len(),
            query_cache_entries: self.query_cache.len(),
            query_cache_hits: self.query_cache.hits,
            query_cache_misses: self.query_cache.misses,
        }
    }

    /// Export all nodes/edges, optionally for one user id.
    pub fn export(&self, user_id: Option<&str>) -> (Vec<MemoryNode>, Vec<MemoryEdge>, bool) {
        self.store.export(user_id)
    }

    /// Import nodes/edges from a previous export.
    pub fn import(&mut self, nodes: Vec<MemoryNode>, edges: Vec<MemoryEdge>) -> Result<usize> {
        let imported = self.store.import(nodes, edges)?;
        self.query_cache.invalidate_all();
        Ok(imported)
    }

    /// Return standing context hits for a scope.
    pub fn standing_context(&self, scope: &crate::model::MemoryScope) -> Vec<SearchHitWire> {
        crate::index::standing_context(self.store.nodes(), scope, crate::index::MAX_HITS)
    }

    /// Cache speculative hits for a partial transcript.
    pub fn prefetch(&mut self, partial: String, epoch: u64, scope: crate::model::MemoryScope) {
        let filters = SearchFilters {
            workspace_id: scope.workspace_id.clone(),
            session_id: scope.session_id.clone(),
            entities: None,
            tags: None,
            since: None,
            kinds: None,
        };
        let hits = crate::index::search(self.store.nodes(), &partial, &Some(filters), None);
        self.prefetch_cache.put(epoch, hits);
    }

    /// Consume and revalidate prefetched hits against the final transcript.
    pub fn consume_prefetch(
        &mut self,
        final_text: String,
        epoch: u64,
        scope: crate::model::MemoryScope,
    ) -> Vec<SearchHitWire> {
        let candidates = self.prefetch_cache.take(epoch);
        let final_tokens: Vec<String> = final_text
            .to_lowercase()
            .split(|c: char| !c.is_alphanumeric())
            .filter(|t| t.len() > 1)
            .map(|s| s.to_string())
            .collect();
        candidates
            .into_iter()
            .filter(|h| h.scope.user_id == scope.user_id)
            .filter(|h| {
                let lower = h.text.to_lowercase();
                final_tokens.iter().any(|t| lower.contains(t.as_str()))
            })
            .collect()
    }

    fn after_write(&mut self) -> Result<()> {
        self.query_cache.invalidate_all();
        self.writes_since_extraction += 1;
        if self.writes_since_extraction >= EXTRACTION_INTERVAL {
            self.store.extract()?;
            self.writes_since_extraction = 0;
        }
        Ok(())
    }
}

fn full_node(id: String, node: NewMemoryNode) -> MemoryNode {
    let now = now_ms();
    MemoryNode {
        id,
        kind: node.kind,
        text: node.text,
        summary: node.summary,
        embedding: node.embedding,
        created_at: now,
        updated_at: now,
        source: node.source,
        scope: node.scope,
        entities: node.entities,
        tags: node.tags,
        importance: node.importance,
        ttl: node.ttl,
        refs: node.refs,
        provenance: node.provenance,
    }
}

fn diag(msg: &str) {
    eprintln!("[execm] {msg}");
}

/// Validate that update/create text is not empty before user-facing calls use it.
#[allow(dead_code)]
fn require_text(text: &str) -> Result<()> {
    if text.trim().is_empty() {
        bail!("memory text cannot be empty");
    }
    Ok(())
}
