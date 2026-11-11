//! Enforces the board script contract of `explanation.rs` on every write.
//!
//! The script is untrusted agent output. It is rejected, with a message the agent can act on,
//! unless every id, count, length, coordinate and duration is inside its bound. Nothing is
//! repaired or clamped: a mark that silently moved would be drawn in the wrong place.
use std::collections::HashSet;

use serde_json::Value;

use super::explanation::{
    Anchor, BoardOp, BoardScript, BoardStep, OpKind, BOARD_SCHEMA, MAX_BOARD_BYTES, MAX_ID_CHARS,
    MAX_LABEL_CHARS, MAX_OPS_PER_STEP, MAX_OP_MS, MAX_SAY_CHARS, MAX_STEPS, MAX_TEXT_CHARS,
    MIN_OP_MS,
};
use super::explanation_bounds::{
    check_corner, check_frame_id, check_id, check_optional_label, check_point, check_points,
    check_rect, check_segment, check_text, unit,
};

/// Longest name echoed back in an error, so a hostile script cannot bloat a tool result.
const MAX_ECHO_CHARS: usize = 24;

const COMMON_KEYS: &[&str] = &["op", "id", "cue", "durMs"];

/// Every operation and the fields it accepts besides `COMMON_KEYS`. An unknown field is an
/// error, because a misspelled one would otherwise be dropped and the mark drawn wrongly.
const OPS: &[(&str, &[&str])] = &[
    ("line", &["from", "to"]),
    ("arrow", &["from", "to"]),
    ("trace", &["from", "to"]),
    ("polyline", &["points"]),
    ("polygon", &["points"]),
    ("rect", &["rect"]),
    ("ellipse", &["rect"]),
    ("path", &["points"]),
    ("text", &["at", "text"]),
    ("label", &["at", "text"]),
    ("pointer", &["at", "label"]),
    ("highlight", &["rect"]),
    ("ring", &["rect"]),
    ("erase", &["target"]),
    ("clear", &[]),
    ("square_on_segment", &["from", "to", "side", "label"]),
    ("angle_arc", &["vertex", "from", "to", "label"]),
    ("right_angle", &["vertex", "from", "to"]),
    ("brace", &["from", "to", "label"]),
    ("underline", &["from", "to"]),
    ("dimension", &["from", "to", "label"]),
];

/// Parses and checks a `board.json`. Returns the typed script or one actionable message.
pub fn validate_board(bytes: &[u8]) -> Result<BoardScript, String> {
    if bytes.len() > MAX_BOARD_BYTES {
        return Err(format!(
            "board.json is larger than {} KiB.",
            MAX_BOARD_BYTES / 1024
        ));
    }
    let root: Value =
        serde_json::from_slice(bytes).map_err(|_| "board.json is not valid JSON.".to_owned())?;
    let steps_json = root
        .get("steps")
        .and_then(Value::as_array)
        .ok_or("board.json needs a \"steps\" array.")?;
    if steps_json.is_empty() || steps_json.len() > MAX_STEPS {
        return Err(format!("A lesson needs between 1 and {MAX_STEPS} steps."));
    }
    for (index, step) in steps_json.iter().enumerate() {
        check_op_keys(step, index)?;
    }
    let script: BoardScript = serde_json::from_value(root).map_err(|error| error.to_string())?;
    if script.schema != BOARD_SCHEMA {
        return Err(format!("board.json schema must be {BOARD_SCHEMA}."));
    }
    check_steps(&script.steps)?;
    Ok(script)
}

fn echo(value: &str) -> String {
    value.chars().take(MAX_ECHO_CHARS).collect()
}

/// Checks the field names of every operation in one step, and the operation count, before the
/// step is parsed, so an oversized or misspelled step costs nothing to refuse.
fn check_op_keys(step: &Value, index: usize) -> Result<(), String> {
    let Some(ops) = step.get("ops").and_then(Value::as_array) else {
        return Ok(()); // The typed parse reports a missing or malformed "ops".
    };
    if ops.len() > MAX_OPS_PER_STEP {
        return Err(format!(
            "steps[{index}] has more than {MAX_OPS_PER_STEP} ops."
        ));
    }
    for (op_index, op) in ops.iter().enumerate() {
        let at = format!("steps[{index}].ops[{op_index}]");
        let object = op
            .as_object()
            .ok_or_else(|| format!("{at} must be an object."))?;
        let name = object
            .get("op")
            .and_then(Value::as_str)
            .ok_or_else(|| format!("{at} needs an \"op\" name."))?;
        let Some((_, allowed)) = OPS.iter().find(|(known, _)| *known == name) else {
            let known: Vec<&str> = OPS.iter().map(|(known, _)| *known).collect();
            return Err(format!(
                "{at}: unknown op \"{}\". Supported: {}.",
                echo(name),
                known.join(", ")
            ));
        };
        for key in object.keys() {
            if !COMMON_KEYS.contains(&key.as_str()) && !allowed.contains(&key.as_str()) {
                return Err(format!("{at}: \"{name}\" has no field \"{}\".", echo(key)));
            }
        }
    }
    Ok(())
}

