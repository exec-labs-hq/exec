//! Layered extraction pipeline (feature spec T9 "Add layered extraction
//! pipeline" / technical PRD "Layered Write Path"): trace records get
//! promoted into fact notes, fact notes cluster into episode summaries, and
//! stable/recurring facts refresh a per-entity standing-context node.
//!
//! Entirely deterministic and rule-based on purpose \u2014 no LLM call, so this
//! can run inline in `Store::compact()`'s existing background/idle-window
//! moment (feature spec: "deep extraction, summarization... run in
//! background") without violating "no LLM call before Kernel.runTurn" (AC2)
//! or adding network dependence to a local-first store. A smarter
//! summarizer can replace the rule-based heuristics later without changing
//! the shape of what gets written (`MemoryNode`/`MemoryEdge`).
//!
//! Bounded: only a capped number of not-yet-extracted trace nodes are
//! considered per pass (`MAX_BATCH`), so a burst of turns cannot make one
//! compaction pass unbounded.

use std::collections::HashMap;

use crate::model::{now_ms, MemoryEdge, MemoryKind, MemoryNode, MemorySource, MemorySourceKind};
use crate::store::Store;
use anyhow::Result;

const MAX_BATCH: usize = 500;
/// Lines containing any of these (case-insensitive) are promoted from a trace
/// record into a standalone fact note \u2014 a cheap, explicit-enough signal for
/// "this looks like a stable fact/decision" without an LLM call.
const FACT_KEYWORDS: &[&str] = &[
    "prefers",
    "policy",
    "decided",
    "always",
    "never",
    "should not",
    "must not",
    "uses ",
    "is risky",
    "was debated",
    "agreed",
];
/// Facts sharing an entity/tag cluster into one episode once this many exist.
const EPISODE_CLUSTER_SIZE: usize = 3;
/// An entity needs this many independent facts before it earns a standing-
/// context node (keeps standing context to genuinely recurring things).
const STANDING_CONTEXT_THRESHOLD: usize = 3;

const PROV_EXTRACTED: &str = "extracted";
const PROV_EPISODE_ID: &str = "episodeId";

/// Run one bounded extraction pass. Safe to call on every `compact()`; a
/// pass with nothing new to do is a no-op.
pub fn run(store: &mut Store) -> Result<()> {
    extract_facts_from_traces(store)?;
    cluster_facts_into_episodes(store)?;
    refresh_standing_context(store)
}

fn extract_facts_from_traces(store: &mut Store) -> Result<()> {
    let traces: Vec<MemoryNode> = store
        .nodes()
        .filter(|n| n.kind == MemoryKind::Trace)
        .filter(|n| !n.provenance.contains_key(PROV_EXTRACTED))
        .take(MAX_BATCH)
        .cloned()
        .collect();
    if traces.is_empty() {
        return Ok(());
    }

    for trace in traces {
        let mut extracted_any = false;
        for line in trace.text.lines() {
            let lower = line.to_lowercase();
            if !FACT_KEYWORDS.iter().any(|k| lower.contains(k)) {
                continue;
            }
            let fact_text = line.trim();
            if fact_text.is_empty() {
                continue;
            }
            extracted_any = true;
            let now = now_ms();
            let fact = MemoryNode {
                id: uuid::Uuid::new_v4().to_string(),
                kind: MemoryKind::Fact,
                text: fact_text.to_string(),
                summary: None,
                embedding: None,
                created_at: now,
                updated_at: now,
                source: trace.source.clone(),
                scope: trace.scope.clone(),
                entities: trace.entities.clone(),
                tags: trace.tags.clone(),
                importance: (trace.importance * 1.2).min(1.0),
                ttl: None,
                refs: vec![trace.id.clone()],
                provenance: HashMap::from([("extractedFrom".to_string(), trace.id.clone())]),
            };
            let fact_id = fact.id.clone();
            store.put_node(fact)?;
            store.put_edge(MemoryEdge {
                from: fact_id,
                to: trace.id.clone(),
                relation: "derived_from".to_string(),
                weight: 1.0,
                created_at: now,
            })?;
        }
        // Mark the trace processed either way \u2014 a trace that never matches a
        // fact keyword should not be re-scanned every pass forever.
        let mut updated = trace.clone();
        updated.provenance.insert(
            PROV_EXTRACTED.to_string(),
            if extracted_any { "1" } else { "0" }.to_string(),
        );
        updated.updated_at = now_ms();
        store.put_node(updated)?;
    }
    Ok(())
}

