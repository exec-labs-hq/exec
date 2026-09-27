//! Internal component of the usage projection.

use super::*;

pub fn absolute_path(value: &str) -> Option<PathBuf> {
    if value.is_empty() || value.len() > MAX_DATABASE_DIRECTORY_BYTES {
        return None;
    }
    let path = PathBuf::from(value);
    path.is_absolute().then_some(path)
}

/// A source file names one session.  Accepting a later directory would let a
/// malformed record re-attribute earlier numeric usage to another project.
pub fn record_working_directory(file: &mut FileUsage, raw: &ProjectedText) {
    if !raw.invalid && raw.value.is_none() {
        return;
    }
    let Some(directory) = raw.value.as_deref().and_then(absolute_path) else {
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
pub fn record_model(file: &mut FileUsage, model: Option<&str>) {
    let Some(model) = model.and_then(sanitize_display_text) else {
        return;
    };
    file.current_model = Some(model);
}

pub fn timestamp(record: &JsonlRecordProjection) -> Option<i64> {
    let value = record.timestamp.value.as_deref()?;
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|timestamp| timestamp.timestamp())
}

/// Reject timestamp sentinels and implausible future values before they can
/// become a date bucket or a usage total.
pub fn has_usable_usage_timestamp(timestamp: i64) -> bool {
    let latest = Utc::now().timestamp();
    (MIN_USABLE_UNIX_SECONDS..=latest).contains(&timestamp)
}

pub fn day(timestamp: i64) -> Option<String> {
    DateTime::<Utc>::from_timestamp(timestamp, 0)
        .map(|time| time.with_timezone(&Local).date_naive().to_string())
}

pub fn number(value: Option<u64>) -> u64 {
    value.unwrap_or(0)
}

pub fn cost_microusd(value: Option<f64>) -> Option<u64> {
    pub const MAX_COST_USD: f64 = 1_000_000.0;
    let value = value?;
    (value.is_finite() && (0.0..=MAX_COST_USD).contains(&value))
        .then(|| (value * 1_000_000.0).round() as u64)
}

/// The command accepts a limited historical range so a malformed renderer
/// caller cannot request an unbounded account scan.
pub fn valid_lookback_days(days: u16) -> bool {
    (1..=MAX_LOOKBACK_DAYS).contains(&days)
}
