//! Metadata filter + lexical (BM25-lite) index + hybrid rank fusion (feature
//! spec T8/T11, technical PRD "Retrieval Design"). No external search crate:
//! the corpus size execm targets (one user's local memory) is small enough
//! that a bounded full scan with a real scoring function hits the latency
//! budget without extra build-time dependencies (tantivy/etc were considered
//! and deferred — see the feature spec's Open Questions).

use std::collections::HashMap;

use crate::model::{MemoryKind, MemoryNode, MemoryScope};
use crate::protocol::{SearchFilters, SearchHitWire};
use crate::vector;

pub const MAX_HITS: usize = 8;
pub const MAX_HIT_TEXT: usize = 800;

fn clamp_text(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        s.chars().take(max).collect()
    }
}

fn tokenize(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| t.len() > 1)
        .map(|t| t.to_string())
        .collect()
}

/// TF-based lexical score against a query's tokens — not real BM25 (no IDF
/// corpus stats maintained yet), but monotonic in term overlap/frequency,
/// which is enough to separate "matches" from "doesn't" for local recall.
fn lexical_score(text: &str, query_tokens: &[String]) -> f64 {
    if query_tokens.is_empty() {
        return 0.0;
    }
    let mut tf: HashMap<String, u32> = HashMap::new();
    for t in tokenize(text) {
        *tf.entry(t).or_insert(0) += 1;
    }
    let mut score = 0.0;
    for qt in query_tokens {
        if let Some(count) = tf.get(qt) {
            score += 1.0 + (*count as f64).ln();
        }
    }
    // Exact substring bonus rewards near-verbatim recall (e.g. names/IDs).
    if !query_tokens.is_empty() {
        let joined = query_tokens.join(" ");
        if text.to_lowercase().contains(&joined) {
            score += 2.0;
        }
    }
    score
}

pub fn matches_filters(node: &MemoryNode, filters: &Option<SearchFilters>) -> bool {
    let Some(f) = filters else { return true };
    if let Some(ws) = &f.workspace_id {
        if node.scope.workspace_id.as_deref() != Some(ws.as_str()) {
            return false;
        }
    }
    if let Some(sess) = &f.session_id {
        if node.scope.session_id.as_deref() != Some(sess.as_str()) {
            return false;
        }
    }
    if let Some(entities) = &f.entities {
        if !entities.is_empty() && !entities.iter().any(|e| node.entities.contains(e)) {
            return false;
        }
    }
    if let Some(tags) = &f.tags {
        if !tags.is_empty() && !tags.iter().any(|t| node.tags.contains(t)) {
            return false;
        }
    }
    if let Some(since) = f.since {
        if node.updated_at < since {
            return false;
        }
    }
    if let Some(kinds) = &f.kinds {
        if !kinds.is_empty() && !kinds.contains(&node.kind) {
            return false;
        }
    }
    true
}

pub fn node_to_hit(node: &MemoryNode, score: f64) -> SearchHitWire {
    SearchHitWire {
        id: node.id.clone(),
        kind: node.kind,
        text: clamp_text(&node.text, MAX_HIT_TEXT),
        summary: node.summary.clone(),
        score,
        source: node.source.clone(),
        scope: node.scope.clone(),
        entities: node.entities.clone(),
        tags: node.tags.clone(),
        refs: node.refs.clone(),
        provenance: node.provenance.clone(),
    }
}

/// Hybrid search: metadata filter first, then fuse lexical + vector +
/// importance/recency into one score, sorted desc and capped to `limit`
/// (hard-capped at `MAX_HITS`).
pub fn search<'a>(
    nodes: impl Iterator<Item = &'a MemoryNode>,
    query: &str,
    filters: &Option<SearchFilters>,
    limit: Option<u32>,
) -> Vec<SearchHitWire> {
    let query_tokens = tokenize(query);
    let query_vec = vector::embed(query);
    let mut scored: Vec<(f64, &MemoryNode)> = nodes
        .filter(|n| matches_filters(n, filters))
        .map(|n| {
            let lex = lexical_score(&n.text, &query_tokens);
            let vec_score = match &n.embedding {
                Some(e) => vector::cosine(e, &query_vec) as f64,
                None => vector::cosine(&vector::embed(&n.text), &query_vec) as f64,
            };
            // Rank fusion: lexical is the primary signal (exact recall matters
            // most for a voice agent), vector search and importance are
            // secondary/tertiary tie-breakers.
            let fused = lex * 1.0 + vec_score * 0.5 + n.importance * 0.1;
            (fused, n)
        })
        .filter(|(score, _)| *score > 0.0)
        .collect();
    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    let cap = (limit.unwrap_or(MAX_HITS as u32) as usize).min(MAX_HITS);
    scored
        .into_iter()
        .take(cap)
        .map(|(score, n)| node_to_hit(n, score))
        .collect()
}

