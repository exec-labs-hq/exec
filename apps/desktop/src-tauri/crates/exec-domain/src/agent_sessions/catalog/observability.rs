use super::super::index::{ProviderOutcome, ProviderReport};
use super::types::Snapshot;

/// Record what a refresh did, in the vocabulary the observability contract
/// allows.
///
/// Provider id, outcome, counts, row total, and an elapsed bucket. Never a home
/// path, a repository path, a source path, a native session id, a title, or a
/// fragment of a transcript. The repository is identified by its opaque id
/// because that is what correlates with the rest of the workspace's records.
pub fn record_refresh(reports: &[ProviderReport], snapshot: &Snapshot, elapsed_ms: u128) {
    let bucket = match elapsed_ms {
        0..=99 => "under_100ms",
        100..=499 => "under_500ms",
        500..=1_999 => "under_2s",
        2_000..=7_999 => "under_8s",
        _ => "over_8s",
    };
    let providers: Vec<String> = reports
        .iter()
        .filter(|report| report.outcome != ProviderOutcome::Absent)
        .map(|report| {
            format!(
                "{}:{}:{}/{}/{}",
                report.provider_id,
                outcome_code(report.outcome),
                report.admitted,
                report.omitted,
                report.examined
            )
        })
        .collect();
    tracing::info!(
        target: "agent-sessions",
        repository_id = %snapshot.key.repository_id,
        generation = snapshot.generation,
        status = ?snapshot.status,
        rows = snapshot.rows.len(),
        elapsed = bucket,
        providers = %providers.join(" "),
        "agent session catalog refreshed"
    );
}

fn outcome_code(outcome: ProviderOutcome) -> &'static str {
    match outcome {
        ProviderOutcome::Complete => "complete",
        ProviderOutcome::Partial => "partial",
        ProviderOutcome::Limited => "limited",
        ProviderOutcome::Absent => "absent",
        ProviderOutcome::Failed(_) => "failed",
    }
}
