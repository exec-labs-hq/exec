use super::HarnessHostToHost;

/// Frame discriminants this build understands, in wire order.
///
/// The generated enums are `#[serde(untagged)]` because the schema expresses the
/// union as `anyOf`, and the generated `t` field is a plain `String`. Serde would
/// therefore accept an unknown `t` as whichever variant happens to fit. Decoding
/// through [`decode`] makes an unrecognised discriminant a rejection.
pub(super) const INBOUND_FRAMES: &[&str] =
    &["ready", "fatal", "response", "event", "content_request"];
pub(super) const EVENT_KINDS: &[&str] = &[
    "message_delta",
    "message_completed",
    "item_upsert",
    "activity",
    "approval_request",
    "question",
    "usage",
    "error",
    "phase_changed",
    "turn",
    "commands_changed",
    "models_changed",
    "inventory_changed",
    "reasoning_delta",
];
pub(super) const RESPONSE_OPS: &[&str] = &[
    "inventory.refresh",
    "models.list",
    "session.ready",
    "acknowledged",
    "session.injected",
    "session.output",
    "configuration.probe",
];

/// Why an inbound line was not accepted as a frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FrameError {
    /// Not JSON, or not a JSON object.
    Malformed(String),
    /// Missing or non-string `t`.
    MissingDiscriminant,
    /// A `t`, `kind`, or `op` this build does not know. Usually version skew.
    UnknownDiscriminant { field: &'static str, value: String },
    /// Known discriminant, wrong shape.
    Invalid { frame: String, reason: String },
    /// Over the per-frame byte budget, so it is dropped before parsing.
    TooLarge { bytes: usize, limit: usize },
}

impl std::fmt::Display for FrameError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Malformed(reason) => write!(formatter, "malformed frame: {reason}"),
            Self::MissingDiscriminant => write!(formatter, "frame has no 't' discriminant"),
            Self::UnknownDiscriminant { field, value } => {
                write!(formatter, "unknown {field}: {value}")
            }
            Self::Invalid { frame, reason } => write!(formatter, "invalid {frame} frame: {reason}"),
            Self::TooLarge { bytes, limit } => {
                write!(
                    formatter,
                    "frame is {bytes} bytes, over the {limit} byte limit"
                )
            }
        }
    }
}

/// Largest single inbound frame. A harness that streams a whole file into one
/// event must be refused at the seam, not after it has allocated.
pub const MAX_FRAME_BYTES: usize = 512 * 1024;

/// Decode one NDJSON line from the Harness Host, rejecting anything this build
/// does not recognise.
pub fn decode(line: &str) -> Result<HarnessHostToHost, FrameError> {
    if line.len() > MAX_FRAME_BYTES {
        return Err(FrameError::TooLarge {
            bytes: line.len(),
            limit: MAX_FRAME_BYTES,
        });
    }
    let value: serde_json::Value =
        serde_json::from_str(line).map_err(|error| FrameError::Malformed(error.to_string()))?;
    let object = value
        .as_object()
        .ok_or_else(|| FrameError::Malformed("frame is not a JSON object".into()))?;

    let frame_type: &str = object
        .get("t")
        .and_then(serde_json::Value::as_str)
        .ok_or(FrameError::MissingDiscriminant)?;
    if !INBOUND_FRAMES.contains(&frame_type) {
        return Err(FrameError::UnknownDiscriminant {
            field: "frame type",
            value: frame_type.to_string(),
        });
    }

    if frame_type == "event" {
        let kind = object
            .get("envelope")
            .and_then(|envelope| envelope.get("event"))
            .and_then(|event| event.get("kind"))
            .and_then(serde_json::Value::as_str)
            .ok_or(FrameError::Invalid {
                frame: "event".into(),
                reason: "envelope.event.kind is missing".into(),
            })?;
        if !EVENT_KINDS.contains(&kind) {
            return Err(FrameError::UnknownDiscriminant {
                field: "event kind",
                value: kind.to_string(),
            });
        }
        validate_runtime_task(object)?;
    }
    if frame_type == "response" {
        if let Some(op) = object
            .get("payload")
            .and_then(|payload| payload.get("op"))
            .and_then(serde_json::Value::as_str)
        {
            if !RESPONSE_OPS.contains(&op) {
                return Err(FrameError::UnknownDiscriminant {
                    field: "response op",
                    value: op.to_string(),
                });
            }
        }
    }

    let frame_type = frame_type.to_string();
    serde_json::from_value(value).map_err(|error| FrameError::Invalid {
        frame: frame_type,
        reason: error.to_string(),
    })
}

fn validate_runtime_task(
    frame: &serde_json::Map<String, serde_json::Value>,
) -> Result<(), FrameError> {
    let Some(runtime) = frame
        .get("envelope")
        .and_then(|envelope| envelope.get("runtime"))
    else {
        return Ok(());
    };
    let runtime = runtime
        .as_object()
        .ok_or_else(|| invalid_task_runtime("runtime is not an object"))?;
    let Some(event_type) = runtime.get("type").and_then(serde_json::Value::as_str) else {
        return Ok(());
    };
    if !event_type.starts_with("task.") {
        return Ok(());
    }

    let payload = runtime
        .get("payload")
        .and_then(serde_json::Value::as_object)
        .ok_or_else(|| invalid_task_runtime("task payload is not an object"))?;
    for field in ["taskId", "spawnTurnId", "taskStatus"] {
        if payload
            .get(field)
            .and_then(serde_json::Value::as_str)
            .is_none_or(str::is_empty)
        {
            return Err(invalid_task_runtime(&format!(
                "task payload.{field} is missing"
            )));
        }
    }
    if event_type == "task.started"
        && payload
            .get("taskLabel")
            .and_then(serde_json::Value::as_str)
            .is_none_or(str::is_empty)
    {
        return Err(invalid_task_runtime(
            "task.started payload.taskLabel is missing",
        ));
    }
    if event_type == "task.completed"
        && !matches!(
            payload
                .get("taskStatus")
                .and_then(serde_json::Value::as_str),
            Some("completed" | "failed" | "interrupted")
        )
    {
        return Err(invalid_task_runtime(
            "task.completed payload.taskStatus is not terminal",
        ));
    }
    Ok(())
}

fn invalid_task_runtime(reason: &str) -> FrameError {
    FrameError::Invalid {
        frame: "event".into(),
        reason: reason.into(),
    }
}
