use super::super::index::ProviderReport;
use super::super::types::{CatalogRow, MAX_ROWS_PER_SNAPSHOT};
use super::ordering::row_key;
use super::projection::{coverage_for, status_of};
use super::types::{RefreshContext, Snapshot};

pub fn finish(
    context: RefreshContext,
    reports: &[ProviderReport],
    generation: u64,
    mut rows: Vec<CatalogRow>,
) -> Snapshot {
    // Newest first, with a stable tie-break so a cursor cannot skip or
    // repeat a row when several sessions share a timestamp.
    rows.sort_by(|left, right| {
        right
            .updated_at
            .cmp(&left.updated_at)
            .then_with(|| row_key(right).cmp(&row_key(left)))
    });

    // Truncation is reported when the store already had to stop, not only
    // when the merged list overflows here. Otherwise a repository with
    // exactly the cap in conversations and no provider rows would be
    // silently short.
    let truncated = rows.len() > MAX_ROWS_PER_SNAPSHOT || context.conversations_truncated;
    if rows.len() > MAX_ROWS_PER_SNAPSHOT {
        rows.truncate(MAX_ROWS_PER_SNAPSHOT);
    }

    let coverage = coverage_for(&context.enabled_integrations, reports, &rows);
    let (status, reason) = status_of(reports, rows.is_empty(), truncated);
    let tokens = rows
        .iter()
        .enumerate()
        .map(|(index, row)| (row.token.clone(), index))
        .collect();

    Snapshot {
        key: context.key,
        generation,
        built_at: chrono::Utc::now().timestamp(),
        built_at_instant: std::time::Instant::now(),
        status,
        reason,
        rows,
        coverage,
        enabled_integrations: context.enabled_integrations,
        tokens,
    }
}
