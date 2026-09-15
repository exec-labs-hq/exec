//! Internal component of the usage projection.

use super::*;

pub fn absolute_path(value: Option<&Value>) -> Option<PathBuf> {
    let value = value?.as_str()?;
    if value.is_empty() || value.len() > MAX_DATABASE_DIRECTORY_BYTES {
        return None;
    }
    let path = PathBuf::from(value);
    path.is_absolute().then_some(path)
}

/// A source file names one session.  Accepting a later directory would let a
/// malformed record re-attribute earlier numeric usage to another project.
pub fn record_working_directory(file: &mut FileUsage, raw: Option<&Value>) {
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
pub fn record_model(file: &mut FileUsage, model: Option<&str>) {
    let Some(model) = model.and_then(sanitize_display_text) else {
        return;
    };
    file.current_model = Some(model);
}

pub fn timestamp(record: &Value) -> Option<i64> {
    let value = record.get("timestamp")?.as_str()?;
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

pub fn number(record: &Value, key: &str) -> u64 {
    number_optional(record, key).unwrap_or(0)
}

pub fn number_optional(record: &Value, key: &str) -> Option<u64> {
    record.get(key).and_then(Value::as_u64).or_else(|| {
        record
            .get(key)
            .and_then(Value::as_i64)
            .and_then(|value| u64::try_from(value).ok())
    })
}

pub fn cost_microusd(value: Option<&Value>) -> Option<u64> {
    pub const MAX_COST_USD: f64 = 1_000_000.0;
    let value = value?.as_f64()?;
    (value.is_finite() && (0.0..=MAX_COST_USD).contains(&value))
        .then(|| (value * 1_000_000.0).round() as u64)
}

/// The command accepts a limited historical range so a malformed renderer
/// caller cannot request an unbounded account scan.
pub fn valid_lookback_days(days: u16) -> bool {
    (1..=MAX_LOOKBACK_DAYS).contains(&days)
}
