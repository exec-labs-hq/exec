//! Internal component of the usage projection.

use super::*;

/// JSON returned to the Console. It carries numbers, day labels, and display
/// names only: no path, session id, transcript text, or provider error string.
///
/// The renderer folds `buckets` into whatever totals and breakdowns it shows.
/// Native code owns what the harnesses recorded; the renderer owns the view.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodingHarnessUsageReport {
    pub generated_at: i64,
    pub lookback_days: u16,
    /// Date of the vendored price snapshot behind every estimated cost.
    pub pricing_as_of: &'static str,
    /// One entry per Settings-enabled harness that has a usage reader.
    pub harnesses: Vec<HarnessUsageStatus>,
    pub buckets: Vec<UsageBucket>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessUsageStatus {
    pub harness_id: String,
    pub display_name: String,
    pub status: HarnessReadStatus,
}

/// How completely a harness's local history was read.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HarnessReadStatus {
    /// Every source item was read.
    Ok,
    /// Something was unreadable or a scan limit was hit, so totals may be low.
    Partial,
    /// The harness has no local history on this machine.
    Missing,
    /// The history could not be opened or decoded.
    Failed,
}

impl From<UsageSourceStatus> for HarnessReadStatus {
    fn from(status: UsageSourceStatus) -> Self {
        match status {
            UsageSourceStatus::Available => Self::Ok,
            UsageSourceStatus::Partial | UsageSourceStatus::Limited => Self::Partial,
            UsageSourceStatus::Absent => Self::Missing,
            UsageSourceStatus::Unavailable => Self::Failed,
        }
    }
}

/// Everything one harness recorded for one model on one local day.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageBucket {
    /// Local calendar day in `YYYY-MM-DD` form.
    pub day: String,
    pub harness_id: String,
    pub model: String,
    pub tokens: UsageTokens,
    /// USD: harness-recorded cost where present, otherwise estimated at list
    /// price. Tokens with neither are counted in `unpriced_tokens` instead.
    pub cost_usd: f64,
    pub unpriced_tokens: u64,
}

/// Disjoint token counts. Their sum is the tokens processed. `reasoning_tokens`
/// is a subset of `output_tokens`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageTokens {
    pub uncached_input_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    pub output_tokens: u64,
    pub reasoning_tokens: u64,
}

impl From<&TokenTotals> for UsageTokens {
    fn from(tokens: &TokenTotals) -> Self {
        Self {
            uncached_input_tokens: tokens.uncached_input,
            cache_read_tokens: tokens.cache_read,
            cache_write_tokens: tokens.cache_write,
            output_tokens: tokens.output,
            reasoning_tokens: tokens.reasoning,
        }
    }
}

/// Internal result of one reader, before it is mapped to `HarnessReadStatus`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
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
