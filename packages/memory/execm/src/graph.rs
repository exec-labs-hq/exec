//! Lightweight node/edge adjacency (feature spec "graph store"). Deliberately
//! small: a flat edge list plus an on-demand adjacency scan, no persistent
//! index of its own (the WAL/snapshot in `store.rs` is the source of truth).

use crate::model::MemoryEdge;

/// One hop of neighbors from `id`, both outgoing and incoming edges.
pub fn neighbors<'a>(edges: &'a [MemoryEdge], id: &str) -> Vec<&'a MemoryEdge> {
    edges
        .iter()
        .filter(|e| e.from == id || e.to == id)
        .collect()
}

/// IDs reachable from `id` within `hops` steps (small, bounded expansion —
/// used to widen a search result set with graph-adjacent memories).
pub fn expand(edges: &[MemoryEdge], id: &str, hops: usize) -> Vec<String> {
    use std::collections::{HashSet, VecDeque};
    let mut seen: HashSet<String> = HashSet::new();
    seen.insert(id.to_string());
    let mut frontier: VecDeque<(String, usize)> = VecDeque::new();
    frontier.push_back((id.to_string(), 0));
    let mut out = Vec::new();
    while let Some((cur, depth)) = frontier.pop_front() {
        if depth >= hops {
            continue;
        }
        for e in neighbors(edges, &cur) {
            let other = if e.from == cur { &e.to } else { &e.from };
            if seen.insert(other.clone()) {
                out.push(other.clone());
                frontier.push_back((other.clone(), depth + 1));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::now_ms;

    fn edge(from: &str, to: &str) -> MemoryEdge {
        MemoryEdge {
            from: from.into(),
            to: to.into(),
            relation: "mentions".into(),
            weight: 1.0,
            created_at: now_ms(),
        }
    }

    #[test]
    fn expand_finds_multi_hop_neighbors_within_budget() {
        let edges = vec![edge("a", "b"), edge("b", "c"), edge("c", "d")];
        let one_hop = expand(&edges, "a", 1);
        assert_eq!(one_hop, vec!["b".to_string()]);
        let two_hop = expand(&edges, "a", 2);
        assert_eq!(two_hop, vec!["b".to_string(), "c".to_string()]);
    }
}
