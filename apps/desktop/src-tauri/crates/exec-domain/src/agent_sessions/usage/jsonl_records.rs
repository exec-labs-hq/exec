//! Numeric projections for supported JSONL providers.
//!
//! Each parser turns one record into at most one normalized event. A provider
//! that repeats the same usage in several records (Claude Code per content
//! block, Pi and Codex in forked sessions) names its repeat key, and only the
//! first sighting across every file of the scan is counted.

use super::*;

/// Counts a repeat key once per scan. A record without a key cannot be told
/// apart from its repeats, so it always counts.
fn first_sighting(seen: &mut HashSet<String>, key: Option<String>) -> bool {
    key.is_none_or(|key| seen.insert(key))
}

fn joined_key(parts: &[Option<&str>]) -> Option<String> {
    if parts.iter().all(Option::is_none) {
        return None;
    }
    Some(
        parts
            .iter()
            .map(|part| part.unwrap_or(""))
            .collect::<Vec<_>>()
            .join(":"),
    )
}

pub fn parse_codex_record(
    record: &JsonlRecordProjection,
    file: &mut FileUsage,
    cutoff_timestamp: i64,
    seen: &mut HashSet<String>,
) -> bool {
    let payload = record.payload.as_ref();
    record_model(
        file,
        payload
            .and_then(|p| p.turn_context.as_ref())
            .and_then(|p| p.model.value.as_deref())
            .or_else(|| payload.and_then(|p| p.model.value.as_deref()))
            .or_else(|| {
                payload
                    .and_then(|p| p.state.as_ref())
                    .and_then(|p| p.model.value.as_deref())
            })
            .or_else(|| {
                payload
                    .and_then(|p| p.collaboration_mode.as_ref())
                    .and_then(|p| p.settings.as_ref())
                    .and_then(|p| p.model.value.as_deref())
            }),
    );
    if record.record_type.value.as_deref() != Some("token_usage_record") {
        return true;
    }
    let Some(usage) = payload.and_then(|p| p.usage.as_ref()) else {
        return true;
    };
    let Some(timestamp) = timestamp(record) else {
        return false;
    };
    let response_id = payload.and_then(|p| p.response_id.value.as_deref());
    if !first_sighting(seen, response_id.map(|id| format!("codex:{id}"))) {
        return true;
    }
    file.record(
        timestamp,
        cutoff_timestamp,
        ParsedUsage::input_includes_cache(
            number(usage.input_tokens),
            number(usage.output_tokens),
            number(usage.cached_input_tokens),
            number(usage.cache_write_input_tokens),
            number(usage.reasoning_output_tokens),
            None,
        ),
    );
    true
}

pub fn parse_claude_record(
    record: &JsonlRecordProjection,
    file: &mut FileUsage,
    cutoff_timestamp: i64,
    seen: &mut HashSet<String>,
) -> bool {
    if record.record_type.value.as_deref() != Some("assistant") {
        return true;
    }
    let Some(usage) = record
        .message
        .as_ref()
        .and_then(|message| message.usage.as_ref())
        .or(record.usage.as_ref())
    else {
        return true;
    };
    record_model(
        file,
        record
            .message
            .as_ref()
            .and_then(|message| message.model.value.as_deref())
            .or(record.model.value.as_deref()),
    );
    let Some(timestamp) = timestamp(record) else {
        return false;
    };
    // Every content block of one response repeats that response's full usage.
    let message_id = record
        .message
        .as_ref()
        .and_then(|message| message.id.value.as_deref());
    let key = joined_key(&[message_id, record.request_id.value.as_deref()]);
    if !first_sighting(seen, key.map(|key| format!("claude:{key}"))) {
        return true;
    }
    let cache_write = usage.cache_creation_input_tokens.unwrap_or_else(|| {
        usage
            .cache_creation
            .as_ref()
            .map(|cache| {
                number(cache.ephemeral_1h_input_tokens)
                    .saturating_add(number(cache.ephemeral_5m_input_tokens))
            })
            .unwrap_or(0)
    });
    file.record(
        timestamp,
        cutoff_timestamp,
        ParsedUsage::input_excludes_cache(
            number(usage.input_tokens),
            number(usage.output_tokens),
            number(usage.cache_read_input_tokens),
            cache_write,
            0,
            None,
        ),
    );
    true
}

pub fn parse_pi_record(
    record: &JsonlRecordProjection,
    file: &mut FileUsage,
    cutoff_timestamp: i64,
    seen: &mut HashSet<String>,
) -> bool {
    if !is_assistant_message(record) {
        return true;
    }
    let Some(usage) = message_usage(record) else {
        return true;
    };
    record_model(file, message_model(record));
    let Some(timestamp) = timestamp(record) else {
        return false;
    };
    // A forked or branched session file copies the entries it branched from.
    let key = joined_key(&[
        record.id.value.as_deref(),
        record.timestamp.value.as_deref(),
    ]);
    if !first_sighting(seen, key.map(|key| format!("pi:{key}"))) {
        return true;
    }
    let cost = usage.cost.as_ref().and_then(JsonlCost::amount);
    file.record(
        timestamp,
        cutoff_timestamp,
        ParsedUsage::input_excludes_cache(
            number(usage.input),
            number(usage.output),
            number(usage.cache_read),
            number(usage.cache_write),
            number(usage.reasoning),
            cost_microusd(cost),
        ),
    );
    true
}

pub fn parse_command_code_record(
    record: &JsonlRecordProjection,
    file: &mut FileUsage,
    cutoff_timestamp: i64,
    seen: &mut HashSet<String>,
) -> bool {
    if record.record_type.value.as_deref() == Some("token_usage_record") {
        return parse_codex_record(record, file, cutoff_timestamp, seen);
    }
    if !is_assistant_message(record) {
        return true;
    }
    let Some(usage) = message_usage(record) else {
        return true;
    };
    record_model(file, message_model(record));
    let Some(timestamp) = timestamp(record) else {
        return false;
    };
    let cost = usage.cost.as_ref().and_then(JsonlCost::amount);
    file.record(
        timestamp,
        cutoff_timestamp,
        ParsedUsage::input_excludes_cache(
            number(usage.input).max(number(usage.input_tokens)),
            number(usage.output).max(number(usage.output_tokens)),
            number(usage.cache_read)
                .max(number(usage.cached_input_tokens))
                .max(number(usage.cache_read_input_tokens)),
            number(usage.cache_write)
                .max(number(usage.cache_write_input_tokens))
                .max(number(usage.cache_creation_input_tokens)),
            number(usage.reasoning).max(number(usage.reasoning_output_tokens)),
            cost_microusd(cost),
        ),
    );
    true
}

fn is_assistant_message(record: &JsonlRecordProjection) -> bool {
    record.record_type.value.as_deref() == Some("message")
        && record
            .message
            .as_ref()
            .and_then(|message| message.role.value.as_deref())
            == Some("assistant")
}

fn message_usage(record: &JsonlRecordProjection) -> Option<&JsonlUsage> {
    record.usage.as_ref().or_else(|| {
        record
            .message
            .as_ref()
            .and_then(|message| message.usage.as_ref())
    })
}

fn message_model(record: &JsonlRecordProjection) -> Option<&str> {
    record
        .message
        .as_ref()
        .and_then(|message| message.model.value.as_deref())
        .or(record.model.value.as_deref())
}
