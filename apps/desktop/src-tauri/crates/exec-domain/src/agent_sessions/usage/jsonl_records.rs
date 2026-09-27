//! Numeric projections for supported JSONL providers.

use super::*;

pub fn parse_codex_record(
    record: &JsonlRecordProjection,
    file: &mut FileUsage,
    cutoff_timestamp: i64,
) -> bool {
    if record.record_type.value.as_deref() == Some("session_meta") {
        if let Some(payload) = &record.payload {
            record_working_directory(file, &payload.cwd);
        }
        return true;
    }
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
    let parsed = ParsedUsage::from_fields(
        number(usage.input_tokens),
        number(usage.output_tokens),
        number(usage.cached_input_tokens),
        number(usage.cache_write_input_tokens),
        number(usage.reasoning_output_tokens),
        usage.total_tokens,
        None,
    );
    file.record(timestamp, cutoff_timestamp, parsed);
    true
}

pub fn parse_claude_record(
    record: &JsonlRecordProjection,
    file: &mut FileUsage,
    cutoff_timestamp: i64,
) -> bool {
    record_working_directory(file, &record.cwd);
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
    let input = number(usage.input_tokens);
    let output = number(usage.output_tokens);
    let cache_read = number(usage.cache_read_input_tokens);
    let total = input
        .saturating_add(output)
        .saturating_add(cache_read)
        .saturating_add(cache_write);
    file.record(
        timestamp,
        cutoff_timestamp,
        ParsedUsage::from_fields(input, output, cache_read, cache_write, 0, Some(total), None),
    );
    true
}

pub fn parse_pi_record(
    record: &JsonlRecordProjection,
    file: &mut FileUsage,
    cutoff_timestamp: i64,
) -> bool {
    if record.record_type.value.as_deref() == Some("session") {
        if record.version.is_none_or(|version| version <= 3) {
            record_working_directory(file, &record.cwd);
        }
        return true;
    }
    if record.record_type.value.as_deref() != Some("message")
        || record
            .message
            .as_ref()
            .and_then(|message| message.role.value.as_deref())
            != Some("assistant")
    {
        return true;
    }
    let Some(usage) = record.usage.as_ref().or_else(|| {
        record
            .message
            .as_ref()
            .and_then(|message| message.usage.as_ref())
    }) else {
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
    let cost = usage.cost.as_ref().and_then(JsonlCost::amount);
    file.record(
        timestamp,
        cutoff_timestamp,
        ParsedUsage::from_fields(
            number(usage.input),
            number(usage.output),
            number(usage.cache_read),
            number(usage.cache_write),
            number(usage.reasoning),
            usage.total_tokens_camel,
            cost_microusd(cost),
        ),
    );
    true
}

pub fn parse_command_code_record(
    record: &JsonlRecordProjection,
    file: &mut FileUsage,
    cutoff_timestamp: i64,
) -> bool {
    let record_type = record.record_type.value.as_deref();
    if record_type == Some("session") {
        if record.version.is_none_or(|version| version <= 3) {
            record_working_directory(file, &record.cwd);
        }
        return true;
    }
    if record_type == Some("token_usage_record") {
        return parse_codex_record(record, file, cutoff_timestamp);
    }
    if record_type != Some("message")
        || record
            .message
            .as_ref()
            .and_then(|message| message.role.value.as_deref())
            != Some("assistant")
    {
        return true;
    }
    let Some(usage) = record.usage.as_ref().or_else(|| {
        record
            .message
            .as_ref()
            .and_then(|message| message.usage.as_ref())
    }) else {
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
    let input = number(usage.input).max(number(usage.input_tokens));
    let output = number(usage.output).max(number(usage.output_tokens));
    let cache_read = number(usage.cache_read)
        .max(number(usage.cached_input_tokens))
        .max(number(usage.cache_read_input_tokens));
    let cache_write = number(usage.cache_write)
        .max(number(usage.cache_write_input_tokens))
        .max(number(usage.cache_creation_input_tokens));
    let reasoning = number(usage.reasoning).max(number(usage.reasoning_output_tokens));
    let total = usage
        .total_tokens_camel
        .or(usage.total_tokens)
        .or(usage.total);
    let cost = usage.cost.as_ref().and_then(JsonlCost::amount);
    file.record(
        timestamp,
        cutoff_timestamp,
        ParsedUsage::from_fields(
            input,
            output,
            cache_read,
            cache_write,
            reasoning,
            total,
            cost_microusd(cost),
        ),
    );
    true
}