fn cluster_facts_into_episodes(store: &mut Store) -> Result<()> {
    let ungrouped: Vec<MemoryNode> = store
        .nodes()
        .filter(|n| n.kind == MemoryKind::Fact)
        .filter(|n| !n.provenance.contains_key(PROV_EPISODE_ID))
        .cloned()
        .collect();
    if ungrouped.is_empty() {
        return Ok(());
    }

    // Group by (scope session/workspace, primary entity) \u2014 the cheapest
    // stable clustering key available without real topic modeling.
    let mut groups: HashMap<(String, String), Vec<MemoryNode>> = HashMap::new();
    for fact in ungrouped {
        let scope_key = fact
            .scope
            .session_id
            .clone()
            .or_else(|| fact.scope.workspace_id.clone())
            .unwrap_or_else(|| fact.scope.user_id.clone());
        let entity_key = fact.entities.first().cloned().unwrap_or_default();
        groups
            .entry((scope_key, entity_key))
            .or_default()
            .push(fact);
    }

    for ((_, _), mut facts) in groups {
        if facts.len() < EPISODE_CLUSTER_SIZE {
            continue;
        }
        facts.sort_by_key(|f| f.created_at);
        let now = now_ms();
        let mut lines: Vec<String> = Vec::new();
        let mut entities: Vec<String> = Vec::new();
        let mut refs: Vec<String> = Vec::new();
        let mut importance_sum = 0.0;
        for f in &facts {
            lines.push(format!("- {}", f.text));
            for e in &f.entities {
                if !entities.contains(e) {
                    entities.push(e.clone());
                }
            }
            refs.push(f.id.clone());
            importance_sum += f.importance;
        }
        let episode = MemoryNode {
            id: uuid::Uuid::new_v4().to_string(),
            kind: MemoryKind::Episode,
            text: lines.join("\n"),
            summary: Some(format!("{} related facts", facts.len())),
            embedding: None,
            created_at: now,
            updated_at: now,
            source: MemorySource {
                kind: MemorySourceKind::Agent,
                id: None,
            },
            scope: facts[0].scope.clone(),
            entities,
            tags: vec!["episode".to_string()],
            importance: (importance_sum / facts.len() as f64).min(1.0),
            ttl: None,
            refs: refs.clone(),
            provenance: HashMap::new(),
        };
        let episode_id = episode.id.clone();
        store.put_node(episode)?;
        for mut f in facts {
            f.provenance
                .insert(PROV_EPISODE_ID.to_string(), episode_id.clone());
            let fact_id = f.id.clone();
            store.put_node(f)?;
            store.put_edge(MemoryEdge {
                from: episode_id.clone(),
                to: fact_id,
                relation: "summarizes".to_string(),
                weight: 1.0,
                created_at: now,
            })?;
        }
    }
    Ok(())
}

