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
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OpenFlags};
use serde::Serialize;
use serde_json::Value;

use super::pricing;
use super::providers::opencode;
use super::repository_match;
use super::types::RepositoryIdentity;
use crate::store::Repository;

/// The only local providers with reviewed numeric readers in this release.
const REVIEWED_HARNESSES: &[HarnessSpec] = &[
    HarnessSpec::new("codex", "Codex"),
    HarnessSpec::new("claude_code", "Claude Code"),
    HarnessSpec::new("pi", "Pi"),
    HarnessSpec::new("opencode", "OpenCode"),
];

/// Curated harnesses without a reviewed local numeric reader yet.
///
/// Returning these explicitly prevents a missing adapter from looking like a
/// zero-cost provider.  Adding one requires a source-specific parser and
/// fixture, not a generic scrape of terminal output.
const UNAVAILABLE_HARNESSES: &[HarnessSpec] = &[
    HarnessSpec::new("copilot", "Copilot"),
    HarnessSpec::new("kimi_code", "Kimi Code"),
    HarnessSpec::new("hermes", "Hermes"),
    HarnessSpec::new("qwen_code", "Qwen Code"),
    HarnessSpec::new("grok_build", "Grok Build"),
    HarnessSpec::new("command_code", "Command Code"),
    HarnessSpec::new("antigravity", "Antigravity"),
    HarnessSpec::new("droid", "Droid"),
    HarnessSpec::new("prime_agent", "Prime Agent"),
    HarnessSpec::new("mistral_vibe", "Mistral Vibe"),
];

/// A directory walk can encounter a long-lived history.  These caps keep a
/// refresh finite while reporting the result as limited instead of silently
/// calling it complete.
const MAX_SCAN_DEPTH: usize = 5;
const MAX_DIRECTORY_ENTRIES: usize = 20_000;
const MAX_FILES_PER_PROVIDER: usize = 10_000;
const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;
const MAX_RECORDS_PER_FILE: usize = 100_000;
const PROVIDER_DEADLINE: Duration = Duration::from_secs(15);
const MAX_LOOKBACK_DAYS: u16 = 365;

#[derive(Clone, Copy)]
struct HarnessSpec {
    id: &'static str,
    display_name: &'static str,
}

