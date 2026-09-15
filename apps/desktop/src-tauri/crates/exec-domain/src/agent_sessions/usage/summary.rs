//! Internal component of the usage projection.

use super::*;

#[derive(Default, Clone)]
pub struct UsageAccumulator {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cached_read_tokens: u64,
    pub cached_write_tokens: u64,
    pub reasoning_tokens: u64,
    pub total_tokens: u64,
    pub cost_microusd: u64,
    pub events: u64,
    pub cost_events: u64,
    /// A bounded scan did not see the source's complete history. Any cost it
    /// produced is a lower bound, even when every observed event had a cost.
    pub cost_incomplete: bool,
}

impl UsageAccumulator {
    pub fn add(&mut self, usage: ParsedUsage) {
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

    pub fn merge(&mut self, other: &Self) {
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

    pub fn mark_cost_incomplete(&mut self) {
        self.cost_incomplete = true;
    }

    pub fn summary(&self) -> UsageSummary {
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
pub struct RepositoryAccumulator {
    pub total: UsageAccumulator,
    pub daily: BTreeMap<String, UsageAccumulator>,
    pub harnesses: BTreeMap<String, HarnessAccumulator>,
}

pub struct HarnessAccumulator {
    pub spec: HarnessSpec,
    /// Opaque report-local identities used only for a session count.  Source
    /// paths and provider session ids never leave their readers.
    pub sessions: HashSet<u64>,
    pub total: UsageAccumulator,
    pub daily: BTreeMap<String, UsageAccumulator>,
}

impl HarnessAccumulator {
    pub fn new(spec: HarnessSpec) -> Self {
        Self {
            spec,
            sessions: HashSet::new(),
            total: UsageAccumulator::default(),
            daily: BTreeMap::new(),
        }
    }
}

#[derive(Default)]
pub struct ModelAccumulator {
    pub display_name: String,
    pub harnesses: HashSet<String>,
    // A source key is scoped to its harness scan. Preserve that scope here so
    // two agents' first sessions cannot collapse into one model session.
    pub sessions: HashSet<(String, u64)>,
    pub total: UsageAccumulator,
}
