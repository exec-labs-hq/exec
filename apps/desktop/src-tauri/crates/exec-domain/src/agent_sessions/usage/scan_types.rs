//! Internal component of the usage projection.

use super::*;

pub struct ProviderScan {
    pub status: UsageSourceStatus,
    pub records_read: u64,
    pub files: Vec<FileUsage>,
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
pub struct FileUsage {
    pub source_key: u64,
    pub recorded_cwd: Option<PathBuf>,
    /// A source session supplied an invalid or conflicting working directory.
    /// Its observations cannot be attributed to any project.
    pub project_binding_invalid: bool,
    /// The provider row did not contain a bounded stable session identity.
    /// Its usage may remain aggregateable, but must not become a session count.
    pub session_count_unknown: bool,
    /// A dated provider source was found before the requested report window.
    /// Its records remain unread so a short report preserves its finite scan.
    pub has_out_of_window_history: bool,
    /// Valid in-window numeric events seen before source working-directory
    /// evidence, or after that evidence became invalid.
    pub unattributed_events: u64,
    pub current_model: Option<String>,
    pub total: UsageAccumulator,
    pub daily: BTreeMap<String, UsageAccumulator>,
    pub models: HashMap<String, UsageAccumulator>,
}

#[derive(Eq, Hash, PartialEq)]
pub enum SessionGroupKey {
    Known(String),
    Unattributed(PathBuf),
}

impl FileUsage {
    pub fn record(&mut self, timestamp: i64, cutoff_timestamp: i64, usage: ParsedUsage) {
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

    pub fn mark_cost_incomplete(&mut self) {
        self.total.mark_cost_incomplete();
        for daily in self.daily.values_mut() {
            daily.mark_cost_incomplete();
        }
        for model in self.models.values_mut() {
            model.mark_cost_incomplete();
        }
    }

    pub fn observed_events(&self) -> u64 {
        self.total.events.saturating_add(self.unattributed_events)
    }
}

#[derive(Clone)]
pub struct ParsedUsage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cached_read_tokens: u64,
    pub cached_write_tokens: u64,
    pub reasoning_tokens: u64,
    pub total_tokens: u64,
    pub cost_microusd: Option<u64>,
}

impl ParsedUsage {
    pub fn from_fields(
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
pub enum JsonlProvider {
    Codex,
    ClaudeCode,
    Pi,
    CommandCode,
}

impl JsonlProvider {
    /// Whether a record large enough to be skipped could also carry usage.
    ///
    /// Codex writes usage in a dedicated `token_usage_record` that holds only a
    /// few integers, so a record big enough to exceed the per-record cap is
    /// always non-numeric content and skipping it loses no usage. Claude Code,
    /// Pi, and Command Code embed usage inside the assistant message alongside
    /// its full text, so an oversized record there may carry usage and must mark
    /// the file partial rather than claim a complete numeric total.
    pub fn usage_can_be_oversized(self) -> bool {
        match self {
            JsonlProvider::Codex => false,
            JsonlProvider::ClaudeCode | JsonlProvider::Pi | JsonlProvider::CommandCode => true,
        }
    }
}
