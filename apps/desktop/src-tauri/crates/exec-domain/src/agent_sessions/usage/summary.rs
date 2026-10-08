//! Token and cost accumulation shared by every reader.

/// One normalized token breakdown, identical for every harness.
///
/// `uncached_input`, `cache_read`, `cache_write`, and `output` are disjoint, so
/// their sum is everything the model processed. `reasoning` is a subset of
/// `output` and must never be added on top of it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TokenTotals {
    pub uncached_input: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub output: u64,
    pub reasoning: u64,
}

impl TokenTotals {
    pub fn processed(&self) -> u64 {
        self.uncached_input
            .saturating_add(self.cache_read)
            .saturating_add(self.cache_write)
            .saturating_add(self.output)
    }

    pub fn add(&mut self, other: &Self) {
        self.uncached_input = self.uncached_input.saturating_add(other.uncached_input);
        self.cache_read = self.cache_read.saturating_add(other.cache_read);
        self.cache_write = self.cache_write.saturating_add(other.cache_write);
        self.output = self.output.saturating_add(other.output);
        self.reasoning = self.reasoning.saturating_add(other.reasoning);
    }

    /// What is left after removing `other`, never below zero.
    pub fn saturating_sub(&self, other: &Self) -> Self {
        Self {
            uncached_input: self.uncached_input.saturating_sub(other.uncached_input),
            cache_read: self.cache_read.saturating_sub(other.cache_read),
            cache_write: self.cache_write.saturating_sub(other.cache_write),
            output: self.output.saturating_sub(other.output),
            reasoning: self.reasoning.saturating_sub(other.reasoning),
        }
    }
}

/// One usage event after provider-specific accounting has been normalized.
#[derive(Clone, Copy)]
pub struct ParsedUsage {
    pub tokens: TokenTotals,
    /// Cost the harness itself recorded. A recorded zero is "not reported",
    /// because harnesses write zero for models they cannot price.
    pub cost_microusd: Option<u64>,
}

impl ParsedUsage {
    /// For providers whose `input` excludes cached tokens (Claude Code, Pi,
    /// OpenCode, Hermes, Copilot).
    pub fn input_excludes_cache(
        input: u64,
        output: u64,
        cache_read: u64,
        cache_write: u64,
        reasoning: u64,
        cost_microusd: Option<u64>,
    ) -> Self {
        Self {
            tokens: TokenTotals {
                uncached_input: input,
                cache_read,
                cache_write,
                output,
                reasoning: reasoning.min(output),
            },
            cost_microusd: cost_microusd.filter(|cost| *cost > 0),
        }
    }

    /// For providers whose `input` already contains the cached tokens (Codex
    /// and the Codex-shaped Antigravity log).
    pub fn input_includes_cache(
        input: u64,
        output: u64,
        cache_read: u64,
        cache_write: u64,
        reasoning: u64,
        cost_microusd: Option<u64>,
    ) -> Self {
        Self::input_excludes_cache(
            input.saturating_sub(cache_read).saturating_sub(cache_write),
            output,
            cache_read,
            cache_write,
            reasoning,
            cost_microusd,
        )
    }
}

/// Tokens for one `(day, model)` bucket, plus the part the harness priced.
#[derive(Default, Clone)]
pub struct UsageAccumulator {
    pub tokens: TokenTotals,
    /// Tokens from events that carried a harness-recorded cost.
    pub reported_tokens: TokenTotals,
    pub reported_cost_microusd: u64,
}

impl UsageAccumulator {
    pub fn add(&mut self, usage: &ParsedUsage) {
        self.tokens.add(&usage.tokens);
        if let Some(cost) = usage.cost_microusd {
            self.reported_tokens.add(&usage.tokens);
            self.reported_cost_microusd = self.reported_cost_microusd.saturating_add(cost);
        }
    }

    pub fn merge(&mut self, other: &Self) {
        self.tokens.add(&other.tokens);
        self.reported_tokens.add(&other.reported_tokens);
        self.reported_cost_microusd = self
            .reported_cost_microusd
            .saturating_add(other.reported_cost_microusd);
    }
}
