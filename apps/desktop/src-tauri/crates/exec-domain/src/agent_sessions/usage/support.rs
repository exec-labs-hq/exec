//! Internal component of the usage projection.

use super::*;

#[derive(Clone)]
pub struct HarnessSpec {
    pub id: String,
    pub display_name: String,
}

/// Resolve one reviewed numeric reader from the integration registry.
///
/// This is the single place a harness gains usage support: add a reader that
/// returns a `ProviderScan` and one arm here. The parser selection is closed on
/// purpose. A setting can make an unknown agent visible, but it can never cause
/// Exec to scrape an arbitrary program's files or terminal output.
pub fn scan_integration(
    integration: &EnabledIntegration,
    home: &Path,
    cutoff_timestamp: i64,
) -> Option<ProviderScan> {
    let jsonl = |roots: &[&str], provider| {
        let roots = roots.iter().map(|root| home.join(root)).collect::<Vec<_>>();
        scan_jsonl_provider(&roots, provider, cutoff_timestamp)
    };
    match integration.usage_source {
        // Archived sessions are finished work, so they still count.
        UsageSourceKind::CodexJsonl => Some(jsonl(
            &[".codex/sessions", ".codex/archived_sessions"],
            JsonlProvider::Codex,
        )),
        UsageSourceKind::ClaudeCodeJsonl => {
            Some(jsonl(&[".claude/projects"], JsonlProvider::ClaudeCode))
        }
        UsageSourceKind::PiJsonl => Some(jsonl(&[".pi/agent/sessions"], JsonlProvider::Pi)),
        UsageSourceKind::CommandCodeJsonl => Some(jsonl(
            &[".commandcode/projects"],
            JsonlProvider::CommandCode,
        )),
        UsageSourceKind::OpenCodeDatabase => Some(scan_opencode(home, cutoff_timestamp)),
        UsageSourceKind::Antigravity => Some(scan_antigravity(home, cutoff_timestamp)),
        UsageSourceKind::CopilotDatabase => Some(scan_copilot(home, cutoff_timestamp)),
        UsageSourceKind::HermesDatabase => Some(scan_hermes(home, cutoff_timestamp)),
        UsageSourceKind::Unsupported => None,
    }
}

/// Managed state for local-only aggregation.
///
/// The service intentionally keeps no transcript-derived cache.  The source
/// files and the OpenCode database remain authoritative, and a refresh is
/// bounded before it reaches the renderer watchdog.
pub struct CodingHarnessUsageService;

impl CodingHarnessUsageService {
    pub fn new() -> Arc<Self> {
        Arc::new(Self)
    }

    /// Aggregate every enabled harness's local history for the last
    /// `lookback_days` local calendar days, machine-wide.
    ///
    /// **Blocking.** The Tauri command runs this on a blocking worker.
    pub fn report(
        &self,
        home: &Path,
        enabled_integrations: Vec<EnabledIntegration>,
        lookback_days: u16,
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

        // Every source starts before any result is merged. A slow historical
        // directory can therefore not starve a later database reader, and no
        // source shares mutable state while it is being read.
        let scans = std::thread::scope(|scope| {
            let workers = enabled_integrations
                .iter()
                .filter(|integration| integration.usage_source != UsageSourceKind::Unsupported)
                .map(|integration| {
                    let spec = HarnessSpec {
                        id: integration.id.clone(),
                        display_name: integration.display_name.clone(),
                    };
                    let worker =
                        scope.spawn(move || scan_integration(integration, home, cutoff_timestamp));
                    (spec, worker)
                })
                .collect::<Vec<_>>();
            workers
                .into_iter()
                .map(|(spec, worker)| {
                    // A reader that panicked is a failed read, never an empty one.
                    let scan = worker
                        .join()
                        .ok()
                        .flatten()
                        .unwrap_or_else(|| ProviderScan {
                            status: UsageSourceStatus::Unavailable,
                            files: Vec::new(),
                        });
                    HarnessScan { spec, scan }
                })
                .collect::<Vec<_>>()
        });

        build_report(scans, lookback_days, now.timestamp())
    }
}