/// Upsert one `standing_context` node per (user, entity) once enough
/// independent facts mention that entity. Deterministic id (not a random
/// uuid) so re-running this is idempotent \u2014 the same entity always refreshes
/// the same node instead of duplicating it.
fn refresh_standing_context(store: &mut Store) -> Result<()> {
    let facts: Vec<MemoryNode> = store
        .nodes()
        .filter(|n| n.kind == MemoryKind::Fact || n.kind == MemoryKind::Episode)
        .cloned()
        .collect();
    if facts.is_empty() {
        return Ok(());
    }

    let mut by_entity: HashMap<(String, String), Vec<MemoryNode>> = HashMap::new();
    for f in facts {
        for entity in &f.entities {
            by_entity
                .entry((f.scope.user_id.clone(), entity.clone()))
                .or_default()
                .push(f.clone());
        }
    }

    for ((user_id, entity), mut items) in by_entity {
        if items.len() < STANDING_CONTEXT_THRESHOLD {
            continue;
        }
        items.sort_by_key(|f| std::cmp::Reverse(f.updated_at));
        let now = now_ms();
        let refs: Vec<String> = items.iter().map(|f| f.id.clone()).collect();
        let representative = &items[0];
        let node = MemoryNode {
            id: format!("standing:{user_id}:{}", entity.to_lowercase()),
            kind: MemoryKind::StandingContext,
            text: format!("Recurring context about {entity}: {}", representative.text),
            summary: None,
            embedding: None,
            created_at: now,
            updated_at: now,
            source: MemorySource {
                kind: MemorySourceKind::Agent,
                id: None,
            },
            scope: crate::model::MemoryScope {
                kind: crate::model::MemoryScopeKind::User,
                user_id: user_id.clone(),
                workspace_id: representative.scope.workspace_id.clone(),
                session_id: None,
            },
            entities: vec![entity.clone()],
            tags: vec!["standing".to_string()],
            importance: 0.9,
            ttl: None,
            refs,
            provenance: HashMap::new(),
        };
        store.put_node(node)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{MemoryScope, MemoryScopeKind, MemorySource, MemorySourceKind};
    use crate::vault::PlaintextVault;
    use std::sync::Arc;
    use tempfile::tempdir;

    fn trace(id: &str, text: &str, entities: &[&str]) -> MemoryNode {
        MemoryNode {
            id: id.into(),
            kind: MemoryKind::Trace,
            text: text.into(),
            summary: None,
            embedding: None,
            created_at: now_ms(),
            updated_at: now_ms(),
            source: MemorySource {
                kind: MemorySourceKind::Agent,
                id: None,
            },
            scope: MemoryScope {
                kind: MemoryScopeKind::Session,
                user_id: "u1".into(),
                workspace_id: Some("ws1".into()),
                session_id: Some("s1".into()),
            },
            entities: entities.iter().map(|s| s.to_string()).collect(),
            tags: vec![],
            importance: 0.2,
            ttl: None,
            refs: vec![],
            provenance: HashMap::new(),
        }
    }

    fn open_store(dir: &std::path::Path) -> Store {
        Store::open(dir, Arc::new(PlaintextVault)).unwrap()
    }

    #[test]
    fn promotes_keyword_lines_into_fact_notes_and_marks_trace_extracted() {
        let dir = tempdir().unwrap();
        let mut store = open_store(dir.path());
        store
            .put_node(trace(
                "t1",
                "User: what do you know about this?\nVox: Sam said the payment retry policy is risky",
                &["Sam"],
            ))
            .unwrap();

        run(&mut store).unwrap();

        let facts: Vec<&MemoryNode> = store
            .nodes()
            .filter(|n| n.kind == MemoryKind::Fact)
            .collect();
        assert_eq!(facts.len(), 1);
        assert!(facts[0].text.contains("payment retry policy"));

        let trace_node = store.node("t1").unwrap();
        assert_eq!(
            trace_node.provenance.get("extracted").map(String::as_str),
            Some("1")
        );

        // Second pass must not re-extract the same trace.
        run(&mut store).unwrap();
        let facts2: Vec<&MemoryNode> = store
            .nodes()
            .filter(|n| n.kind == MemoryKind::Fact)
            .collect();
        assert_eq!(facts2.len(), 1);
    }

    #[test]
    fn traces_without_fact_keywords_are_marked_extracted_but_produce_no_fact() {
        let dir = tempdir().unwrap();
        let mut store = open_store(dir.path());
        store
            .put_node(trace("t1", "User: hello\nVox: hi there", &[]))
            .unwrap();
        run(&mut store).unwrap();
        assert_eq!(
            store.nodes().filter(|n| n.kind == MemoryKind::Fact).count(),
            0
        );
        assert_eq!(
            store
                .node("t1")
                .unwrap()
                .provenance
                .get("extracted")
                .map(String::as_str),
            Some("0")
        );
    }

    #[test]
    fn clusters_enough_same_entity_facts_into_one_episode() {
        let dir = tempdir().unwrap();
        let mut store = open_store(dir.path());
        for i in 0..3 {
            store
                .put_node(trace(
                    &format!("t{i}"),
                    &format!("Exec: Sam said the retry policy point {i} was debated"),
                    &["Sam"],
                ))
                .unwrap();
        }
        run(&mut store).unwrap();
        let episodes: Vec<&MemoryNode> = store
            .nodes()
            .filter(|n| n.kind == MemoryKind::Episode)
            .collect();
        assert_eq!(episodes.len(), 1);
        assert!(episodes[0].refs.len() >= EPISODE_CLUSTER_SIZE);

        let facts: Vec<&MemoryNode> = store
            .nodes()
            .filter(|n| n.kind == MemoryKind::Fact)
            .collect();
        assert!(facts.iter().all(|f| f.provenance.contains_key("episodeId")));
    }

    #[test]
    fn refreshes_a_standing_context_node_once_an_entity_recurs_enough() {
        let dir = tempdir().unwrap();
        let mut store = open_store(dir.path());
        for i in 0..3 {
            store
                .put_node(trace(
                    &format!("t{i}"),
                    &format!("Exec: Sam always prefers concise answers case {i}"),
                    &["Sam"],
                ))
                .unwrap();
        }
        run(&mut store).unwrap();
        run(&mut store).unwrap(); // episodes formed on pass 1 don't block standing context

        let standing: Vec<&MemoryNode> = store
            .nodes()
            .filter(|n| n.kind == MemoryKind::StandingContext)
            .collect();
        assert_eq!(standing.len(), 1);
        assert!(standing[0].text.contains("Sam"));
        assert_eq!(standing[0].id, "standing:u1:sam");
    }
}
