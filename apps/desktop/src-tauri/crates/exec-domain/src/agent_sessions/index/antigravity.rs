use super::*;

impl SessionIndex {
    pub fn refresh_antigravity(&self, home: &Path, deadline: Instant) -> ProviderReport {
        let mut report = ProviderReport {
            provider_id: super::super::providers::antigravity::ANTIGRAVITY_PROVIDER_ID,
            outcome: ProviderOutcome::Complete,
            examined: 0,
            parsed: 0,
            admitted: 0,
            omitted: 0,
        };
        if Instant::now() >= deadline {
            report.outcome = ProviderOutcome::Failed(AgentSessionReason::TimedOut);
            return report;
        }
        let read = match super::super::providers::antigravity::list_sessions(home, deadline) {
            Ok(read) => read,
            Err(super::super::providers::antigravity::AntigravityReadError::Missing) => {
                report.outcome = ProviderOutcome::Absent;
                self.prune_antigravity(&[]);
                return report;
            }
            Err(super::super::providers::antigravity::AntigravityReadError::PermissionDenied) => {
                report.outcome =
                    ProviderOutcome::Failed(AgentSessionReason::SourcePermissionDenied);
                return report;
            }
            Err(super::super::providers::antigravity::AntigravityReadError::IncompatibleSchema) => {
                report.outcome = ProviderOutcome::Failed(AgentSessionReason::SourceFormatChanged);
                return report;
            }
            Err(super::super::providers::antigravity::AntigravityReadError::TimedOut) => {
                report.outcome = ProviderOutcome::Failed(AgentSessionReason::TimedOut);
                return report;
            }
            Err(super::super::providers::antigravity::AntigravityReadError::Unavailable) => {
                report.outcome = ProviderOutcome::Failed(AgentSessionReason::SourceUnavailable);
                return report;
            }
        };
        report.examined = read.examined;
        report.parsed = read.examined;
        report.omitted = read.omitted;
        if read.limited {
            report.outcome = ProviderOutcome::Limited;
        }
        let mut seen: Vec<String> = Vec::new();
        let Ok(mut state) = self.state.lock() else {
            report.outcome = ProviderOutcome::Failed(AgentSessionReason::Internal);
            return report;
        };
        for fact in read.facts {
            if Instant::now() >= deadline {
                report.outcome = ProviderOutcome::Failed(AgentSessionReason::TimedOut);
                break;
            }
            let repository = self.identities.identity(&fact.directory);
            report.admitted += 1;
            seen.push(fact.session_id.clone());
            state.antigravity.insert(
                fact.session_id.clone(),
                IndexEntry {
                    provider_id: super::super::providers::antigravity::ANTIGRAVITY_PROVIDER_ID,
                    path: super::super::providers::antigravity::db_path(home),
                    fingerprint: FileFingerprint {
                        device: 0,
                        inode: 0,
                        size: 0,
                        modified_ms: 0,
                    },
                    provider_session_id: fact.session_id.clone(),
                    resume_locator: fact.session_id.clone(),
                    recorded_cwd: fact.directory,
                    repository,
                    title: fact.title,
                    updated_at: fact.updated_at,
                },
            );
            if state.antigravity.len() >= MAX_INDEX_ENTRIES {
                report.outcome = ProviderOutcome::Limited;
                break;
            }
        }
        drop(state);
        if report.outcome == ProviderOutcome::Complete {
            self.prune_antigravity(&seen);
        }
        report
    }

    fn prune_antigravity(&self, seen: &[String]) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        let seen: std::collections::HashSet<&String> = seen.iter().collect();
        state
            .antigravity
            .retain(|session_id, _| seen.contains(session_id));
    }
}
