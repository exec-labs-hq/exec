use exec_memory_protocol::{MemoryScopeKind, MemorySearchResultItem};

use super::rerank::{should_rerank, RerankCandidate};

fn candidates(scores: &[f64]) -> Vec<RerankCandidate> {
    scores
        .iter()
        .enumerate()
        .map(|(index, score)| RerankCandidate {
            revision: 1,
            result: MemorySearchResultItem {
                memory_id: format!("mem_{index}"),
                title: "Title".into(),
                body: "Body".into(),
                labels: vec![],
                applies_when: None,
                scope: MemoryScopeKind::Project,
                scope_id: Some("proj".into()),
                project_name: None,
                why_matched: vec![],
                updated_at: 1,
                score: *score,
            },
        })
        .collect()
}

#[test]
fn clear_winner_skips_even_a_broad_query() {
    assert!(!should_rerank(
        true,
        false,
        false,
        &candidates(&[0.8, 0.4, 0.39]),
    ));
}

#[test]
fn tied_candidates_and_small_zero_fts_scopes_rerank() {
    assert!(should_rerank(
        false,
        false,
        false,
        &candidates(&[0.62, 0.5, 0.49]),
    ));
    assert!(should_rerank(false, true, true, &candidates(&[0.0, 0.0]),));
}

#[test]
fn distant_candidates_do_not_spend_a_classifier_call() {
    assert!(!should_rerank(
        false,
        false,
        false,
        &candidates(&[0.69, 0.4, 0.35]),
    ));
}

#[test]
fn sparse_results_in_a_large_scope_do_not_rerank() {
    assert!(!should_rerank(true, false, false, &candidates(&[0.6])));
}