impl HarnessSpec {
    const fn new(id: &'static str, display_name: &'static str) -> Self {
        Self { id, display_name }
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

    /// Aggregate reviewed provider sources for repositories that have already
    /// been authorized by the calling command.
    ///
    /// **Blocking.** The Tauri command runs this on a blocking worker.
    pub fn report(
        &self,
        home: &Path,
        repositories: Vec<Repository>,
        lookback_days: u16,
    ) -> CodingHarnessUsageReport {
        let now = Utc::now();
        let cutoff = now
            .checked_sub_signed(chrono::Duration::days(i64::from(lookback_days)))
            .unwrap_or(now);
        let cutoff_timestamp = cutoff.timestamp();
        let targets = targets(repositories);
        let mut report = ReportAccumulator::new(targets, lookback_days, now.timestamp());

        for spec in REVIEWED_HARNESSES {
            let scan = match spec.id {
                "codex" => scan_jsonl_provider(
                    home.join(".codex/sessions"),
                    JsonlProvider::Codex,
                    cutoff_timestamp,
                ),
                "claude_code" => scan_jsonl_provider(
                    home.join(".claude/projects"),
                    JsonlProvider::ClaudeCode,
                    cutoff_timestamp,
                ),
                "pi" => scan_jsonl_provider(
                    home.join(".pi/agent/sessions"),
                    JsonlProvider::Pi,
                    cutoff_timestamp,
                ),
                "opencode" => scan_opencode(home, cutoff_timestamp),
                _ => unreachable!("reviewed harness list is closed"),
            };
            report.add_scan(*spec, scan);
        }

        for spec in UNAVAILABLE_HARNESSES {
            report.sources.push(HarnessUsageSource {
                harness_id: spec.id,
                display_name: spec.display_name,
                status: UsageSourceStatus::Unavailable,
                records_read: 0,
                sessions_with_usage: 0,
            });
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
    pub sources: Vec<HarnessUsageSource>,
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
    pub harness_id: &'static str,
    pub display_name: &'static str,
    pub sessions_with_usage: u64,
    pub summary: UsageSummary,
    pub daily: Vec<DailyUsage>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyUsage {
    /// UTC calendar day in `YYYY-MM-DD` form.  The renderer can format this in
    /// the person's locale without receiving a source timestamp or path.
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
    pub harness_id: &'static str,
    pub display_name: &'static str,
    pub status: UsageSourceStatus,
    pub records_read: u64,
    pub sessions_with_usage: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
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
    /// No reviewed local numeric reader exists for this harness yet.
    Unavailable,
}

#[derive(Clone)]
struct Target {
    repository_id: String,
    repository_name: String,
    identity: Option<RepositoryIdentity>,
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
    harnesses: BTreeMap<&'static str, HarnessAccumulator>,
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

struct ReportAccumulator {
    targets: Vec<Target>,
    targets_by_identity: HashMap<RepositoryIdentity, usize>,
    repositories: Vec<RepositoryAccumulator>,
    sources: Vec<HarnessUsageSource>,
    lookback_days: u16,
    generated_at: i64,
}

impl ReportAccumulator {
    fn new(targets: Vec<Target>, lookback_days: u16, generated_at: i64) -> Self {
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
            sources: Vec::new(),
            lookback_days,
            generated_at,
        }
    }

    fn add_scan(&mut self, spec: HarnessSpec, scan: ProviderScan) {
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
        let mut sessions = HashSet::new();
        for mut file in files {
            if cost_incomplete {
                file.mark_cost_incomplete();
            }
            let Some(directory) = file.recorded_cwd.as_deref() else {
                continue;
            };
            let Some(identity) = repository_match::resolve_identity(directory) else {
                continue;
            };
            let repository_index = match self.targets_by_identity.get(&identity) {
                Some(&index) => index,
                None => {
                    let index = self.targets.len();
                    let repo_name = directory
                        .file_name()
                        .and_then(|name| name.to_str())
                        .unwrap_or("unnamed")
                        .to_string();
                    self.targets.push(Target {
                        repository_id: format!("local:{}", directory.display()),
                        repository_name: repo_name,
                        identity: Some(identity),
                    });
                    self.targets_by_identity.insert(identity, index);
                    self.repositories.push(RepositoryAccumulator::default());
                    index
                }
            };
            if file.total.events == 0 {
                continue;
            }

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
                .entry(spec.id)
                .or_insert_with(|| HarnessAccumulator::new(spec));
            harness.sessions.insert(file.source_key);
            harness.total.merge(&file.total);
            for (day, total) in file.daily {
                harness.daily.entry(day).or_default().merge(&total);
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
    }

    fn finish(mut self) -> CodingHarnessUsageReport {
        self.sources.sort_by(|left, right| {
            left.display_name
                .cmp(right.display_name)
                .then(left.harness_id.cmp(right.harness_id))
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
            by_harness.sort_by(|left, right| left.display_name.cmp(right.display_name));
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
        CodingHarnessUsageReport {
            generated_at: self.generated_at,
            lookback_days: self.lookback_days,
            summary: overall.summary(),
            repositories,
            sources: self.sources,
        }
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
    current_model: Option<String>,
    total: UsageAccumulator,
    daily: BTreeMap<String, UsageAccumulator>,
}

impl FileUsage {
    fn record(&mut self, timestamp: i64, cutoff_timestamp: i64, usage: ParsedUsage) {
        if timestamp < cutoff_timestamp {
            return;
        }
        let Some(day) = day(timestamp) else {
            return;
        };
        self.total.add(usage.clone());
        self.daily.entry(day).or_default().add(usage);
    }

    fn mark_cost_incomplete(&mut self) {
        self.total.mark_cost_incomplete();
        for daily in self.daily.values_mut() {
            daily.mark_cost_incomplete();
        }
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
                Ok(file_usage) => {
                    scan.records_read = scan.records_read.saturating_add(file_usage.total.events);
                    scan.files.push(file_usage);
                }
                Err(ParseFailure::Limited) => scan.status = UsageSourceStatus::Limited,
                Err(ParseFailure::Partial) => incomplete = true,
            }
            if scan.status == UsageSourceStatus::Limited {
                break;
            }
        }
        if scan.status == UsageSourceStatus::Limited {
            break;
        }
    }
    if scan.status == UsageSourceStatus::Available && incomplete {
        scan.status = UsageSourceStatus::Partial;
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
enum ParseFailure {
    Limited,
    Partial,
}

fn parse_jsonl_usage(
    path: &Path,
    source_key: u64,
    provider: JsonlProvider,
    cutoff_timestamp: i64,
    deadline: Instant,
) -> Result<FileUsage, ParseFailure> {
    let metadata = fs::metadata(path).map_err(|_| ParseFailure::Partial)?;
    if metadata.len() > MAX_FILE_BYTES {
        return Err(ParseFailure::Limited);
    }
    let file = File::open(path).map_err(|_| ParseFailure::Partial)?;
    let mut reader = BufReader::new(file).take(MAX_FILE_BYTES + 1);
    let mut line = String::new();
    let mut file_usage = FileUsage {
        source_key,
        ..FileUsage::default()
    };

    for _ in 0..MAX_RECORDS_PER_FILE {
        if Instant::now() >= deadline {
            return Err(ParseFailure::Limited);
        }
        line.clear();
        let bytes = reader
            .read_line(&mut line)
            .map_err(|_| ParseFailure::Partial)?;
        if bytes == 0 {
            return Ok(file_usage);
        }
        // The enclosing file-byte cap bounds allocation.  An oversized record
        // is still not a reviewed provider record, so do not parse it.
        if line.len() > MAX_FILE_BYTES as usize {
            return Err(ParseFailure::Limited);
        }
        let Ok(record) = serde_json::from_str::<Value>(&line) else {
            return Err(ParseFailure::Partial);
        };
        match provider {
            JsonlProvider::Codex => parse_codex_record(&record, &mut file_usage, cutoff_timestamp),
            JsonlProvider::ClaudeCode => {
                parse_claude_record(&record, &mut file_usage, cutoff_timestamp)
            }
            JsonlProvider::Pi => parse_pi_record(&record, &mut file_usage, cutoff_timestamp),
        }
    }
    Err(ParseFailure::Limited)
}

fn parse_codex_record(record: &Value, file: &mut FileUsage, cutoff_timestamp: i64) {
    let record_type = record.get("type").and_then(Value::as_str);
    if record_type == Some("session_meta") {
        record_working_directory(file, absolute_path(record.pointer("/payload/cwd")));
        return;
    }
    // Track current active model from turn_context, payload.model, or world_state
    if let Some(model) = record
        .pointer("/payload/turn_context/model")
        .or_else(|| record.pointer("/payload/model"))
        .or_else(|| record.pointer("/payload/state/model"))
        .or_else(|| record.pointer("/payload/collaboration_mode/settings/model"))
        .and_then(Value::as_str)
    {
        file.current_model = Some(model.to_string());
    }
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
    let rates = pricing::lookup_model_rates(file.current_model.as_deref());
    let cost = rates.calculate_cost_microusd(input, output, cached_read, cache_write);
    let parsed = ParsedUsage::from_fields(
        input,
        output,
        cached_read,
        cache_write,
        number(usage, "reasoning_output_tokens"),
        number_optional(usage, "total_tokens"),
        Some(cost),
    );
    file.record(timestamp, cutoff_timestamp, parsed);
}

fn parse_claude_record(record: &Value, file: &mut FileUsage, cutoff_timestamp: i64) {
    record_working_directory(file, absolute_path(record.get("cwd")));
    if record.get("type").and_then(Value::as_str) != Some("assistant") {
        return;
    }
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
    let model = record
        .pointer("/message/model")
        .or_else(|| record.get("model"))
        .and_then(Value::as_str);
    let rates = pricing::lookup_model_rates(model);
    let cost = rates.calculate_cost_microusd(
        input_tokens,
        output_tokens,
        cached_read_tokens,
        cache_write,
    );
    let parsed = ParsedUsage::from_fields(
        input_tokens,
        output_tokens,
        cached_read_tokens,
        cache_write,
        0,
        Some(total_tokens),
        Some(cost),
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
            record_working_directory(file, absolute_path(record.get("cwd")));
        }
        return;
    }
    if record.get("type").and_then(Value::as_str) != Some("message")
        || record.pointer("/message/role").and_then(Value::as_str) != Some("assistant")
    {
        return;
    }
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
    let cost = cost_microusd(usage.pointer("/cost/total")).or_else(|| {
        let model = record
            .pointer("/message/model")
            .or_else(|| record.get("model"))
            .and_then(Value::as_str);
        let rates = pricing::lookup_model_rates(model);
        Some(rates.calculate_cost_microusd(input, output, cache_read, cache_write))
    });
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
    if !path.exists() {
        return ProviderScan {
            status: UsageSourceStatus::Absent,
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
    let deadline = Instant::now() + PROVIDER_DEADLINE;
    let mut statement = match connection.prepare(
        "SELECT s.directory, p.session_id, p.time_created, p.data \
         FROM part AS p JOIN session AS s ON s.id=p.session_id \
         ORDER BY p.time_created DESC LIMIT ?1",
    ) {
        Ok(statement) => statement,
        Err(_) => {
            return ProviderScan {
                status: UsageSourceStatus::Unavailable,
                ..ProviderScan::default()
            }
        }
    };
    let rows = match statement.query_map(params![MAX_FILES_PER_PROVIDER as i64 + 1], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, i64>(2)?,
            row.get::<_, String>(3)?,
        ))
    }) {
        Ok(rows) => rows,
        Err(_) => {
            return ProviderScan {
                status: UsageSourceStatus::Unavailable,
                ..ProviderScan::default()
            }
        }
    };

    let mut sessions: HashMap<(String, String), FileUsage> = HashMap::new();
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
        let Ok((directory, session_id, created_ms, data)) = row else {
            scan.status = UsageSourceStatus::Partial;
            continue;
        };
        let directory = PathBuf::from(directory);
        if !directory.is_absolute() || data.len() > MAX_FILE_BYTES as usize {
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
        let cost = cost_microusd(part.get("cost")).or_else(|| {
            let model = part
                .get("model")
                .or_else(|| part.get("modelID"))
                .and_then(Value::as_str);
            let rates = pricing::lookup_model_rates(model);
            Some(rates.calculate_cost_microusd(input, output, cache_read, cache_write))
        });
        let parsed = ParsedUsage::from_fields(
            input,
            output,
            cache_read,
            cache_write,
            number(tokens, "reasoning"),
            number_optional(tokens, "total"),
            cost,
        );
        let key = (directory.to_string_lossy().into_owned(), session_id);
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
        file.record(timestamp, cutoff_timestamp, parsed);
    }
    scan.records_read = sessions.values().map(|file| file.total.events).sum();
    scan.files = sessions.into_values().collect();
    scan
}

fn absolute_path(value: Option<&Value>) -> Option<PathBuf> {
    let path = PathBuf::from(value?.as_str()?);
    path.is_absolute().then_some(path)
}

/// A source file names one session.  Accepting a later directory would let a
/// malformed record re-attribute earlier numeric usage to another project.
fn record_working_directory(file: &mut FileUsage, directory: Option<PathBuf>) {
    if file.recorded_cwd.is_none() {
        file.recorded_cwd = directory;
    }
}

fn timestamp(record: &Value) -> Option<i64> {
    let value = record.get("timestamp")?.as_str()?;
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|timestamp| timestamp.timestamp())
}

fn day(timestamp: i64) -> Option<String> {
    DateTime::<Utc>::from_timestamp(timestamp, 0).map(|time| time.date_naive().to_string())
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

    #[test]
    fn codex_uses_incremental_usage_not_cumulative_snapshots() {
        let mut file = FileUsage::default();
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
    fn pi_preserves_reported_cost_and_cache_fields() {
        let mut file = FileUsage::default();
        parse_pi_record(
            &value(r#"{"type":"session","version":3,"cwd":"/tmp/project"}"#),
            &mut file,
            0,
        );
        parse_pi_record(
            &value(
                r#"{"type":"message","timestamp":"2026-09-08T12:10:00Z","message":{"role":"assistant"},"usage":{"input":10,"output":4,"cacheRead":2,"cacheWrite":3,"reasoning":1,"totalTokens":17,"cost":{"total":0.0123456}}}"#,
            ),
            &mut file,
            0,
        );
        assert_eq!(file.total.total_tokens, 17);
        assert_eq!(file.total.cached_write_tokens, 3);
        assert_eq!(file.total.cost_microusd, 12_346);
        assert_eq!(
            file.total.summary().cost.accuracy,
            UsageCostAccuracy::HarnessReported
        );
    }

    #[test]
    fn claude_records_tokens_and_calculates_estimated_cost() {
        let mut file = FileUsage::default();
        parse_claude_record(
            &value(
                r#"{"type":"assistant","cwd":"/tmp/project","timestamp":"2026-09-08T12:10:00Z","message":{"model":"claude-3-5-sonnet","usage":{"input_tokens":100000,"output_tokens":20000,"cache_read_input_tokens":50000,"cache_creation_input_tokens":10000}}}"#,
            ),
            &mut file,
            0,
        );
        assert_eq!(file.total.total_tokens, 180_000);
        // Sonnet: in: $3/M, out: $15/M, cr: $0.30/M, cw: $3.75/M
        // 100k * 3 = $0.30; 20k * 15 = $0.30; 50k * 0.30 = $0.015; 10k * 3.75 = $0.0375
        // Total = 0.30 + 0.30 + 0.015 + 0.0375 = $0.6525 = 652_500 micro-USD
        assert_eq!(file.total.cost_microusd, 652_500);
        assert_eq!(
            file.total.summary().cost.accuracy,
            UsageCostAccuracy::HarnessReported
        );
        assert_eq!(file.total.summary().cost.cost_usd, Some(0.6525));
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

        let report = CodingHarnessUsageService::new().report(&home, vec![repository(&project)], 7);
        let project_report = report.repositories.first().expect("repository report");
        assert_eq!(project_report.summary.input_tokens, 10);
        assert_eq!(project_report.summary.cached_read_tokens, 2);
        assert!(project_report.summary.cost.cost_usd.is_some());
        assert_eq!(project_report.by_harness[0].harness_id, "codex");
        let serialized = serde_json::to_string(&report).expect("serialized report");
        assert!(!serialized.contains(&project.to_string_lossy().to_string()));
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
                    r#"{"type":"step-finish","tokens":{"total":17,"input":10,"output":4,"reasoning":1,"cache":{"read":2,"write":3}},"cost":0.0125}"#
                ],
            )
            .expect("part");
        drop(connection);

        let report = CodingHarnessUsageService::new().report(&home, vec![repository(&project)], 7);
        let project_report = report.repositories.first().expect("repository report");
        assert_eq!(project_report.summary.total_tokens, 17);
        assert_eq!(project_report.summary.cost.cost_usd, Some(0.0125));
        assert_eq!(
            project_report.summary.cost.accuracy,
            UsageCostAccuracy::HarnessReported
        );
        assert_eq!(project_report.by_harness[0].harness_id, "opencode");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn report_dynamically_allocates_repository_when_workspace_has_no_targets() {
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

        // Pass an EMPTY repository list (e.g. unlinked or soft-deleted repository)
        let report = CodingHarnessUsageService::new().report(&home, Vec::new(), 7);
        assert_eq!(report.repositories.len(), 1);
        let repo = &report.repositories[0];
        assert_eq!(repo.repository_name, "my-cool-project");
        assert_eq!(repo.summary.total_tokens, 1400);
        assert!(repo.summary.cost.cost_usd.is_some());
        assert_eq!(report.summary.total_tokens, 1400);
        assert!(report.summary.cost.cost_usd.is_some());
        let _ = fs::remove_dir_all(root);
    }
}
