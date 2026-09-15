use super::*;

impl SessionIndex {
    pub fn new() -> Self {
        Self {
            state: Mutex::new(IndexState::default()),
            identities: IdentityCache::new(),
        }
    }

    /// Bring one provider's portion of the index up to date.
    ///
    /// **Blocking.** Runs only on a worker thread, never on the UI main thread
    /// and never inside an OS-owned callback.
    pub fn refresh_provider(
        &self,
        adapter: &'static dyn SessionSourceAdapter,
        home: &Path,
        deadline: Instant,
    ) -> ProviderReport {
        let mut report = ProviderReport {
            provider_id: adapter.provider_id(),
            outcome: ProviderOutcome::Complete,
            examined: 0,
            parsed: 0,
            admitted: 0,
            omitted: 0,
        };

        let roots: Vec<PathBuf> = adapter
            .roots(home)
            .into_iter()
            .take(MAX_ROOTS_PER_PROVIDER)
            .filter(|root| is_admissible_root(root))
            .collect();

        let mut any_root_present = false;
        let mut seen: Vec<PathBuf> = Vec::new();
        let mut unreadable_directories = false;
        let mut stop = None;

        for root in &roots {
            match std::fs::metadata(root) {
                Ok(metadata) if metadata.is_dir() => any_root_present = true,
                Ok(_) => continue,
                Err(error) => {
                    if error.kind() == std::io::ErrorKind::PermissionDenied {
                        report.outcome =
                            ProviderOutcome::Failed(AgentSessionReason::SourcePermissionDenied);
                        return report;
                    }
                    continue;
                }
            }
            let walked = self.walk(adapter, root, deadline, &mut report, &mut seen);
            unreadable_directories |= walked.saw_unreadable_directory;
            match walked.stop {
                WalkStop::Complete => {}
                WalkStop::Limit | WalkStop::Deadline => {
                    stop = Some(walked.stop);
                    break;
                }
            }
        }

        report.outcome = if !any_root_present {
            // Every root is gone: the agent was uninstalled, or the home
            // directory moved. That is complete evidence that this provider has
            // no sessions, so its rows must go. Returning early without pruning
            // left them listed forever, offering a Resume that could only fail.
            ProviderOutcome::Absent
        } else if stop == Some(WalkStop::Deadline) {
            // A deadline differs from a fixed enumeration cap. The existing
            // indexed facts remain available, but the coverage row must say
            // that this refresh did not finish in time rather than implying a
            // known finite subset was intentionally selected.
            ProviderOutcome::Failed(AgentSessionReason::TimedOut)
        } else if stop == Some(WalkStop::Limit) {
            ProviderOutcome::Limited
        } else if unreadable_directories {
            ProviderOutcome::Partial
        } else {
            ProviderOutcome::Complete
        };

        // Files this provider no longer has are dropped from the index, so a
        // deleted session disappears after a refresh without a reconciliation
        // job. Only an enumeration that actually saw everything may prune:
        // absence is evidence of deletion only when the walk was complete.
        if report.outcome.proves_absence() {
            self.prune(adapter.provider_id(), &seen);
        }
        report
    }

    /// Refresh one reviewed source selected by the resolved Settings scope.
    ///
    /// Unsupported integrations intentionally return no report here. The
    /// coordinator still creates their coverage entry from `EnabledIntegration`
    /// without opening a guessed path or invoking a generic parser.
    pub fn refresh_integration(
        &self,
        integration: &EnabledIntegration,
        home: &Path,
        deadline: Instant,
    ) -> Option<ProviderReport> {
        match integration.session_source {
            SessionSourceKind::Transcript(provider_id) => {
                super::super::providers::adapter(provider_id)
                    .map(|adapter| self.refresh_provider(adapter, home, deadline))
            }
            SessionSourceKind::OpenCodeDatabase => Some(self.refresh_opencode(home, deadline)),
            SessionSourceKind::AntigravitySummaryDatabase => {
                Some(self.refresh_antigravity(home, deadline))
            }
            SessionSourceKind::Unsupported => None,
        }
    }
}

impl Default for SessionIndex {
    fn default() -> Self {
        Self::new()
    }
}
