use super::super::super::types::DiffSide;
use super::{normalize, support::*};
use crate::reliability::ServiceError;
use serde_json::{json, Value};

pub(super) fn position(
    mr: &Value,
    diff: &Value,
    side: &DiffSide,
    line: u64,
) -> Result<Value, ServiceError> {
    if line == 0 || line > i32::MAX as u64 {
        return Err(invalid());
    }
    if diff["too_large"] == true || diff["collapsed"] == true {
        return Err(unsupported(
            "Open this diff on GitLab before commenting on it.",
        ));
    }
    let refs = &mr["diff_refs"];
    for field in ["base_sha", "start_sha", "head_sha"] {
        oid(refs[field].as_str().ok_or_else(malformed)?)?;
    }
    if refs["head_sha"] != mr["sha"] {
        return Err(malformed());
    }
    let mut value = json!({"position_type":"text","base_sha":refs["base_sha"],"start_sha":refs["start_sha"],"head_sha":refs["head_sha"],
        "old_path":normalize::text(diff,"old_path"),"new_path":normalize::text(diff,"new_path")});
    let (old_line, new_line) = locate(normalize::text(diff, "diff"), side, line)?;
    if let Some(line) = old_line {
        value["old_line"] = json!(line);
    }
    if let Some(line) = new_line {
        value["new_line"] = json!(line);
    }
    Ok(value)
}

fn start(range: &str) -> Option<u64> {
    range.get(1..)?.split(',').next()?.parse().ok()
}
fn locate(
    diff: &str,
    side: &DiffSide,
    line: u64,
) -> Result<(Option<u64>, Option<u64>), ServiceError> {
    let mut old = None;
    let mut new = None;
    for text in diff.lines() {
        if text.starts_with("@@ ") {
            let parts: Vec<_> = text.split_whitespace().collect();
            old = parts.get(1).and_then(|part| start(part));
            new = parts.get(2).and_then(|part| start(part));
            continue;
        }
        let (Some(old_number), Some(new_number)) = (old, new) else {
            continue;
        };
        let marker = text.as_bytes().first().copied();
        let target = match side {
            DiffSide::Left => old_number,
            DiffSide::Right => new_number,
        };
        if target == line {
            match (marker, side) {
                (Some(b' '), _) => return Ok((Some(old_number), Some(new_number))),
                (Some(b'-'), DiffSide::Left) => return Ok((Some(old_number), None)),
                (Some(b'+'), DiffSide::Right) => return Ok((None, Some(new_number))),
                _ => {}
            }
        }
        if matches!(marker, Some(b' ' | b'-')) {
            old = old_number.checked_add(1);
        }
        if matches!(marker, Some(b' ' | b'+')) {
            new = new_number.checked_add(1);
        }
    }
    Err(ServiceError::new(
        "provider_invalid_diff_line",
        "Choose a line from the current merge request diff before commenting.",
        false,
    ))
}
