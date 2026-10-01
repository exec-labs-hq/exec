//! Deterministic search scoring formula.
//! Score = 0.55 * lexical + 0.20 * exact_project + 0.10 * overlap + 0.10 * feedback + 0.05 * recency.

use chrono::Utc;
use exec_memory_protocol::types::*;

pub struct ScoringInput<'a> {
    pub bm25: f64,
    pub best_bm25: f64,
    pub scope_kind: MemoryScopeKind,
    pub scope_id: Option<&'a str>,
    pub target_project_id: Option<&'a str>,
    pub query_tokens: &'a [String],
    pub title: &'a str,
    pub labels: &'a [String],
    pub applies_when: Option<&'a str>,
    pub refs: &'a [String],
    pub helpful_count: u32,
    pub harmful_count: u32,
    pub updated_at: i64,
}

pub fn calculate_score(input: &ScoringInput) -> f64 {
    // 1. FTS5 ranks are negative; normalize against this candidate set's best hit.
    let bm25_abs = input.bm25.abs();
    let lexical = if input.best_bm25 > 0.0 {
        (bm25_abs / input.best_bm25).clamp(0.0, 1.0)
    } else {
        0.1
    };

    // 2. Exact project match
    let exact_project = match (input.target_project_id, input.scope_kind) {
        (Some(target), MemoryScopeKind::Project) => {
            if input.scope_id == Some(target) {
                1.0
            } else {
                0.0
            }
        }
        (_, MemoryScopeKind::UserGlobal) => 0.5,
        (None, _) => 0.5,
    };

    // 3. Query token overlap
    let overlap = if input.query_tokens.is_empty() {
        0.0
    } else {
        let mut combined = input.labels.join(" ");
        if let Some(applies_when) = input.applies_when {
            combined.push(' ');
            combined.push_str(applies_when);
        }
        for reference in input.refs {
            combined.push(' ');
            combined.push_str(reference);
        }
        let combined = combined.to_lowercase();
        let matched = input
            .query_tokens
            .iter()
            .filter(|t| t.len() >= 2 && combined.contains(t.as_str()))
            .count();
        (matched as f64 / input.query_tokens.len() as f64).clamp(0.0, 1.0)
    };

    // 4. Feedback ratio mapped to [0.0, 1.0]
    let total_feedback = input.helpful_count + input.harmful_count;
    let feedback = if total_feedback == 0 {
        0.5
    } else {
        let net = input.helpful_count as f64 - input.harmful_count as f64;
        let denom = (total_feedback + 1) as f64;
        (0.5 + 0.5 * (net / denom)).clamp(0.0, 1.0)
    };

    // 5. Recency (30 day half-life / soft decay)
    let now = Utc::now().timestamp();
    let age_seconds = (now - input.updated_at).max(0) as f64;
    let thirty_days_sec = 30.0 * 86400.0;
    let recency = 1.0 / (1.0 + (age_seconds / thirty_days_sec));

    let final_score =
        0.55 * lexical + 0.20 * exact_project + 0.10 * overlap + 0.10 * feedback + 0.05 * recency;
    final_score.clamp(0.0, 1.0)
}

/// Retain meaningful matches rather than filling results with weak lexical hits.
pub fn relevance_floor(top_score: f64) -> f64 {
    0.30_f64.max(0.5 * top_score)
}