/// Standing context: the compact, always-available slice of a scope's
/// `standing_context` nodes, most-important first (technical PRD
/// "Progressive Disclosure" — this is what `ContextBuilder` reads before ever
/// calling `memory.search`).
pub fn standing_context<'a>(
    nodes: impl Iterator<Item = &'a MemoryNode>,
    scope: &MemoryScope,
    limit: usize,
) -> Vec<SearchHitWire> {
    let mut matches: Vec<&MemoryNode> = nodes
        .filter(|n| n.kind == MemoryKind::StandingContext)
        .filter(|n| n.scope.user_id == scope.user_id)
        .filter(|n| {
            scope
                .workspace_id
                .as_ref()
                .map(|ws| n.scope.workspace_id.as_deref() == Some(ws.as_str()))
                .unwrap_or(true)
        })
        .collect();
    matches.sort_by(|a, b| {
        b.importance
            .partial_cmp(&a.importance)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    matches
        .into_iter()
        .take(limit.min(MAX_HITS))
        .map(|n| node_to_hit(n, n.importance))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{now_ms, MemoryScopeKind, MemorySource, MemorySourceKind};

    fn node(id: &str, text: &str, kind: MemoryKind) -> MemoryNode {
        MemoryNode {
            id: id.into(),
            kind,
            text: text.into(),
            summary: None,
            embedding: None,
            created_at: now_ms(),
            updated_at: now_ms(),
            source: MemorySource {
                kind: MemorySourceKind::User,
                id: None,
            },
            scope: MemoryScope {
                kind: MemoryScopeKind::User,
                user_id: "u1".into(),
                workspace_id: None,
                session_id: None,
            },
            entities: vec![],
            tags: vec![],
            importance: 0.5,
            ttl: None,
            refs: vec![],
            provenance: HashMap::new(),
        }
    }

    #[test]
    fn search_ranks_exact_term_matches_above_unrelated() {
        let a = node(
            "a",
            "Sam discussed payment retry policy in Monday's meeting",
            MemoryKind::Fact,
        );
        let b = node(
            "b",
            "the weather forecast for tomorrow is sunny",
            MemoryKind::Fact,
        );
        let nodes = [a, b];
        let hits = search(nodes.iter(), "payment retry policy", &None, None);
        assert!(!hits.is_empty());
        assert_eq!(hits[0].id, "a");
    }

    #[test]
    fn search_respects_workspace_filter() {
        let mut a = node("a", "auth uses clerk", MemoryKind::Fact);
        a.scope.workspace_id = Some("ws1".into());
        let mut b = node("b", "auth uses clerk too", MemoryKind::Fact);
        b.scope.workspace_id = Some("ws2".into());
        let nodes = [a, b];
        let filters = Some(SearchFilters {
            workspace_id: Some("ws1".into()),
            session_id: None,
            entities: None,
            tags: None,
            since: None,
            kinds: None,
        });
        let hits = search(nodes.iter(), "auth clerk", &filters, None);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, "a");
    }

    #[test]
    fn search_caps_at_max_hits() {
        let nodes: Vec<MemoryNode> = (0..20)
            .map(|i| {
                node(
                    &format!("n{i}"),
                    "exec voice agent memory engine",
                    MemoryKind::Fact,
                )
            })
            .collect();
        let hits = search(nodes.iter(), "exec memory", &None, Some(50));
        assert_eq!(hits.len(), MAX_HITS);
    }

    #[test]
    fn standing_context_prefers_higher_importance() {
        let mut low = node("low", "workspace uses tauri", MemoryKind::StandingContext);
        low.importance = 0.2;
        let mut high = node(
            "high",
            "workspace is a voice agent",
            MemoryKind::StandingContext,
        );
        high.importance = 0.9;
        let nodes = [low, high];
        let scope = MemoryScope {
            kind: MemoryScopeKind::User,
            user_id: "u1".into(),
            workspace_id: None,
            session_id: None,
        };
        let hits = standing_context(nodes.iter(), &scope, 8);
        assert_eq!(hits[0].id, "high");
    }
}