fn check_steps(steps: &[BoardStep]) -> Result<(), String> {
    let mut step_ids = HashSet::new();
    let mut op_ids = HashSet::new();
    for (index, step) in steps.iter().enumerate() {
        let at = format!("steps[{index}]");
        check_id(&step.id, MAX_ID_CHARS, &format!("{at}.id"))?;
        if !step_ids.insert(step.id.as_str()) {
            return Err(format!("{at}: step id \"{}\" is used twice.", step.id));
        }
        check_text(&step.say, MAX_SAY_CHARS, &format!("{at}.say"))?;
        if let Anchor::Frame { frame_id } = &step.anchor {
            check_frame_id(frame_id, &at)?;
        }
        if let Some(expect) = &step.expect {
            if !matches!(step.anchor, Anchor::Frame { .. }) {
                return Err(format!("{at}: \"expect\" needs a frame anchor."));
            }
            check_rect(&expect.click.rect, &format!("{at}.expect.click.rect"))?;
        }
        for (op_index, op) in step.ops.iter().enumerate() {
            check_op(op, &format!("{at}.ops[{op_index}]"), &mut op_ids)?;
        }
    }
    Ok(())
}

fn check_op(op: &BoardOp, at: &str, op_ids: &mut HashSet<String>) -> Result<(), String> {
    if let Some(cue) = op.cue {
        if !unit(cue) {
            return Err(format!("{at}: cue must be between 0 and 1."));
        }
    }
    if let Some(duration) = op.dur_ms {
        if !(MIN_OP_MS..=MAX_OP_MS).contains(&duration) {
            return Err(format!(
                "{at}: durMs must be between {MIN_OP_MS} and {MAX_OP_MS}."
            ));
        }
    }
    check_kind(&op.kind, at, op_ids)?;
    if let Some(id) = &op.id {
        check_id(id, MAX_ID_CHARS, &format!("{at}.id"))?;
        if !op_ids.insert(id.clone()) {
            return Err(format!("{at}: op id \"{id}\" is used twice."));
        }
    }
    Ok(())
}

fn check_kind(kind: &OpKind, at: &str, op_ids: &HashSet<String>) -> Result<(), String> {
    match kind {
        OpKind::Line { from, to }
        | OpKind::Arrow { from, to }
        | OpKind::Trace { from, to }
        | OpKind::Underline { from, to } => check_segment(from, to, at),
        OpKind::Polyline { points } | OpKind::Path { points } => check_points(points, 2, at),
        OpKind::Polygon { points } => check_points(points, 3, at),
        OpKind::Rect { rect }
        | OpKind::Ellipse { rect }
        | OpKind::Highlight { rect }
        | OpKind::Ring { rect } => check_rect(rect, at),
        OpKind::Text { at: position, text } => {
            check_point(position, at)?;
            check_text(text, MAX_TEXT_CHARS, at)
        }
        OpKind::Label { at: position, text } => {
            check_point(position, at)?;
            check_text(text, MAX_LABEL_CHARS, at)
        }
        OpKind::Pointer {
            at: position,
            label,
        } => {
            check_point(position, at)?;
            check_optional_label(label, at)
        }
        OpKind::Erase { target } => {
            if op_ids.contains(target) {
                Ok(())
            } else {
                Err(format!(
                    "{at}: erase target \"{}\" is not an earlier op id.",
                    echo(target)
                ))
            }
        }
        OpKind::Clear => Ok(()),
        OpKind::SquareOnSegment {
            from, to, label, ..
        }
        | OpKind::Brace { from, to, label } => {
            check_segment(from, to, at)?;
            check_optional_label(label, at)
        }
        OpKind::AngleArc {
            vertex,
            from,
            to,
            label,
        } => {
            check_corner(vertex, from, to, at)?;
            check_optional_label(label, at)
        }
        OpKind::RightAngle { vertex, from, to } => check_corner(vertex, from, to, at),
        OpKind::Dimension { from, to, label } => {
            check_segment(from, to, at)?;
            check_text(label, MAX_LABEL_CHARS, at)
        }
    }
}
