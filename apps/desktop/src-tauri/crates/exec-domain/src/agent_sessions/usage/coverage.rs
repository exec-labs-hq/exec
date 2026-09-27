//! Internal component of the usage projection.

use super::*;

#[derive(Default)]
pub struct ScanAcceptance {
    pub status: UsageSourceStatus,
    pub records_examined: u64,
    pub admitted_records: u64,
    pub admitted_sessions: u64,
    pub unmatched_records: u64,
    pub unmatched_sessions: u64,
    /// Usage records the reader saw but could not safely bind to a single
    /// source working directory.
    pub unattributed_records: u64,
    pub unattributed_sessions: u64,
    /// A dated provider source existed before this report window. The scanner
    /// deliberately did not read its records after the mtime cutoff.
    pub has_out_of_window_history: bool,
}

pub fn coverage_from_scan(
    integration: &EnabledIntegration,
    acceptance: ScanAcceptance,
) -> IntegrationCoverage {
    let state = match acceptance.status {
        UsageSourceStatus::Available => {
            if acceptance.unattributed_records > 0 || acceptance.unattributed_sessions > 0 {
                CoverageState::Partial
            } else if acceptance.admitted_records > 0 {
                CoverageState::Ready
            } else if acceptance.records_examined > 0 || acceptance.unmatched_sessions > 0 {
                CoverageState::NoMatchingProject
            } else if acceptance.has_out_of_window_history {
                CoverageState::NoRecentActivity
            } else {
                CoverageState::NoLocalHistory
            }
        }
        UsageSourceStatus::Absent => CoverageState::NoLocalHistory,
        UsageSourceStatus::Partial => CoverageState::Partial,
        UsageSourceStatus::Limited => CoverageState::Limited,
        UsageSourceStatus::Unavailable => CoverageState::Unavailable,
    };
    IntegrationCoverage {
        integration_id: integration.id.clone(),
        display_name: integration.display_name.clone(),
        state,
        records_examined: acceptance.records_examined,
        records_admitted: acceptance.admitted_records,
        records_omitted: acceptance
            .unmatched_records
            .saturating_add(acceptance.unattributed_records),
        stale: false,
    }
}

pub fn unsupported_coverage(integration: &EnabledIntegration) -> IntegrationCoverage {
    IntegrationCoverage {
        integration_id: integration.id.clone(),
        display_name: integration.display_name.clone(),
        state: CoverageState::UnsupportedHistory,
        records_examined: 0,
        records_admitted: 0,
        records_omitted: 0,
        stale: false,
    }
}

pub fn unavailable_coverage(integration: &EnabledIntegration) -> IntegrationCoverage {
    IntegrationCoverage {
        integration_id: integration.id.clone(),
        display_name: integration.display_name.clone(),
        state: CoverageState::Unavailable,
        records_examined: 0,
        records_admitted: 0,
        records_omitted: 0,
        stale: false,
    }
}

pub fn daily(days: BTreeMap<String, UsageAccumulator>) -> Vec<DailyUsage> {
    days.into_iter()
        .map(|(day, total)| DailyUsage {
            day,
            summary: total.summary(),
        })
        .collect()
}

pub fn format_model_display_name(model: &str) -> String {
    let clean = model.trim();
    if clean.is_empty() || clean.eq_ignore_ascii_case("unknown") {
        return "Unknown Model".to_string();
    }
    let after_slash = clean.split('/').next_back().unwrap_or(clean);
    after_slash.to_string()
}
