//! Internal component of the usage projection.

use super::*;

#[derive(Clone)]
pub struct HarnessSpec {
    pub id: String,
    pub display_name: String,
}

/// Resolve one reviewed numeric reader from the integration registry.
///
/// The parser selection is closed on purpose. A setting can make an unknown
/// agent visible, but it can never cause Exec to scrape an arbitrary program's
/// files or terminal output.
pub fn scan_integration(
    integration: &EnabledIntegration,
    home: &Path,
    cutoff_timestamp: i64,
) -> Option<(HarnessSpec, ProviderScan)> {
    let spec = HarnessSpec {
        id: integration.id.clone(),
        display_name: integration.display_name.clone(),
    };
    match integration.usage_source {
        UsageSourceKind::CodexJsonl => Some((
            spec,
            scan_jsonl_provider(
                home.join(".codex/sessions"),
                JsonlProvider::Codex,
                cutoff_timestamp,
            ),
        )),
        UsageSourceKind::ClaudeCodeJsonl => Some((
            spec,
            scan_jsonl_provider(
                home.join(".claude/projects"),
                JsonlProvider::ClaudeCode,
                cutoff_timestamp,
            ),
        )),
        UsageSourceKind::PiJsonl => Some((
            spec,
            scan_jsonl_provider(
                home.join(".pi/agent/sessions"),
                JsonlProvider::Pi,
                cutoff_timestamp,
            ),
        )),
        UsageSourceKind::CommandCodeJsonl => Some((
            spec,
            scan_jsonl_provider(
                home.join(".commandcode/projects"),
                JsonlProvider::CommandCode,
                cutoff_timestamp,
            ),
        )),
        UsageSourceKind::OpenCodeDatabase => Some((spec, scan_opencode(home, cutoff_timestamp))),
        UsageSourceKind::Antigravity => Some((spec, scan_antigravity(home, cutoff_timestamp))),
        UsageSourceKind::CopilotDatabase => Some((spec, scan_copilot(home, cutoff_timestamp))),
        UsageSourceKind::HermesDatabase => Some((spec, scan_hermes(home, cutoff_timestamp))),
        UsageSourceKind::Unsupported => None,
    }
}

/// Managed state for local-only aggregation.
///
/// The service intentionally keeps no transcript-derived cache.  The source
/// files and the OpenCode database remain authoritative, and a refresh is
/// bounded before it reaches the renderer watchdog.
pub struct CodingHarnessUsageService;

/// The trusted request scope for a usage projection.
///
/// Only All Projects may create a read-only local-workspace projection for a
/// source record that has exact Git identity but no current Exec registration.
/// Current Project remains limited to the one opaque repository id the caller
/// already authorized.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UsageProjectionScope {
    CurrentProject,
    AllProjects,
}

impl CodingHarnessUsageService {
    pub fn new() -> Arc<Self> {
        Arc::new(Self)
    }

    /// Aggregate reviewed provider sources for repositories that have already
    /// been authorized by the calling command.
    ///
    /// **Blocking.** The Tauri command runs this on a blocking worker.
    pub fn report(
        &self,
        home: &Path,
        user_id: &str,
        repositories: Vec<Repository>,
        enabled_integrations: Vec<EnabledIntegration>,
        lookback_days: u16,
        scope: UsageProjectionScope,
    ) -> CodingHarnessUsageReport {
        let now = Utc::now();
        let local_now = chrono::Local::now();
        let start_of_today = local_now
            .date_naive()
            .and_hms_opt(0, 0, 0)
            .unwrap_or_else(|| local_now.naive_local());
        let cutoff_date = start_of_today
            .checked_sub_signed(chrono::Duration::days(i64::from(
                lookback_days.saturating_sub(1),
            )))
            .unwrap_or(start_of_today);
        let cutoff_timestamp = chrono::TimeZone::from_local_datetime(&chrono::Local, &cutoff_date)
            .single()
            .map(|dt| dt.timestamp())
            .unwrap_or_else(|| now.timestamp() - (i64::from(lookback_days) * 86400));
        let targets = targets(repositories);
        let mut report = ReportAccumulator::new(
            targets,
            lookback_days,
            now.timestamp(),
            scope == UsageProjectionScope::AllProjects,
        );

        // Every source starts before any result is merged. A slow historical
        // directory can therefore not starve a later database reader, and no
        // source shares mutable state while it is being read.
        let scans = std::thread::scope(|scope| {
            let mut workers = Vec::new();
            for integration in enabled_integrations
                .iter()
                .filter(|integration| integration.usage_source != UsageSourceKind::Unsupported)
            {
                let worker_integration = integration.clone();
                workers.push((
                    worker_integration.clone(),
                    scope.spawn(move || {
                        scan_integration(&worker_integration, home, cutoff_timestamp)
                    }),
                ));
            }
            workers
                .into_iter()
                .map(|(integration, worker)| (integration, worker.join().ok().flatten()))
                .collect::<Vec<_>>()
        });

        for (integration, scan) in scans {
            let coverage = match scan {
                Some((spec, scan)) => {
                    let acceptance = report.add_scan(spec, scan, user_id);
                    coverage_from_scan(&integration, acceptance)
                }
                None if integration.usage_source == UsageSourceKind::Unsupported => {
                    unsupported_coverage(&integration)
                }
                None => unavailable_coverage(&integration),
            };
            report.coverage.push(coverage);
        }
        for integration in enabled_integrations
            .iter()
            .filter(|integration| integration.usage_source == UsageSourceKind::Unsupported)
        {
            report.coverage.push(unsupported_coverage(integration));
        }

        report.finish()
    }
}
