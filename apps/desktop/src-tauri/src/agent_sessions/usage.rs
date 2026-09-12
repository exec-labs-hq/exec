//! Repository-scoped coding-harness usage, assembled from local provider data.
//!
//! This is deliberately a read-only, numeric projection.  A provider session
//! may contain prompts, tool arguments, and model output, but this module never
//! persists, serializes, or logs any of them.  It admits only a reviewed working
//! directory, timestamp, and numeric usage fields, then matches the directory
//! to an Exec repository by its canonical Git identity.
//!
//! Provider data is not interchangeable with an invoice.  `cost_usd` is
//! present only when the provider's local record explicitly supplies a cost.
//! The accompanying `cost_accuracy` states whether that number covers every
//! observed usage event.  No model price list or foreign-exchange rate is
//! embedded here.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::{DateTime, Local, Utc};
use rusqlite::{params, Connection, Error, ErrorCode, OpenFlags};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::integrations::{EnabledIntegration, UsageSourceKind};
use super::providers::opencode;
use super::repository_match;
use super::types::{sanitize_display_text, CoverageState, IntegrationCoverage, RepositoryIdentity};
use crate::store::Repository;

/// A directory walk can encounter a long-lived history.  These caps keep a
/// refresh finite while reporting the result as limited instead of silently
/// calling it complete.
const MAX_SCAN_DEPTH: usize = 5;
const MAX_DIRECTORY_ENTRIES: usize = 20_000;
const MAX_FILES_PER_PROVIDER: usize = 10_000;
/// A database part is stored as one JSON value, so it needs a strict total
/// size cap before deserialization. JSONL transcripts are different: they are
/// streamed one record at a time below and may legitimately grow throughout a
/// long-lived session.
const MAX_DATABASE_PART_BYTES: u64 = 16 * 1024 * 1024;
/// Bound memory for one transcript record. A giant tool-result record is not
/// needed for numeric usage and must not hide later, well-formed usage rows.
const MAX_JSONL_RECORD_BYTES: usize = 1024 * 1024;
const MAX_RECORDS_PER_FILE: usize = 100_000;
const PROVIDER_DEADLINE: Duration = Duration::from_secs(15);
const MAX_LOOKBACK_DAYS: u16 = 365;
const MIN_USABLE_UNIX_SECONDS: i64 = 946_684_800; // 2000-01-01 UTC.
const MAX_DATABASE_DIRECTORY_BYTES: usize = 4_096;
const MAX_DATABASE_SESSION_ID_BYTES: usize = 128;

#[derive(Clone)]
struct HarnessSpec {
    id: String,
    display_name: String,
}

