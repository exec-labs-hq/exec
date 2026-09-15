use super::*;

impl SessionIndex {
    pub fn refresh_opencode(&self, home: &Path, deadline: Instant) -> ProviderReport {
        let mut report = ProviderReport {
            provider_id: super::super::providers::opencode::OPENCODE_PROVIDER_ID,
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
        let read = match super::super::providers::opencode::list_sessions(home, deadline) {
            Ok(read) => read,
            Err(super::super::providers::opencode::OpenCodeReadError::Missing) => {
                report.outcome = ProviderOutcome::Absent;
                self.prune_opencode(&[]);
                return report;
            }
            Err(super::super::providers::opencode::OpenCodeReadError::PermissionDenied) => {
                report.outcome =
                    ProviderOutcome::Failed(AgentSessionReason::SourcePermissionDenied);
                return report;
            }
            Err(super::super::providers::opencode::OpenCodeReadError::IncompatibleSchema) => {
                report.outcome = ProviderOutcome::Failed(AgentSessionReason::SourceFormatChanged);
                return report;
            }
            Err(super::super::providers::opencode::OpenCodeReadError::TimedOut) => {
                report.outcome = ProviderOutcome::Failed(AgentSessionReason::TimedOut);
                return report;
            }
            Err(super::super::providers::opencode::OpenCodeReadError::Unavailable) => {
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
            if !has_usable_timestamp(fact.updated_at) {
                report.omitted += 1;
                continue;
            }
            report.admitted += 1;
            seen.push(fact.session_id.clone());
            state.opencode.insert(
                fact.session_id.clone(),
                IndexEntry {
                    provider_id: super::super::providers::opencode::OPENCODE_PROVIDER_ID,
                    path: super::super::providers::opencode::db_path(home),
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
            if state.opencode.len() >= MAX_INDEX_ENTRIES {
                report.outcome = ProviderOutcome::Limited;
                break;
            }
        }
        drop(state);
        if report.outcome == ProviderOutcome::Complete {
            self.prune_opencode(&seen);
        }
        report
    }

    fn prune_opencode(&self, seen: &[String]) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        let seen: std::collections::HashSet<&String> = seen.iter().collect();
        state
            .opencode
            .retain(|session_id, _| seen.contains(session_id));
    }
}
