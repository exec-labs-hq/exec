//! Internal component of the usage projection.

use super::*;

/// What one reader found. `files` holds numeric buckets only.
pub struct ProviderScan {
    pub status: UsageSourceStatus,
    pub files: Vec<FileUsage>,
}

impl Default for ProviderScan {
    fn default() -> Self {
        Self {
            status: UsageSourceStatus::Available,
            files: Vec::new(),
        }
    }
}

#[cfg(test)]
impl ProviderScan {
    /// Tokens across every bucket of every file.
    pub fn total_tokens(&self) -> TokenTotals {
        let mut total = TokenTotals::default();
        for file in &self.files {
            for accumulator in file.buckets.values() {
                total.add(&accumulator.tokens);
            }
        }
        total
    }
}

/// Usage from one source file or database, bucketed by local day and model.
#[derive(Default)]
pub struct FileUsage {
    pub current_model: Option<String>,
    pub buckets: BTreeMap<(String, String), UsageAccumulator>,
}

impl FileUsage {
    /// Adds one event to its `(local day, model)` bucket. Events outside the
    /// window, with an implausible timestamp, or with no tokens are ignored.
    pub fn record(&mut self, timestamp: i64, cutoff_timestamp: i64, usage: ParsedUsage) {
        if timestamp < cutoff_timestamp
            || !has_usable_usage_timestamp(timestamp)
            || usage.tokens.processed() == 0
        {
            return;
        }
        let Some(day) = day(timestamp) else {
            return;
        };
        let model = self.current_model.as_deref().unwrap_or("unknown");
        self.buckets
            .entry((day, model.to_string()))
            .or_default()
            .add(&usage);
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