/// Resolve one reviewed numeric reader from the integration registry.
///
/// The parser selection is closed on purpose. A setting can make an unknown
/// agent visible, but it can never cause Exec to scrape an arbitrary program's
/// files or terminal output.
fn scan_integration(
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
        UsageSourceKind::OpenCodeDatabase => Some((spec, scan_opencode(home, cutoff_timestamp))),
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
pub(crate) enum UsageProjectionScope {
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
    pub(crate) fn report(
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

/// JSON returned to the Console.  It carries no local path, session id,
/// transcript text, command, or provider error string.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodingHarnessUsageReport {
    pub generated_at: i64,
    pub lookback_days: u16,
    pub summary: UsageSummary,
    pub repositories: Vec<RepositoryUsage>,
    pub models: Vec<ModelUsage>,
    pub sources: Vec<HarnessUsageSource>,
    /// Exactly one coverage result for every Settings-enabled integration.
    pub coverage: Vec<IntegrationCoverage>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelUsage {
    pub model_id: String,
    pub display_name: String,
    pub harnesses: Vec<String>,
    pub sessions_with_usage: u64,
    pub summary: UsageSummary,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryUsage {
    pub repository_id: String,
    pub repository_name: String,
    pub summary: UsageSummary,
    pub by_harness: Vec<HarnessUsage>,
    pub daily: Vec<DailyUsage>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessUsage {
    pub harness_id: String,
    pub display_name: String,
    pub sessions_with_usage: u64,
    pub summary: UsageSummary,
    pub daily: Vec<DailyUsage>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyUsage {
    /// Local calendar day in `YYYY-MM-DD` form. The renderer can format this
    /// date-only value without receiving a source timestamp or path.
    pub day: String,
    pub summary: UsageSummary,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSummary {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cached_read_tokens: u64,
    pub cached_write_tokens: u64,
    pub reasoning_tokens: u64,
    pub total_tokens: u64,
    pub cost: UsageCost,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageCost {
    /// All provider files read today express monetary values in USD.  Native
    /// accounting never converts this to INR or another display currency.
    pub currency: &'static str,
    /// Numeric USD reported by local provider records, when at least one
    /// matching usage event supplied it.  See `accuracy` before presenting it
    /// as a project total.
    pub cost_usd: Option<f64>,
    pub accuracy: UsageCostAccuracy,
}

impl Default for UsageCost {
    fn default() -> Self {
        Self {
            currency: "USD",
            cost_usd: None,
            accuracy: UsageCostAccuracy::Unavailable,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum UsageCostAccuracy {
    /// Every observed event for this aggregate supplied a cost field.
    HarnessReported,
    /// Some observed events supplied a cost field.  The amount is a known
    /// lower bound, not a complete project total.
    Partial,
    /// The source recorded tokens but no numeric cost.
    Unavailable,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessUsageSource {
    pub harness_id: String,
    pub display_name: String,
    pub status: UsageSourceStatus,
    pub records_read: u64,
    pub sessions_with_usage: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum UsageSourceStatus {
    /// A reviewed source was scanned within its bounds.
    Available,
    /// The provider's expected local source does not exist.
    Absent,
    /// The source was readable in part, but a malformed or inaccessible item
    /// prevented treating enumeration as complete.
    Partial,
    /// A finite byte, file, record, or time budget stopped the scan.
    Limited,
    /// The reviewed local source could not be opened or decoded safely.
    #[default]
    Unavailable,
}

#[derive(Clone)]
struct Target {
    repository_id: String,
    repository_name: String,
    identity: Option<RepositoryIdentity>,
}

/// A deterministic opaque key for one physical Git identity in this account.
///
/// This is a display-projection key, never an authorization credential. It is
/// minted only after native code resolves a trusted source directory to exact
/// Git identity. The renderer receives neither that identity nor a path, and
/// a later native command cannot turn this key back into a filesystem target.
fn local_observation_project_id(user_id: &str, identity: RepositoryIdentity) -> String {
    let mut hash = Sha256::new();
    hash.update(b"exec-local-observation-project-v1\0");
    hash.update(user_id.as_bytes());
    hash.update(identity.device.to_le_bytes());
    hash.update(identity.inode.to_le_bytes());
    let digest = hash.finalize();
    let suffix = digest[..16]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    format!("observation_{suffix}")
}

fn targets(repositories: Vec<Repository>) -> Vec<Target> {
    repositories
        .into_iter()
        .map(|repository| Target {
            identity: repository_match::resolve_identity(Path::new(&repository.path)),
            repository_id: repository.id,
            repository_name: repository.name,
        })
        .collect()
}

#[derive(Default, Clone)]
struct UsageAccumulator {
    input_tokens: u64,
    output_tokens: u64,
    cached_read_tokens: u64,
    cached_write_tokens: u64,
    reasoning_tokens: u64,
    total_tokens: u64,
    cost_microusd: u64,
    events: u64,
    cost_events: u64,
    /// A bounded scan did not see the source's complete history. Any cost it
    /// produced is a lower bound, even when every observed event had a cost.
    cost_incomplete: bool,
}

impl UsageAccumulator {
    fn add(&mut self, usage: ParsedUsage) {
        self.input_tokens = self.input_tokens.saturating_add(usage.input_tokens);
        self.output_tokens = self.output_tokens.saturating_add(usage.output_tokens);
        self.cached_read_tokens = self
            .cached_read_tokens
            .saturating_add(usage.cached_read_tokens);
        self.cached_write_tokens = self
            .cached_write_tokens
            .saturating_add(usage.cached_write_tokens);
        self.reasoning_tokens = self.reasoning_tokens.saturating_add(usage.reasoning_tokens);
        self.total_tokens = self.total_tokens.saturating_add(usage.total_tokens);
        self.events = self.events.saturating_add(1);
        if let Some(cost) = usage.cost_microusd {
            self.cost_microusd = self.cost_microusd.saturating_add(cost);
            self.cost_events = self.cost_events.saturating_add(1);
        }
    }

    fn merge(&mut self, other: &Self) {
        self.input_tokens = self.input_tokens.saturating_add(other.input_tokens);
        self.output_tokens = self.output_tokens.saturating_add(other.output_tokens);
        self.cached_read_tokens = self
            .cached_read_tokens
            .saturating_add(other.cached_read_tokens);
        self.cached_write_tokens = self
            .cached_write_tokens
            .saturating_add(other.cached_write_tokens);
        self.reasoning_tokens = self.reasoning_tokens.saturating_add(other.reasoning_tokens);
        self.total_tokens = self.total_tokens.saturating_add(other.total_tokens);
        self.cost_microusd = self.cost_microusd.saturating_add(other.cost_microusd);
        self.events = self.events.saturating_add(other.events);
        self.cost_events = self.cost_events.saturating_add(other.cost_events);
        self.cost_incomplete |= other.cost_incomplete;
    }

    fn mark_cost_incomplete(&mut self) {
        self.cost_incomplete = true;
    }

    fn summary(&self) -> UsageSummary {
        let accuracy = match (self.events, self.cost_events) {
            (0, _) | (_, 0) => UsageCostAccuracy::Unavailable,
            (events, costs) if events == costs && !self.cost_incomplete => {
                UsageCostAccuracy::HarnessReported
            }
            _ => UsageCostAccuracy::Partial,
        };
        UsageSummary {
            input_tokens: self.input_tokens,
            output_tokens: self.output_tokens,
            cached_read_tokens: self.cached_read_tokens,
            cached_write_tokens: self.cached_write_tokens,
            reasoning_tokens: self.reasoning_tokens,
            total_tokens: self.total_tokens,
            cost: UsageCost {
                currency: "USD",
                cost_usd: (self.cost_events > 0).then(|| self.cost_microusd as f64 / 1_000_000.0),
                accuracy,
            },
        }
    }
}

#[derive(Default)]
struct RepositoryAccumulator {
    total: UsageAccumulator,
    daily: BTreeMap<String, UsageAccumulator>,
    harnesses: BTreeMap<String, HarnessAccumulator>,
}

struct HarnessAccumulator {
    spec: HarnessSpec,
    /// Opaque report-local identities used only for a session count.  Source
    /// paths and provider session ids never leave their readers.
    sessions: HashSet<u64>,
    total: UsageAccumulator,
    daily: BTreeMap<String, UsageAccumulator>,
}

impl HarnessAccumulator {
    fn new(spec: HarnessSpec) -> Self {
        Self {
            spec,
            sessions: HashSet::new(),
            total: UsageAccumulator::default(),
            daily: BTreeMap::new(),
        }
    }
}

#[derive(Default)]
struct ModelAccumulator {
    display_name: String,
    harnesses: HashSet<String>,
    // A source key is scoped to its harness scan. Preserve that scope here so
    // two agents' first sessions cannot collapse into one model session.
    sessions: HashSet<(String, u64)>,
    total: UsageAccumulator,
}

struct ReportAccumulator {
    targets: Vec<Target>,
    targets_by_identity: HashMap<RepositoryIdentity, usize>,
    repositories: Vec<RepositoryAccumulator>,
    models: HashMap<String, ModelAccumulator>,
    sources: Vec<HarnessUsageSource>,
    coverage: Vec<IntegrationCoverage>,
    lookback_days: u16,
    generated_at: i64,
    include_unregistered_projects: bool,
}

impl ReportAccumulator {
    fn new(
        targets: Vec<Target>,
        lookback_days: u16,
        generated_at: i64,
        include_unregistered_projects: bool,
    ) -> Self {
        let mut targets_by_identity = HashMap::new();
        for (index, target) in targets.iter().enumerate() {
            // A repository identity can be registered only once in a healthy
            // workspace.  If old local state contains a duplicate, count it
            // once rather than duplicating provider usage across projects.
            if let Some(identity) = target.identity {
                targets_by_identity.entry(identity).or_insert(index);
            }
        }
        let repositories = (0..targets.len())
            .map(|_| RepositoryAccumulator::default())
            .collect();
        Self {
            targets,
            targets_by_identity,
            repositories,
            models: HashMap::new(),
            sources: Vec::new(),
            coverage: Vec::new(),
            lookback_days,
            generated_at,
            include_unregistered_projects,
        }
    }

    /// Resolve an exact physical workspace to a report target.
    ///
    /// A current-project request must never widen itself based on a provider
    /// path. All Projects is different: after exact Git identity succeeds, it
    /// may show a path-free local-workspace group without creating or restoring
    /// a repository record.
    fn target_index_for_identity(
        &mut self,
        identity: RepositoryIdentity,
        user_id: &str,
    ) -> Option<usize> {
        if let Some(index) = self.targets_by_identity.get(&identity).copied() {
            return Some(index);
        }
        if !self.include_unregistered_projects {
            return None;
        }
        let index = self.targets.len();
        self.targets_by_identity.insert(identity, index);
        self.targets.push(Target {
            repository_id: local_observation_project_id(user_id, identity),
            repository_name: "Local workspace".to_string(),
            identity: Some(identity),
        });
        self.repositories.push(RepositoryAccumulator::default());
        Some(index)
    }

    fn add_scan(&mut self, spec: HarnessSpec, scan: ProviderScan, user_id: &str) -> ScanAcceptance {
        let ProviderScan {
            status,
            records_read,
            files,
        } = scan;
        // A finite scan is deliberately conservative. If it was capped or one
        // source item could not be read, a numeric subtotal must not look like
        // a complete cost for the repository or its parent aggregate.
        let cost_incomplete = matches!(
            status,
            UsageSourceStatus::Partial | UsageSourceStatus::Limited
        );
        let mut acceptance = ScanAcceptance {
            status,
            records_examined: records_read,
            ..ScanAcceptance::default()
        };
        let mut sessions = HashSet::new();
        for mut file in files {
            if cost_incomplete {
                file.mark_cost_incomplete();
            }
            // A transcript names one source session. If it supplies a
            // malformed or conflicting working directory, none of its numeric
            // events can be assigned to a project safely. Dropping the whole
            // session is deliberately stricter than keeping the early events:
            // a later conflict proves the file does not have one stable
            // project binding.
            if file.project_binding_invalid {
                acceptance.unattributed_sessions =
                    acceptance.unattributed_sessions.saturating_add(1);
                acceptance.unattributed_records = acceptance
                    .unattributed_records
                    .saturating_add(file.observed_events());
                continue;
            }
            if file.total.events == 0 {
                acceptance.unattributed_records = acceptance
                    .unattributed_records
                    .saturating_add(file.unattributed_events);
                continue;
            }

            // A source record is admitted only when its recorded working
            // directory resolves to one of the opaque repository targets this
            // command already authorized. Never synthesize an id from a local
            // path and never pool unknown work under an invented project.
            let repository_index = file
                .recorded_cwd
                .as_deref()
                .and_then(repository_match::resolve_identity)
                .and_then(|identity| self.target_index_for_identity(identity, user_id));
            let Some(repository_index) = repository_index else {
                acceptance.unmatched_sessions = acceptance.unmatched_sessions.saturating_add(1);
                acceptance.unmatched_records = acceptance
                    .unmatched_records
                    .saturating_add(file.observed_events());
                continue;
            };
            acceptance.admitted_sessions = acceptance.admitted_sessions.saturating_add(1);
            acceptance.admitted_records = acceptance
                .admitted_records
                .saturating_add(file.total.events);
            acceptance.unattributed_records = acceptance
                .unattributed_records
                .saturating_add(file.unattributed_events);

            let repository = &mut self.repositories[repository_index];
            repository.total.merge(&file.total);
            for (day, total) in &file.daily {
                repository
                    .daily
                    .entry(day.clone())
                    .or_default()
                    .merge(total);
            }
            let harness = repository
                .harnesses
                .entry(spec.id.clone())
                .or_insert_with(|| HarnessAccumulator::new(spec.clone()));
            harness.sessions.insert(file.source_key);
            harness.total.merge(&file.total);
            for (day, total) in file.daily {
                harness.daily.entry(day).or_default().merge(&total);
            }

            for (model_name, acc) in file.models {
                let model_entry =
                    self.models
                        .entry(model_name.clone())
                        .or_insert_with(|| ModelAccumulator {
                            display_name: format_model_display_name(&model_name),
                            harnesses: HashSet::new(),
                            sessions: HashSet::new(),
                            total: UsageAccumulator::default(),
                        });
                model_entry.harnesses.insert(spec.display_name.clone());
                model_entry
                    .sessions
                    .insert((spec.id.clone(), file.source_key));
                model_entry.total.merge(&acc);
            }

            sessions.insert(file.source_key);
        }
        self.sources.push(HarnessUsageSource {
            harness_id: spec.id,
            display_name: spec.display_name,
            status,
            records_read,
            sessions_with_usage: sessions.len() as u64,
        });
        acceptance
    }

    fn finish(mut self) -> CodingHarnessUsageReport {
        self.sources.sort_by(|left, right| {
            left.display_name
                .cmp(&right.display_name)
                .then(left.harness_id.cmp(&right.harness_id))
        });
        self.coverage.sort_by(|left, right| {
            left.display_name
                .cmp(&right.display_name)
                .then(left.integration_id.cmp(&right.integration_id))
        });
        let mut overall = UsageAccumulator::default();
        let mut repositories = Vec::with_capacity(self.targets.len());
        for (target, accumulator) in self.targets.into_iter().zip(self.repositories) {
            overall.merge(&accumulator.total);
            let mut by_harness: Vec<HarnessUsage> = accumulator
                .harnesses
                .into_values()
                .map(|harness| HarnessUsage {
                    harness_id: harness.spec.id,
                    display_name: harness.spec.display_name,
                    sessions_with_usage: harness.sessions.len() as u64,
                    summary: harness.total.summary(),
                    daily: daily(harness.daily),
                })
                .collect();
            by_harness.sort_by(|left, right| left.display_name.cmp(&right.display_name));
            repositories.push(RepositoryUsage {
                repository_id: target.repository_id,
                repository_name: target.repository_name,
                summary: accumulator.total.summary(),
                by_harness,
                daily: daily(accumulator.daily),
            });
        }
        repositories.sort_by(|left, right| {
            right
                .summary
                .total_tokens
                .cmp(&left.summary.total_tokens)
                .then(left.repository_name.cmp(&right.repository_name))
        });

        let mut models: Vec<ModelUsage> = self
            .models
            .into_iter()
            .map(|(model_id, acc)| {
                let mut harnesses: Vec<String> = acc.harnesses.into_iter().collect();
                harnesses.sort();
                ModelUsage {
                    model_id,
                    display_name: acc.display_name,
                    harnesses,
                    sessions_with_usage: acc.sessions.len() as u64,
                    summary: acc.total.summary(),
                }
            })
            .collect();
        models.sort_by(|left, right| {
            right
                .summary
                .total_tokens
                .cmp(&left.summary.total_tokens)
                .then(left.display_name.cmp(&right.display_name))
        });

        CodingHarnessUsageReport {
            generated_at: self.generated_at,
            lookback_days: self.lookback_days,
            summary: overall.summary(),
            repositories,
            models,
            sources: self.sources,
            coverage: self.coverage,
        }
    }
}

#[derive(Default)]
struct ScanAcceptance {
    status: UsageSourceStatus,
    records_examined: u64,
    admitted_records: u64,
    admitted_sessions: u64,
    unmatched_records: u64,
    unmatched_sessions: u64,
    /// Usage records the reader saw but could not safely bind to a single
    /// source working directory.
    unattributed_records: u64,
    unattributed_sessions: u64,
}

fn coverage_from_scan(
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

fn unsupported_coverage(integration: &EnabledIntegration) -> IntegrationCoverage {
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

fn unavailable_coverage(integration: &EnabledIntegration) -> IntegrationCoverage {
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

fn daily(days: BTreeMap<String, UsageAccumulator>) -> Vec<DailyUsage> {
    days.into_iter()
        .map(|(day, total)| DailyUsage {
            day,
            summary: total.summary(),
        })
        .collect()
}

fn format_model_display_name(model: &str) -> String {
    let clean = model.trim();
    if clean.is_empty() {
        return "Unknown Model".to_string();
    }
    let after_slash = clean.split('/').next_back().unwrap_or(clean);
    after_slash.to_string()
}

struct ProviderScan {
    status: UsageSourceStatus,
    records_read: u64,
    files: Vec<FileUsage>,
}

impl Default for ProviderScan {
    fn default() -> Self {
        Self {
            status: UsageSourceStatus::Available,
            records_read: 0,
            files: Vec::new(),
        }
    }
}

#[derive(Default)]
struct FileUsage {
    source_key: u64,
    recorded_cwd: Option<PathBuf>,
    /// A source session supplied an invalid or conflicting working directory.
    /// Its observations cannot be attributed to any project.
    project_binding_invalid: bool,
    /// Valid in-window numeric events seen before source working-directory
    /// evidence, or after that evidence became invalid.
    unattributed_events: u64,
    current_model: Option<String>,
    total: UsageAccumulator,
    daily: BTreeMap<String, UsageAccumulator>,
    models: HashMap<String, UsageAccumulator>,
}

impl FileUsage {
    fn record(&mut self, timestamp: i64, cutoff_timestamp: i64, usage: ParsedUsage) {
        // A usage event cannot be attributed after the fact. The source must
        // have established a valid working directory before this event and the
        // event must be inside the requested local calendar window.
        if timestamp < cutoff_timestamp || !has_usable_usage_timestamp(timestamp) {
            return;
        }
        if self.project_binding_invalid || self.recorded_cwd.is_none() {
            self.unattributed_events = self.unattributed_events.saturating_add(1);
            return;
        }
        let Some(day) = day(timestamp) else {
            return;
        };
        self.total.add(usage.clone());
        self.daily.entry(day).or_default().add(usage.clone());
        let model_name = self.current_model.as_deref().unwrap_or("unknown");
        self.models
            .entry(model_name.to_string())
            .or_default()
            .add(usage);
    }

    fn mark_cost_incomplete(&mut self) {
        self.total.mark_cost_incomplete();
        for daily in self.daily.values_mut() {
            daily.mark_cost_incomplete();
        }
        for model in self.models.values_mut() {
            model.mark_cost_incomplete();
        }
    }

    fn observed_events(&self) -> u64 {
        self.total.events.saturating_add(self.unattributed_events)
    }
}

#[derive(Clone)]
struct ParsedUsage {
    input_tokens: u64,
    output_tokens: u64,
    cached_read_tokens: u64,
    cached_write_tokens: u64,
    reasoning_tokens: u64,
    total_tokens: u64,
    cost_microusd: Option<u64>,
}

impl ParsedUsage {
    fn from_fields(
        input_tokens: u64,
        output_tokens: u64,
        cached_read_tokens: u64,
        cached_write_tokens: u64,
        reasoning_tokens: u64,
        total_tokens: Option<u64>,
        cost_microusd: Option<u64>,
    ) -> Self {
        Self {
            input_tokens,
            output_tokens,
            cached_read_tokens,
            cached_write_tokens,
            reasoning_tokens,
            // Provider total is authoritative when supplied because providers
            // disagree on whether cache writes are part of billable input.
            total_tokens: total_tokens
                .unwrap_or_else(|| input_tokens.saturating_add(output_tokens)),
            cost_microusd,
        }
    }
}

#[derive(Clone, Copy)]
enum JsonlProvider {
    Codex,
    ClaudeCode,
    Pi,
}

impl JsonlProvider {
    /// Whether a record large enough to be skipped could also carry usage.
    ///
    /// Codex writes usage in a dedicated `token_usage_record` that holds only a
    /// few integers, so a record big enough to exceed the per-record cap is
    /// always non-numeric content and skipping it loses no usage. Claude Code
    /// and Pi embed usage inside the assistant message alongside its full text,
    /// so an oversized record there may carry usage and must mark the file
    /// partial rather than claim a complete numeric total.
    fn usage_can_be_oversized(self) -> bool {
        match self {
            JsonlProvider::Codex => false,
            JsonlProvider::ClaudeCode | JsonlProvider::Pi => true,
        }
    }
}

fn scan_jsonl_provider(
    root: PathBuf,
    provider: JsonlProvider,
    cutoff_timestamp: i64,
) -> ProviderScan {
    let mut scan = ProviderScan::default();
    let root_metadata = match fs::metadata(&root) {
        Ok(metadata) if metadata.is_dir() => metadata,
        Ok(_) => {
            scan.status = UsageSourceStatus::Partial;
            return scan;
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            scan.status = UsageSourceStatus::Absent;
            return scan;
        }
        Err(_) => {
            scan.status = UsageSourceStatus::Unavailable;
            return scan;
        }
    };
    let _ = root_metadata;
    scan.status = UsageSourceStatus::Available;
    let deadline = Instant::now() + PROVIDER_DEADLINE;
    let mut stack = vec![(root, 0usize)];
    let mut candidates = 0usize;
    let mut incomplete = false;
    let mut limited = false;

    while let Some((directory, depth)) = stack.pop() {
        if Instant::now() >= deadline {
            scan.status = UsageSourceStatus::Limited;
            break;
        }
        let entries = match fs::read_dir(&directory) {
            Ok(entries) => entries,
            Err(_) => {
                incomplete = true;
                continue;
            }
        };
        let mut directories = Vec::new();
        let mut files = Vec::new();
        for entry in entries.flatten() {
            if directories.len() + files.len() >= MAX_DIRECTORY_ENTRIES {
                scan.status = UsageSourceStatus::Limited;
                break;
            }
            let Ok(kind) = entry.file_type() else {
                incomplete = true;
                continue;
            };
            // FileType is deliberately used instead of metadata so symlinks
            // cannot lead this fixed-root reader outside the provider root.
            if kind.is_dir() {
                directories.push(entry.path());
            } else if kind.is_file() {
                files.push(entry.path());
            }
        }
        if scan.status == UsageSourceStatus::Limited {
            break;
        }
        directories.sort();
        files.sort_by(|left, right| right.cmp(left));
        if depth < MAX_SCAN_DEPTH {
            for directory in directories {
                stack.push((directory, depth + 1));
            }
        }
        for file in files {
            if candidates >= MAX_FILES_PER_PROVIDER || Instant::now() >= deadline {
                scan.status = UsageSourceStatus::Limited;
                break;
            }
            let Some(name) = file.file_name().and_then(|name| name.to_str()) else {
                incomplete = true;
                continue;
            };
            if !is_candidate(provider, name) {
                continue;
            }
            candidates += 1;
            match parse_jsonl_usage(
                &file,
                candidates as u64,
                provider,
                cutoff_timestamp,
                deadline,
            ) {
                Some(parsed) => {
                    let file_usage = parsed.usage;
                    scan.records_read = scan
                        .records_read
                        .saturating_add(file_usage.observed_events());
                    scan.files.push(file_usage);
                    match parsed.status {
                        JsonlFileStatus::Complete => {}
                        JsonlFileStatus::Partial => incomplete = true,
                        JsonlFileStatus::Limited => limited = true,
                    }
                }
                None => incomplete = true,
            }
            if Instant::now() >= deadline || candidates >= MAX_FILES_PER_PROVIDER {
                scan.status = UsageSourceStatus::Limited;
                break;
            }
        }
        if scan.status == UsageSourceStatus::Limited {
            break;
        }
    }
    if scan.status == UsageSourceStatus::Available {
        scan.status = if limited {
            UsageSourceStatus::Limited
        } else if incomplete {
            UsageSourceStatus::Partial
        } else {
            UsageSourceStatus::Available
        };
    }
    scan
}

fn is_candidate(provider: JsonlProvider, file_name: &str) -> bool {
    match provider {
        JsonlProvider::Codex | JsonlProvider::ClaudeCode => {
            file_name.ends_with(".jsonl") && !file_name.contains(".settings.")
        }
        JsonlProvider::Pi => {
            !file_name.starts_with('.')
                && !file_name.ends_with(".tmp")
                && !file_name.ends_with(".bak")
        }
    }
}

#[derive(Clone, Copy)]
enum JsonlFileStatus {
    Complete,
    Partial,
    Limited,
}

struct JsonlFileParse {
    usage: FileUsage,
    status: JsonlFileStatus,
}

enum JsonlRecord {
    End,
    Record,
    Oversized,
    Limited,
}

/// Read exactly one JSONL record without ever allocating for an arbitrary
/// line. The source can contain large prompts or tool results, neither of
/// which is required to account for later numeric usage records.
fn read_bounded_jsonl_record(
    reader: &mut impl BufRead,
    record: &mut Vec<u8>,
    deadline: Instant,
) -> std::io::Result<JsonlRecord> {
    record.clear();
    let mut oversized = false;

    loop {
        if Instant::now() >= deadline {
            return Ok(JsonlRecord::Limited);
        }
        let (consumed, terminated, overflowed) = {
            let available = reader.fill_buf()?;
            if available.is_empty() {
                return Ok(if oversized {
                    JsonlRecord::Oversized
                } else if record.is_empty() {
                    JsonlRecord::End
                } else {
                    JsonlRecord::Record
                });
            }
            let newline = available.iter().position(|byte| *byte == b'\n');
            let consumed = newline.map_or(available.len(), |index| index + 1);
            let overflowed =
                oversized || record.len().saturating_add(consumed) > MAX_JSONL_RECORD_BYTES;
            if !overflowed {
                record.extend_from_slice(&available[..consumed]);
            }
            (consumed, newline.is_some(), overflowed)
        };
        reader.consume(consumed);
        if overflowed {
            oversized = true;
            record.clear();
        }
        if terminated {
            return Ok(if oversized {
                JsonlRecord::Oversized
            } else {
                JsonlRecord::Record
            });
        }
    }
}

fn parse_jsonl_usage(
    path: &Path,
    source_key: u64,
    provider: JsonlProvider,
    cutoff_timestamp: i64,
    deadline: Instant,
) -> Option<JsonlFileParse> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file);
    let mut record = Vec::with_capacity(8 * 1024);
    let mut file_usage = FileUsage {
        source_key,
        ..FileUsage::default()
    };
    let mut status = JsonlFileStatus::Complete;

    for _ in 0..MAX_RECORDS_PER_FILE {
        match read_bounded_jsonl_record(&mut reader, &mut record, deadline) {
            Ok(JsonlRecord::End) => {
                return Some(JsonlFileParse {
                    usage: file_usage,
                    status,
                });
            }
            Ok(JsonlRecord::Record) => {}
            Ok(JsonlRecord::Oversized) => {
                // A record too large to read cannot be inspected, so only
                // downgrade completeness when this provider can carry usage
                // inside such a record. Otherwise the skipped record is known
                // non-numeric content and every usage total stays complete.
                if provider.usage_can_be_oversized() {
                    status = JsonlFileStatus::Partial;
                }
                continue;
            }
            Ok(JsonlRecord::Limited) => {
                return Some(JsonlFileParse {
                    usage: file_usage,
                    status: JsonlFileStatus::Limited,
                });
            }
            Err(_) => {
                return Some(JsonlFileParse {
                    usage: file_usage,
                    status: JsonlFileStatus::Partial,
                });
            }
        }
        let Ok(record) = serde_json::from_slice::<Value>(&record) else {
            status = JsonlFileStatus::Partial;
            continue;
        };
        match provider {
            JsonlProvider::Codex => parse_codex_record(&record, &mut file_usage, cutoff_timestamp),
            JsonlProvider::ClaudeCode => {
                parse_claude_record(&record, &mut file_usage, cutoff_timestamp)
            }
            JsonlProvider::Pi => parse_pi_record(&record, &mut file_usage, cutoff_timestamp),
        }
    }
    Some(JsonlFileParse {
        usage: file_usage,
        status: JsonlFileStatus::Limited,
    })
}

fn parse_codex_record(record: &Value, file: &mut FileUsage, cutoff_timestamp: i64) {
    let record_type = record.get("type").and_then(Value::as_str);
    if record_type == Some("session_meta") {
        record_working_directory(file, record.pointer("/payload/cwd"));
        return;
    }
    // Track current active model from turn_context, payload.model, or world_state
    record_model(
        file,
        record
            .pointer("/payload/turn_context/model")
            .or_else(|| record.pointer("/payload/model"))
            .or_else(|| record.pointer("/payload/state/model"))
            .or_else(|| record.pointer("/payload/collaboration_mode/settings/model"))
            .and_then(Value::as_str),
    );
    if record_type != Some("token_usage_record") {
        return;
    }
    let Some(timestamp) = timestamp(record) else {
        return;
    };
    let Some(usage) = record.pointer("/payload/usage") else {
        return;
    };
    let input = number(usage, "input_tokens");
    let output = number(usage, "output_tokens");
    let cached_read = number(usage, "cached_input_tokens");
    let cache_write = number(usage, "cache_write_input_tokens");
    let parsed = ParsedUsage::from_fields(
        input,
        output,
        cached_read,
        cache_write,
        number(usage, "reasoning_output_tokens"),
        number_optional(usage, "total_tokens"),
        None,
    );
    file.record(timestamp, cutoff_timestamp, parsed);
}

fn parse_claude_record(record: &Value, file: &mut FileUsage, cutoff_timestamp: i64) {
    record_working_directory(file, record.get("cwd"));
    if record.get("type").and_then(Value::as_str) != Some("assistant") {
        return;
    }
    record_model(
        file,
        record
            .pointer("/message/model")
            .or_else(|| record.get("model"))
            .and_then(Value::as_str),
    );
    let Some(timestamp) = timestamp(record) else {
        return;
    };
    // Claude Code records the provider response under `message`.  Accept the
    // older top-level shape only for backward-compatible local history.
    let Some(usage) = record
        .pointer("/message/usage")
        .or_else(|| record.get("usage"))
    else {
        return;
    };
    let cache_write = number_optional(usage, "cache_creation_input_tokens").unwrap_or_else(|| {
        usage
            .get("cache_creation")
            .map(|cache| {
                number(cache, "ephemeral_1h_input_tokens")
                    .saturating_add(number(cache, "ephemeral_5m_input_tokens"))
            })
            .unwrap_or(0)
    });
    let input_tokens = number(usage, "input_tokens");
    let output_tokens = number(usage, "output_tokens");
    let cached_read_tokens = number(usage, "cache_read_input_tokens");
    let total_tokens = input_tokens
        .saturating_add(output_tokens)
        .saturating_add(cached_read_tokens)
        .saturating_add(cache_write);
    let parsed = ParsedUsage::from_fields(
        input_tokens,
        output_tokens,
        cached_read_tokens,
        cache_write,
        0,
        Some(total_tokens),
        None,
    );
    file.record(timestamp, cutoff_timestamp, parsed);
}

fn parse_pi_record(record: &Value, file: &mut FileUsage, cutoff_timestamp: i64) {
    if record.get("type").and_then(Value::as_str) == Some("session") {
        let supported_version = record
            .get("version")
            .and_then(Value::as_u64)
            .is_none_or(|version| version <= 3);
        if supported_version {
            record_working_directory(file, record.get("cwd"));
        }
        return;
    }
    if record.get("type").and_then(Value::as_str) != Some("message")
        || record.pointer("/message/role").and_then(Value::as_str) != Some("assistant")
    {
        return;
    }
    record_model(
        file,
        record
            .pointer("/message/model")
            .or_else(|| record.get("model"))
            .and_then(Value::as_str),
    );
    let Some(timestamp) = timestamp(record) else {
        return;
    };
    let Some(usage) = record
        .get("usage")
        .or_else(|| record.pointer("/message/usage"))
    else {
        return;
    };
    let input = number(usage, "input");
    let output = number(usage, "output");
    let cache_read = number(usage, "cacheRead");
    let cache_write = number(usage, "cacheWrite");
    let cost = cost_microusd(usage.pointer("/cost/total"));
    let parsed = ParsedUsage::from_fields(
        input,
        output,
        cache_read,
        cache_write,
        number(usage, "reasoning"),
        number_optional(usage, "totalTokens"),
        cost,
    );
    file.record(timestamp, cutoff_timestamp, parsed);
}

fn scan_opencode(home: &Path, cutoff_timestamp: i64) -> ProviderScan {
    let path = opencode::db_path(home);
    let deadline = Instant::now() + PROVIDER_DEADLINE;
    match fs::metadata(&path) {
        Ok(metadata) if metadata.is_file() => {}
        Ok(_) => {
            return ProviderScan {
                status: UsageSourceStatus::Partial,
                ..ProviderScan::default()
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return ProviderScan {
                status: UsageSourceStatus::Absent,
                ..ProviderScan::default()
            }
        }
        Err(_) => {
            return ProviderScan {
                status: UsageSourceStatus::Unavailable,
                ..ProviderScan::default()
            }
        }
    }
    if File::open(&path).is_err() {
        return ProviderScan {
            status: UsageSourceStatus::Unavailable,
            ..ProviderScan::default()
        };
    }
    if Instant::now() >= deadline {
        return ProviderScan {
            status: UsageSourceStatus::Limited,
            ..ProviderScan::default()
        };
    }
    let connection = match Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY) {
        Ok(connection) => connection,
        Err(_) => {
            return ProviderScan {
                status: UsageSourceStatus::Unavailable,
                ..ProviderScan::default()
            }
        }
    };
    if connection.busy_timeout(Duration::from_millis(500)).is_err() {
        return ProviderScan {
            status: UsageSourceStatus::Unavailable,
            ..ProviderScan::default()
        };
    }
    // Lock waits and query execution are separate failure modes. The database
    // deadline must govern both, otherwise a pathological sort can hold the
    // refresh worker past the product's finite-scan contract.
    connection.progress_handler(10_000, Some(move || Instant::now() >= deadline));
    let mut statement = match connection.prepare(
        "SELECT directory, session_id, time_created, data FROM ( \
           SELECT CASE WHEN length(s.directory) BETWEEN 1 AND ?1 THEN s.directory END AS directory, \
                  CASE WHEN length(p.session_id) BETWEEN 1 AND ?2 THEN p.session_id END AS session_id, \
                  p.time_created AS time_created, \
                  CASE WHEN length(p.data) <= ?3 THEN p.data END AS data \
           FROM part AS p JOIN session AS s ON s.id=p.session_id \
           ORDER BY p.time_created DESC LIMIT ?4 \
         ) ORDER BY time_created ASC",
    ) {
        Ok(statement) => statement,
        Err(error) => {
            return ProviderScan {
                status: if sqlite_query_was_interrupted(&error) {
                    UsageSourceStatus::Limited
                } else {
                    UsageSourceStatus::Unavailable
                },
                ..ProviderScan::default()
            }
        }
    };
    let rows = match statement.query_map(
        params![
            MAX_DATABASE_DIRECTORY_BYTES as i64,
            MAX_DATABASE_SESSION_ID_BYTES as i64,
            MAX_DATABASE_PART_BYTES as i64,
            MAX_FILES_PER_PROVIDER as i64 + 1
        ],
        |row| {
            Ok((
                row.get::<_, Option<String>>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<i64>>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        },
    ) {
        Ok(rows) => rows,
        Err(error) => {
            return ProviderScan {
                status: if sqlite_query_was_interrupted(&error) {
                    UsageSourceStatus::Limited
                } else {
                    UsageSourceStatus::Unavailable
                },
                ..ProviderScan::default()
            }
        }
    };

    let mut sessions: HashMap<String, FileUsage> = HashMap::new();
    let mut next_source_key = 0u64;
    let mut scan = ProviderScan {
        status: UsageSourceStatus::Available,
        ..ProviderScan::default()
    };
    for (index, row) in rows.enumerate() {
        if Instant::now() >= deadline {
            scan.status = UsageSourceStatus::Limited;
            break;
        }
        if index >= MAX_FILES_PER_PROVIDER {
            scan.status = UsageSourceStatus::Limited;
            break;
        }
        let (directory, session_id, created_ms, data) = match row {
            Ok((Some(directory), Some(session_id), Some(created_ms), Some(data))) => {
                (directory, session_id, created_ms, data)
            }
            Ok(_) => {
                scan.status = UsageSourceStatus::Partial;
                continue;
            }
            Err(error) if sqlite_query_was_interrupted(&error) => {
                scan.status = UsageSourceStatus::Limited;
                break;
            }
            Err(_) => {
                scan.status = UsageSourceStatus::Partial;
                continue;
            }
        };
        let Some(session_id) = opencode::validated_session_id(&session_id) else {
            scan.status = UsageSourceStatus::Partial;
            continue;
        };
        let directory = PathBuf::from(directory);
        if !directory.is_absolute() {
            scan.status = UsageSourceStatus::Partial;
            continue;
        }
        let Ok(part) = serde_json::from_str::<Value>(&data) else {
            scan.status = UsageSourceStatus::Partial;
            continue;
        };
        let Some(tokens) = part.get("tokens") else {
            continue;
        };
        let timestamp = created_ms.div_euclid(1_000);
        if !has_usable_usage_timestamp(timestamp) {
            scan.status = UsageSourceStatus::Partial;
            continue;
        }
        if timestamp < cutoff_timestamp {
            continue;
        }
        let input = number(tokens, "input");
        let output = number(tokens, "output");
        let cache_read = tokens
            .get("cache")
            .map(|cache| number(cache, "read"))
            .unwrap_or(0);
        let cache_write = tokens
            .get("cache")
            .map(|cache| number(cache, "write"))
            .unwrap_or(0);
        let cost = cost_microusd(part.get("cost"));
        let parsed = ParsedUsage::from_fields(
            input,
            output,
            cache_read,
            cache_write,
            number(tokens, "reasoning"),
            number_optional(tokens, "total"),
            cost,
        );
        let key = session_id.to_string();
        if !sessions.contains_key(&key) {
            next_source_key = next_source_key.saturating_add(1);
            sessions.insert(
                key.clone(),
                FileUsage {
                    source_key: next_source_key,
                    recorded_cwd: Some(directory),
                    ..FileUsage::default()
                },
            );
        }
        let Some(file) = sessions.get_mut(&key) else {
            continue;
        };
        record_model(
            file,
            part.get("model")
                .or_else(|| part.get("modelID"))
                .and_then(Value::as_str),
        );
        file.record(timestamp, cutoff_timestamp, parsed);
    }
    scan.records_read = sessions.values().map(FileUsage::observed_events).sum();
    scan.files = sessions.into_values().collect();
    scan
}

fn sqlite_query_was_interrupted(error: &Error) -> bool {
    matches!(
        error,
        Error::SqliteFailure(sqlite, _) if sqlite.code == ErrorCode::OperationInterrupted
    )
}

fn absolute_path(value: Option<&Value>) -> Option<PathBuf> {
    let value = value?.as_str()?;
    if value.is_empty() || value.len() > MAX_DATABASE_DIRECTORY_BYTES {
        return None;
    }
    let path = PathBuf::from(value);
    path.is_absolute().then_some(path)
}

/// A source file names one session.  Accepting a later directory would let a
/// malformed record re-attribute earlier numeric usage to another project.
fn record_working_directory(file: &mut FileUsage, raw: Option<&Value>) {
    let Some(raw) = raw else {
        return;
    };
    let Some(directory) = absolute_path(Some(raw)) else {
        file.project_binding_invalid = true;
        return;
    };
    match &file.recorded_cwd {
        None => file.recorded_cwd = Some(directory),
        Some(existing) if existing != &directory => file.project_binding_invalid = true,
        Some(_) => {}
    }
}

/// Preserve a source-reported model identifier for presentation only.
///
/// This never selects a pricing table or makes a billing claim. Empty values
/// do not erase the last valid model observed in the same session.
fn record_model(file: &mut FileUsage, model: Option<&str>) {
    let Some(model) = model.and_then(sanitize_display_text) else {
        return;
    };
    file.current_model = Some(model);
}

fn timestamp(record: &Value) -> Option<i64> {
    let value = record.get("timestamp")?.as_str()?;
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|timestamp| timestamp.timestamp())
}

/// Reject timestamp sentinels and implausible future values before they can
/// become a date bucket or a usage total.
fn has_usable_usage_timestamp(timestamp: i64) -> bool {
    let latest = Utc::now().timestamp();
    (MIN_USABLE_UNIX_SECONDS..=latest).contains(&timestamp)
}

fn day(timestamp: i64) -> Option<String> {
    DateTime::<Utc>::from_timestamp(timestamp, 0)
        .map(|time| time.with_timezone(&Local).date_naive().to_string())
}

fn number(record: &Value, key: &str) -> u64 {
    number_optional(record, key).unwrap_or(0)
}

fn number_optional(record: &Value, key: &str) -> Option<u64> {
    record.get(key).and_then(Value::as_u64).or_else(|| {
        record
            .get(key)
            .and_then(Value::as_i64)
            .and_then(|value| u64::try_from(value).ok())
    })
}

fn cost_microusd(value: Option<&Value>) -> Option<u64> {
    const MAX_COST_USD: f64 = 1_000_000.0;
    let value = value?.as_f64()?;
    (value.is_finite() && (0.0..=MAX_COST_USD).contains(&value))
        .then(|| (value * 1_000_000.0).round() as u64)
}

/// The command accepts a limited historical range so a malformed renderer
/// caller cannot request an unbounded account scan.
pub fn valid_lookback_days(days: u16) -> bool {
    (1..=MAX_LOOKBACK_DAYS).contains(&days)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn value(source: &str) -> Value {
        serde_json::from_str(source).expect("fixture parses")
    }

    fn temporary_directory(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!("exec-usage-{label}-{}", uuid::Uuid::new_v4()))
    }

    fn repository(path: &Path) -> Repository {
        Repository {
            id: "repository-1".into(),
            name: "Project".into(),
            path: path.to_string_lossy().into_owned(),
            base_branch: "main".into(),
            origin: "local".into(),
            remote_url: None,
            color: None,
            avatar_url: None,
            created_at: 0,
            updated_at: 0,
        }
    }

    fn enabled(ids: &[&str]) -> Vec<EnabledIntegration> {
        ids.iter()
            .map(|id| {
                let (session_source, usage_source) = super::super::integrations::capabilities(id);
                EnabledIntegration {
                    id: (*id).to_string(),
                    display_name: (*id).to_string(),
                    session_source,
                    usage_source,
                }
            })
            .collect()
    }

    #[test]
    fn codex_uses_incremental_usage_not_cumulative_snapshots() {
        let mut file = FileUsage {
            recorded_cwd: Some(PathBuf::from("/tmp/project")),
            ..FileUsage::default()
        };
        parse_codex_record(
            &value(
                r#"{"type":"token_usage_record","timestamp":"2026-09-08T12:10:00Z","payload":{"usage":{"input_tokens":10,"cached_input_tokens":2,"cache_write_input_tokens":3,"output_tokens":4,"reasoning_output_tokens":1,"total_tokens":14},"thread_token_usage":{"input_tokens":10,"output_tokens":4,"total_tokens":14}}}"#,
            ),
            &mut file,
            0,
        );
        parse_codex_record(
            &value(
                r#"{"type":"token_usage_record","timestamp":"2026-09-08T12:11:00Z","payload":{"usage":{"input_tokens":5,"cached_input_tokens":4,"cache_write_input_tokens":1,"output_tokens":2,"reasoning_output_tokens":0,"total_tokens":7},"thread_token_usage":{"input_tokens":15,"output_tokens":6,"total_tokens":21}}}"#,
            ),
            &mut file,
            0,
        );
        assert_eq!(file.total.input_tokens, 15);
        assert_eq!(file.total.output_tokens, 6);
        assert_eq!(file.total.total_tokens, 21);
        assert_eq!(file.total.cached_read_tokens, 6);
    }

    #[test]
    fn usage_before_workspace_evidence_is_not_retroactively_attributed() {
        let mut file = FileUsage::default();
        file.record(
            Utc::now().timestamp(),
            0,
            ParsedUsage::from_fields(10, 5, 0, 0, 0, Some(15), None),
        );
        record_working_directory(&mut file, Some(&value(r#""/tmp/project""#)));

        assert_eq!(file.total.total_tokens, 0);
        assert!(!has_usable_usage_timestamp(
            Utc::now().timestamp().saturating_add(1)
        ));
    }

    #[test]
    fn conflicting_workspace_evidence_drops_the_entire_usage_session() {
        let timestamp = Utc::now().timestamp();
        let mut file = FileUsage::default();
        record_working_directory(&mut file, Some(&value(r#""/tmp/first""#)));
        file.record(
            timestamp,
            0,
            ParsedUsage::from_fields(10, 5, 0, 0, 0, Some(15), None),
        );
        record_working_directory(&mut file, Some(&value(r#""/tmp/second""#)));

        let mut accumulator = ReportAccumulator::new(Vec::new(), 7, timestamp, false);
        let acceptance = accumulator.add_scan(
            HarnessSpec {
                id: "codex".to_string(),
                display_name: "Codex".to_string(),
            },
            ProviderScan {
                status: UsageSourceStatus::Available,
                records_read: file.observed_events(),
                files: vec![file],
            },
            "user-1",
        );
        let coverage = coverage_from_scan(&enabled(&["codex"]).remove(0), acceptance);

        assert_eq!(coverage.state, CoverageState::Partial);
        assert_eq!(coverage.records_admitted, 0);
        assert_eq!(accumulator.finish().summary.total_tokens, 0);
    }

    #[test]
    fn pi_preserves_reported_cost_and_cache_fields() {
        let mut file = FileUsage::default();
        parse_pi_record(
            &value(r#"{"type":"session","version":3,"cwd":"/tmp/project"}"#),
            &mut file,
            0,
        );
        parse_pi_record(
            &value(
                r#"{"type":"message","timestamp":"2026-09-08T12:10:00Z","message":{"role":"assistant","model":"pi-model"},"usage":{"input":10,"output":4,"cacheRead":2,"cacheWrite":3,"reasoning":1,"totalTokens":17,"cost":{"total":0.0123456}}}"#,
            ),
            &mut file,
            0,
        );
        assert_eq!(file.total.total_tokens, 17);
        assert_eq!(file.total.cached_write_tokens, 3);
        assert_eq!(file.total.cost_microusd, 12_346);
        assert_eq!(file.current_model.as_deref(), Some("pi-model"));
        assert_eq!(
            file.total.summary().cost.accuracy,
            UsageCostAccuracy::HarnessReported
        );
    }

    #[test]
    fn claude_records_tokens_without_inferred_cost() {
        let mut file = FileUsage::default();
        parse_claude_record(
            &value(
                r#"{"type":"assistant","cwd":"/tmp/project","timestamp":"2026-09-08T12:10:00Z","message":{"model":"claude-3-5-sonnet","usage":{"input_tokens":100000,"output_tokens":20000,"cache_read_input_tokens":50000,"cache_creation_input_tokens":10000}}}"#,
            ),
            &mut file,
            0,
        );
        assert_eq!(file.total.total_tokens, 180_000);
        assert_eq!(file.current_model.as_deref(), Some("claude-3-5-sonnet"));
        assert_eq!(
            file.total.summary().cost.accuracy,
            UsageCostAccuracy::Unavailable
        );
        assert_eq!(file.total.summary().cost.cost_usd, None);
    }

    #[test]
    fn partial_cost_is_never_mislabeled_as_complete() {
        let mut aggregate = UsageAccumulator::default();
        aggregate.add(ParsedUsage::from_fields(
            1,
            1,
            0,
            0,
            0,
            Some(2),
            Some(1_000),
        ));
        aggregate.add(ParsedUsage::from_fields(1, 1, 0, 0, 0, Some(2), None));
        let cost = aggregate.summary().cost;
        assert_eq!(cost.cost_usd, Some(0.001));
        assert_eq!(cost.accuracy, UsageCostAccuracy::Partial);
    }

    #[test]
    fn capped_scan_cost_is_never_mislabeled_as_complete() {
        let mut aggregate = UsageAccumulator::default();
        aggregate.add(ParsedUsage::from_fields(
            1,
            1,
            0,
            0,
            0,
            Some(2),
            Some(1_000),
        ));
        aggregate.mark_cost_incomplete();
        let cost = aggregate.summary().cost;
        assert_eq!(cost.cost_usd, Some(0.001));
        assert_eq!(cost.accuracy, UsageCostAccuracy::Partial);
    }

    #[test]
    fn lookback_is_finite() {
        assert!(valid_lookback_days(7));
        assert!(valid_lookback_days(365));
        assert!(!valid_lookback_days(0));
    }

    #[test]
    fn report_matches_a_codex_session_to_its_repository_without_returning_a_path() {
        let root = temporary_directory("codex-report");
        let project = root.join("project");
        let home = root.join("home");
        fs::create_dir_all(project.join(".git")).expect("git directory");
        let sessions = home.join(".codex/sessions/2026/09/09");
        fs::create_dir_all(&sessions).expect("session directory");
        let timestamp = Utc::now().to_rfc3339();
        fs::write(
            sessions.join("rollout.jsonl"),
            format!(
                "{{\"type\":\"session_meta\",\"payload\":{{\"cwd\":\"{}\"}}}}\n{{\"type\":\"token_usage_record\",\"timestamp\":\"{timestamp}\",\"payload\":{{\"usage\":{{\"input_tokens\":10,\"cached_input_tokens\":2,\"cache_write_input_tokens\":3,\"output_tokens\":4,\"reasoning_output_tokens\":1,\"total_tokens\":14}}}}}}\n",
                project.display()
            ),
        )
        .expect("session file");

        let report = CodingHarnessUsageService::new().report(
            &home,
            "user-1",
            vec![repository(&project)],
            enabled(&["codex"]),
            7,
            UsageProjectionScope::CurrentProject,
        );
        let project_report = report.repositories.first().expect("repository report");
        assert_eq!(project_report.summary.input_tokens, 10);
        assert_eq!(project_report.summary.cached_read_tokens, 2);
        assert_eq!(project_report.summary.cost.cost_usd, None);
        assert_eq!(project_report.by_harness[0].harness_id, "codex");
        let serialized = serde_json::to_string(&report).expect("serialized report");
        assert!(!serialized.contains(&project.to_string_lossy().to_string()));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn oversized_jsonl_file_does_not_hide_later_valid_usage() {
        let root = temporary_directory("oversized-jsonl");
        let project = root.join("project");
        let home = root.join("home");
        fs::create_dir_all(project.join(".git")).expect("git directory");
        let sessions = home.join(".codex/sessions/2026/09/11");
        fs::create_dir_all(&sessions).expect("session directory");

        // Scanner order is newest lexical name first. This sparse source file
        // recreates a long-lived transcript without putting a large fixture in
        // the repository. Before the fix it stopped the provider before the
        // valid session below was considered.
        let oversized =
            fs::File::create(sessions.join("z-oversized.jsonl")).expect("oversized transcript");
        oversized
            .set_len(MAX_DATABASE_PART_BYTES + 1)
            .expect("sparse transcript length");
        drop(oversized);

        let timestamp = Utc::now().to_rfc3339();
        fs::write(
            sessions.join("a-valid.jsonl"),
            format!(
                "{{\"type\":\"session_meta\",\"payload\":{{\"cwd\":\"{}\"}}}}\n{{\"type\":\"token_usage_record\",\"timestamp\":\"{timestamp}\",\"payload\":{{\"usage\":{{\"input_tokens\":10,\"cached_input_tokens\":2,\"cache_write_input_tokens\":3,\"output_tokens\":4,\"reasoning_output_tokens\":1,\"total_tokens\":14}}}}}}\n",
                project.display()
            ),
        )
        .expect("valid transcript");

        let report = CodingHarnessUsageService::new().report(
            &home,
            "user-1",
            vec![repository(&project)],
            enabled(&["codex"]),
            7,
            UsageProjectionScope::CurrentProject,
        );

        // The later valid session is still counted, and Codex stays Ready: an
        // oversized Codex record is never a token_usage_record, so skipping it
        // hides no usage and must not claim activity may be missing.
        assert_eq!(report.summary.total_tokens, 14);
        let coverage = report.coverage.first().expect("Codex coverage");
        assert_eq!(coverage.state, CoverageState::Ready);
        assert_eq!(coverage.records_admitted, 1);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn report_reads_opencode_cost_from_the_read_only_local_database() {
        let root = temporary_directory("opencode-report");
        let project = root.join("project");
        let home = root.join("home");
        fs::create_dir_all(project.join(".git")).expect("git directory");
        let database_path = home.join(".local/share/opencode/opencode.db");
        fs::create_dir_all(database_path.parent().expect("database parent"))
            .expect("database directory");
        let connection = Connection::open(&database_path).expect("database");
        connection
            .execute_batch(
                "CREATE TABLE session(id TEXT PRIMARY KEY, directory TEXT NOT NULL); \
                 CREATE TABLE part(session_id TEXT NOT NULL, time_created INTEGER NOT NULL, data TEXT NOT NULL);",
            )
            .expect("schema");
        connection
            .execute(
                "INSERT INTO session(id,directory) VALUES(?1,?2)",
                params!["ses_1", project.to_string_lossy()],
            )
            .expect("session");
        connection
            .execute(
                "INSERT INTO part(session_id,time_created,data) VALUES(?1,?2,?3)",
                params![
                    "ses_1",
                    Utc::now().timestamp_millis(),
                    r#"{"type":"step-finish","model":"openai/gpt-5","tokens":{"total":17,"input":10,"output":4,"reasoning":1,"cache":{"read":2,"write":3}},"cost":0.0125}"#
                ],
            )
            .expect("part");
        drop(connection);

        let report = CodingHarnessUsageService::new().report(
            &home,
            "user-1",
            vec![repository(&project)],
            enabled(&["opencode"]),
            7,
            UsageProjectionScope::CurrentProject,
        );
        let project_report = report.repositories.first().expect("repository report");
        assert_eq!(project_report.summary.total_tokens, 17);
        assert_eq!(project_report.summary.cost.cost_usd, Some(0.0125));
        assert_eq!(
            project_report.summary.cost.accuracy,
            UsageCostAccuracy::HarnessReported
        );
        assert_eq!(project_report.by_harness[0].harness_id, "opencode");
        assert_eq!(report.models[0].model_id, "openai/gpt-5");
        assert_eq!(report.models[0].display_name, "gpt-5");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn model_session_counts_keep_the_harness_source_identity() {
        let root = temporary_directory("model-session-identities");
        let project = root.join("project");
        fs::create_dir_all(project.join(".git")).expect("git directory");
        let timestamp = Utc::now().timestamp();
        let mut report =
            ReportAccumulator::new(targets(vec![repository(&project)]), 7, timestamp, false);

        for spec in [
            HarnessSpec {
                id: "codex".to_string(),
                display_name: "Codex".to_string(),
            },
            HarnessSpec {
                id: "claude_code".to_string(),
                display_name: "Claude Code".to_string(),
            },
        ] {
            let mut file = FileUsage {
                // Source keys are locally numbered per harness scan. Reusing
                // one here proves model totals retain the harness dimension.
                source_key: 1,
                recorded_cwd: Some(project.clone()),
                current_model: Some("shared-model".to_string()),
                ..FileUsage::default()
            };
            file.record(
                timestamp,
                0,
                ParsedUsage::from_fields(1, 1, 0, 0, 0, Some(2), None),
            );
            report.add_scan(
                spec,
                ProviderScan {
                    status: UsageSourceStatus::Available,
                    records_read: 1,
                    files: vec![file],
                },
                "user-1",
            );
        }

        let finished = report.finish();
        assert_eq!(finished.models[0].sessions_with_usage, 2);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn all_projects_keeps_an_unregistered_workspace_opaque_but_current_project_does_not() {
        let root = temporary_directory("dynamic-targets");
        let project = root.join("my-cool-project");
        let home = root.join("home");
        fs::create_dir_all(project.join(".git")).expect("git directory");
        let sessions = home.join(".codex/sessions/2026/09/09");
        fs::create_dir_all(&sessions).expect("session directory");
        let timestamp = Utc::now().to_rfc3339();
        fs::write(
            sessions.join("rollout.jsonl"),
            format!(
                "{{\"type\":\"session_meta\",\"payload\":{{\"cwd\":\"{}\"}}}}\n{{\"type\":\"token_usage_record\",\"timestamp\":\"{timestamp}\",\"payload\":{{\"usage\":{{\"input_tokens\":1000,\"cached_input_tokens\":200,\"cache_write_input_tokens\":300,\"output_tokens\":400,\"reasoning_output_tokens\":100,\"total_tokens\":1400}}}}}}\n",
                project.display()
            ),
        )
        .expect("session file");

        // Current Project cannot widen itself based on source metadata.
        let service = CodingHarnessUsageService::new();
        let current = service.report(
            &home,
            "user-1",
            Vec::new(),
            enabled(&["codex"]),
            7,
            UsageProjectionScope::CurrentProject,
        );
        assert!(current.repositories.is_empty());
        assert_eq!(current.summary.total_tokens, 0);
        let coverage = current.coverage.first().expect("codex coverage");
        assert_eq!(coverage.state, CoverageState::NoMatchingProject);
        assert_eq!(coverage.records_examined, 1);
        assert_eq!(coverage.records_admitted, 0);
        assert_eq!(coverage.records_omitted, 1);

        // All Projects may expose the same exact Git identity under a stable,
        // path-free local label. It does not create a repository record.
        let all = service.report(
            &home,
            "user-1",
            Vec::new(),
            enabled(&["codex"]),
            7,
            UsageProjectionScope::AllProjects,
        );
        let observed = all.repositories.first().expect("local workspace report");
        assert_eq!(observed.repository_name, "Local workspace");
        assert!(observed.repository_id.starts_with("observation_"));
        assert_eq!(observed.summary.total_tokens, 1_400);
        let serialized = serde_json::to_string(&all).expect("serialized report");
        assert!(!serialized.contains(&project.to_string_lossy().to_string()));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn unsupported_enabled_usage_is_explicit_coverage() {
        let report = CodingHarnessUsageService::new().report(
            Path::new("/not-used"),
            "user-1",
            Vec::new(),
            enabled(&["antigravity"]),
            7,
            UsageProjectionScope::AllProjects,
        );
        let coverage = report.coverage.first().expect("Antigravity coverage");
        assert_eq!(coverage.integration_id, "antigravity");
        assert_eq!(coverage.state, CoverageState::UnsupportedHistory);
        assert!(report.sources.is_empty());
    }
}
