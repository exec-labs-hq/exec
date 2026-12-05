use serde_json::Value;

use super::super::redact::redact_value;
use super::{Kind, Omissions, MAX_DOCUMENT_BYTES};

const MAX_LINE_BYTES: usize = 64 * 1024;

pub(super) fn sanitize_jsonl(
    mut raw: &[u8],
    prefix_cut: bool,
    output_left: usize,
    omissions: &mut Omissions,
) -> Option<(String, bool)> {
    let mut cut = prefix_cut;
    if prefix_cut {
        omissions.partial_records += 1;
        let first_boundary = raw.iter().position(|byte| *byte == b'\n')?;
        raw = &raw[first_boundary + 1..];
    }
    if !raw.is_empty() && !raw.ends_with(b"\n") {
        omissions.partial_records += 1;
        let last_boundary = raw.iter().rposition(|byte| *byte == b'\n')?;
        raw = &raw[..last_boundary + 1];
        cut = true;
    }

    // Apply the output budget newest first, then restore chronological order.
    let mut records = Vec::new();
    let mut size = 0;
    for line in raw
        .rsplit(|byte| *byte == b'\n')
        .filter(|line| !line.is_empty())
    {
        if line.len() > MAX_LINE_BYTES {
            omissions.oversized_records += 1;
            cut = true;
            continue;
        }
        let Ok(mut record @ Value::Object(_)) = serde_json::from_slice::<Value>(line) else {
            omissions.invalid_records += 1;
            cut = true;
            continue;
        };
        redact_value(&mut record);
        let Ok(serialized) = serde_json::to_string(&record) else {
            omissions.invalid_records += 1;
            cut = true;
            continue;
        };
        if serialized.len() > MAX_LINE_BYTES {
            omissions.oversized_records += 1;
            cut = true;
            continue;
        }
        if serialized.len() + 1 > output_left - size {
            omissions.output_budget += 1;
            cut = true;
            break;
        }
        size += serialized.len() + 1;
        records.push(serialized);
    }
    if records.is_empty() {
        return None;
    }
    let mut text = String::with_capacity(size);
    for record in records.into_iter().rev() {
        text.push_str(&record);
        text.push('\n');
    }
    Some((text, cut))
}

pub(super) fn sanitize_document(
    raw: &[u8],
    kind: Kind,
    output_left: usize,
    omissions: &mut Omissions,
) -> Option<String> {
    let parsed = match kind {
        Kind::Reports => parse_os_report(raw),
        _ => serde_json::from_slice(raw).ok().filter(Value::is_object),
    };
    let Some(mut value) = parsed else {
        omissions.invalid_records += 1;
        return None;
    };
    redact_value(&mut value);
    let text = serde_json::to_string(&value).ok()?;
    if text.len() > MAX_DOCUMENT_BYTES {
        omissions.oversized_records += 1;
        return None;
    }
    if text.len() > output_left {
        omissions.output_budget += 1;
        return None;
    }
    Some(text)
}

fn parse_os_report(raw: &[u8]) -> Option<Value> {
    let mut records = serde_json::Deserializer::from_slice(raw).into_iter::<Value>();
    let first = records.next()?.ok().filter(Value::is_object)?;
    let second = match records.next() {
        Some(value) => Some(value.ok().filter(Value::is_object)?),
        None => None,
    };
    if records.next().is_some() {
        return None;
    }
    {
        let names = [
            first.get("app_name"),
            first.get("procName"),
            second.as_ref().and_then(|record| record.get("procName")),
        ];
        let mut names = names.into_iter().flatten();
        let allowed = |name: &Value| matches!(name.as_str(), Some("Exec" | "exec-mcp" | "execd"));
        if !names.next().is_some_and(allowed) || !names.all(allowed) {
            return None;
        }
    }
    Some(match second {
        Some(details) => serde_json::json!({"metadata": first, "details": details}),
        None => first,
    })
}
