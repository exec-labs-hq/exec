//! Internal component of the usage projection.

use super::*;

pub fn parse_codex_record(record: &Value, file: &mut FileUsage, cutoff_timestamp: i64) {
    let record_type = record.get("type").and_then(Value::as_str);
    if record_type == Some("session_meta") {
        record_working_directory(file, record.pointer("/payload/cwd"));
        return;
    }
    // Track current active model from turn_context, payload.model, or world_state
    record_model(
        file,
        record
            .pointer("/payload/turn_context/model")
            .or_else(|| record.pointer("/payload/model"))
            .or_else(|| record.pointer("/payload/state/model"))
            .or_else(|| record.pointer("/payload/collaboration_mode/settings/model"))
            .and_then(Value::as_str),
    );
    if record_type != Some("token_usage_record") {
        return;
    }
    let Some(timestamp) = timestamp(record) else {
        return;
    };
    let Some(usage) = record.pointer("/payload/usage") else {
        return;
    };
    let input = number(usage, "input_tokens");
    let output = number(usage, "output_tokens");
    let cached_read = number(usage, "cached_input_tokens");
    let cache_write = number(usage, "cache_write_input_tokens");
    let parsed = ParsedUsage::from_fields(
        input,
        output,
        cached_read,
        cache_write,
        number(usage, "reasoning_output_tokens"),
        number_optional(usage, "total_tokens"),
        None,
    );
    file.record(timestamp, cutoff_timestamp, parsed);
}

pub fn parse_claude_record(record: &Value, file: &mut FileUsage, cutoff_timestamp: i64) {
    record_working_directory(file, record.get("cwd"));
    if record.get("type").and_then(Value::as_str) != Some("assistant") {
        return;
    }
    record_model(
        file,
        record
            .pointer("/message/model")
            .or_else(|| record.get("model"))
            .and_then(Value::as_str),
    );
    let Some(timestamp) = timestamp(record) else {
        return;
    };
    // Claude Code records the provider response under `message`.  Accept the
    // older top-level shape only for backward-compatible local history.
    let Some(usage) = record
        .pointer("/message/usage")
        .or_else(|| record.get("usage"))
    else {
        return;
    };
    let cache_write = number_optional(usage, "cache_creation_input_tokens").unwrap_or_else(|| {
        usage
            .get("cache_creation")
            .map(|cache| {
                number(cache, "ephemeral_1h_input_tokens")
                    .saturating_add(number(cache, "ephemeral_5m_input_tokens"))
            })
            .unwrap_or(0)
    });
    let input_tokens = number(usage, "input_tokens");
    let output_tokens = number(usage, "output_tokens");
    let cached_read_tokens = number(usage, "cache_read_input_tokens");
    let total_tokens = input_tokens
        .saturating_add(output_tokens)
        .saturating_add(cached_read_tokens)
        .saturating_add(cache_write);
    let parsed = ParsedUsage::from_fields(
        input_tokens,
        output_tokens,
        cached_read_tokens,
        cache_write,
        0,
        Some(total_tokens),
        None,
    );
    file.record(timestamp, cutoff_timestamp, parsed);
}

pub fn parse_pi_record(record: &Value, file: &mut FileUsage, cutoff_timestamp: i64) {
    if record.get("type").and_then(Value::as_str) == Some("session") {
        let supported_version = record
            .get("version")
            .and_then(Value::as_u64)
            .is_none_or(|version| version <= 3);
        if supported_version {
            record_working_directory(file, record.get("cwd"));
        }
        return;
    }
    if record.get("type").and_then(Value::as_str) != Some("message")
        || record.pointer("/message/role").and_then(Value::as_str) != Some("assistant")
    {
        return;
    }
    record_model(
        file,
        record
            .pointer("/message/model")
            .or_else(|| record.get("model"))
            .and_then(Value::as_str),
    );
    let Some(timestamp) = timestamp(record) else {
        return;
    };
    let Some(usage) = record
        .get("usage")
        .or_else(|| record.pointer("/message/usage"))
    else {
        return;
    };
    let input = number(usage, "input");
    let output = number(usage, "output");
    let cache_read = number(usage, "cacheRead");
    let cache_write = number(usage, "cacheWrite");
    let cost = cost_microusd(usage.pointer("/cost/total"));
    let parsed = ParsedUsage::from_fields(
        input,
        output,
        cache_read,
        cache_write,
        number(usage, "reasoning"),
        number_optional(usage, "totalTokens"),
        cost,
    );
    file.record(timestamp, cutoff_timestamp, parsed);
}
