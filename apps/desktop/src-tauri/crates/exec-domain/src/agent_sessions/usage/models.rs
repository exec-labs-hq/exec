//! Internal component of the usage projection.

use super::*;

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
