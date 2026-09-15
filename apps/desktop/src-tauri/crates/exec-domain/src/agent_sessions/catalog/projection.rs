use std::collections::HashMap;

use super::super::index::{ProviderOutcome, ProviderReport};
use super::super::integrations::{canonical_id, EnabledIntegration, SessionSourceKind};
use super::super::types::{
    AgentSessionReason, AgentSessionSummary, CatalogRow, CatalogStatus, CoverageState,
    IntegrationCoverage,
};

pub fn summarize(row: &CatalogRow) -> AgentSessionSummary {
    AgentSessionSummary {
        id: row.token.clone(),
        origin: row.origin,
        experience: row.experience,
        agent_id: row.integration_id.clone(),
        title: row.title.clone(),
        updated_at: row.updated_at,
        resume: row.resume,
        resume_reason: row.resume_reason,
        working_copy_label: row.working_copy_label.clone(),
        // Continuing needs something to read. A row with no readable source
        // file - an Exec conversation whose provider keeps none - is opened
        // instead, which is the better action anyway.
        can_continue: row.source_path.is_some(),
        stale: row.stale,
    }
}

/// Aggregate provider outcomes into one honest status.
///
/// The rules that matter: any usable row makes the catalog usable, a provider
/// nobody installed is not an error, and a total failure is only reported when
/// there is genuinely nothing to show.
pub fn status_of(
    reports: &[ProviderReport],
    empty: bool,
    truncated: bool,
) -> (CatalogStatus, Option<AgentSessionReason>) {
    let mut failure: Option<AgentSessionReason> = None;
    let mut limited = truncated;
    let mut present = 0usize;

    for report in reports {
        match report.outcome {
            ProviderOutcome::Complete => present += 1,
            ProviderOutcome::Partial | ProviderOutcome::Limited => {
                present += 1;
                limited = true;
            }
            ProviderOutcome::Absent => {}
            ProviderOutcome::Failed(reason) => {
                present += 1;
                failure = Some(failure.unwrap_or(reason));
            }
        }
    }

    if empty {
        if let Some(reason) = failure {
            // Nothing readable and at least one provider failed outright.
            return (CatalogStatus::Failed, Some(reason));
        }
        return (CatalogStatus::Empty, None);
    }
    if let Some(reason) = failure {
        return (CatalogStatus::Partial, Some(reason));
    }
    if limited {
        return (
            CatalogStatus::Partial,
            Some(AgentSessionReason::SourceLimited),
        );
    }
    let _ = present;
    (CatalogStatus::Ready, None)
}

/// Build exactly one visibility result for every integration Settings enabled.
///
/// Rows are evidence. Coverage is the explanation when evidence is absent, so
/// this function never converts a missing reader, invalid source row, or empty
/// scope into a fabricated session or a numeric zero.
pub fn coverage_for(
    integrations: &[EnabledIntegration],
    reports: &[ProviderReport],
    rows: &[CatalogRow],
) -> Vec<IntegrationCoverage> {
    let mut rows_by_integration: HashMap<&str, u64> = HashMap::new();
    for row in rows {
        *rows_by_integration
            .entry(row.integration_id.as_str())
            .or_default() += 1;
    }

    integrations
        .iter()
        .map(|integration| {
            let report = reports
                .iter()
                .find(|report| canonical_id(report.provider_id) == integration.id);
            let state = match (integration.session_source, report) {
                (SessionSourceKind::Unsupported, _)
                    if rows_by_integration.contains_key(integration.id.as_str()) =>
                {
                    CoverageState::Ready
                }
                (SessionSourceKind::Unsupported, _) => CoverageState::UnsupportedHistory,
                (_, None) => CoverageState::Unavailable,
                (_, Some(report)) => match report.outcome {
                    ProviderOutcome::Absent => CoverageState::NoLocalHistory,
                    ProviderOutcome::Complete => {
                        if rows_by_integration.contains_key(integration.id.as_str()) {
                            CoverageState::Ready
                        } else if report.admitted > 0 {
                            CoverageState::NoMatchingProject
                        } else if report.omitted > 0 {
                            CoverageState::Partial
                        } else {
                            CoverageState::NoLocalHistory
                        }
                    }
                    ProviderOutcome::Partial => CoverageState::Partial,
                    ProviderOutcome::Limited => CoverageState::Limited,
                    ProviderOutcome::Failed(AgentSessionReason::SourcePermissionDenied) => {
                        CoverageState::PermissionNeeded
                    }
                    ProviderOutcome::Failed(AgentSessionReason::SourceFormatChanged) => {
                        CoverageState::UnsupportedVersion
                    }
                    ProviderOutcome::Failed(AgentSessionReason::TimedOut) => {
                        CoverageState::TimedOut
                    }
                    ProviderOutcome::Failed(_) => CoverageState::Unavailable,
                },
            };
            IntegrationCoverage {
                integration_id: integration.id.clone(),
                display_name: integration.display_name.clone(),
                state,
                records_examined: report.map(|report| report.examined as u64).unwrap_or(0),
                records_admitted: report.map(|report| report.admitted as u64).unwrap_or(0),
                records_omitted: report.map(|report| report.omitted as u64).unwrap_or(0),
                stale: report
                    .is_some_and(|report| matches!(report.outcome, ProviderOutcome::Failed(_))),
            }
        })
        .collect()
}
