//! Bounded Antigravity task-log records used by the numeric usage projection.

use chrono::DateTime;
use serde::Deserialize;

use super::*;

#[derive(Deserialize, Default)]
#[serde(default)]
pub(super) struct TaskLogRecord {
    #[serde(rename = "type")]
    pub(super) record_type: ProjectedText,
    pub(super) timestamp: ProjectedText,
    pub(super) model: ProjectedText,
    pub(super) cost: Option<f64>,
    pub(super) info: Option<TaskLogInfo>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub(super) struct TaskLogInfo {
    pub(super) last_token_usage: Option<TaskLogUsage>,
    pub(super) model: ProjectedText,
    pub(super) cost: Option<f64>,
    pub(super) timestamp: ProjectedText,
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub(super) struct TaskLogUsage {
    pub(super) input_tokens: Option<u64>,
    pub(super) output_tokens: Option<u64>,
    pub(super) cached_input_tokens: Option<u64>,
    pub(super) cache_write_input_tokens: Option<u64>,
    pub(super) reasoning_output_tokens: Option<u64>,
    pub(super) total_tokens: Option<u64>,
    pub(super) cost: Option<f64>,
}

pub(super) fn first_non_whitespace(
    reader: &mut impl std::io::BufRead,
    deadline: Instant,
) -> std::io::Result<Option<u8>> {
    loop {
        if Instant::now() >= deadline {
            return Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "Antigravity task log deadline reached",
            ));
        }
        let (consumed, found) = {
            let buffer = reader.fill_buf()?;
            if buffer.is_empty() {
                return Ok(None);
            }
            match buffer.iter().position(|byte| !byte.is_ascii_whitespace()) {
                Some(0) => return Ok(Some(buffer[0])),
                Some(index) => (index, Some(buffer[index])),
                None => (buffer.len(), None),
            }
        };
        reader.consume(consumed);
        if found.is_some() {
            return Ok(found);
        }
    }
}

pub(super) fn parse_iso(value: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|datetime| datetime.timestamp())
}

pub(super) fn parse_token_count_record(record: &TaskLogRecord) -> Option<ParsedUsage> {
    let info = record.info.as_ref()?;
    let usage = info.last_token_usage.as_ref()?;
    let (input, output) = (usage.input_tokens?, usage.output_tokens?);
    let cost = usage
        .cost
        .or(info.cost)
        .or(record.cost)
        .and_then(cost_from_f64);
    Some(ParsedUsage::from_fields(
        input,
        output,
        usage.cached_input_tokens.unwrap_or(0),
        usage.cache_write_input_tokens.unwrap_or(0),
        usage.reasoning_output_tokens.unwrap_or(0),
        Some(usage.total_tokens.unwrap_or(input.saturating_add(output))),
        cost,
    ))
}

fn cost_from_f64(value: f64) -> Option<u64> {
    const MAX_COST_USD: f64 = 1_000_000.0;
    (value.is_finite() && (0.0..=MAX_COST_USD).contains(&value))
        .then(|| (value * 1_000_000.0).round() as u64)
}
