//! Strict validation of the two Canvas run events before Console publication (contracts 4.3, 12.4.2).
//!
//! Host generation events already carry `projectId` (the event worker checks it equals the retained
//! project BEFORE validation) and are forwarded UNCHANGED. Both validators are visible exactly where
//! canon's `pub(super)` in `response_validation` puts them: the `studio` module and its descendants. Only declared keys are admitted, so no
//! argument identity, agent-authored payload or extra key reaches the UI.

use exec_domain::reliability::ServiceError;
use serde_json::Value;

use super::{errors, exact_object, validation};
use crate::studio::mcp::descriptor_effect;

const MAX_MODEL_BYTES: usize = 256;
const MAX_TOTAL: u64 = 4;
const MAX_CALL_ID_BYTES: usize = 512;

fn id(value: &Value) -> Result<(), ServiceError> {
    value
        .as_str()
        .ok_or_else(errors::unavailable)
        .and_then(validation::id)
        .map_err(|_| errors::unavailable())
}

/// Exactly `{projectId, generationId, state, done, total, model}` plus optional `runId`.
/// `state` is one of the five known states, `0 <= done <= total <= 4` as safe integers, and the model
/// is nonblank and at most 256 UTF-8 bytes. A person-origin generation omits `runId`.
#[cfg(test)]
pub(in crate::studio) fn generation_event(value: &Value) -> Result<(), ServiceError> {
    let object = exact_object(
        value,
        &[
            "projectId",
            "generationId",
            "state",
            "done",
            "total",
            "model",
        ],
        &["runId"],
    )?;
    id(&object["projectId"])?;
    id(&object["generationId"])?;
    if let Some(run) = object.get("runId") {
        id(run)?;
    }
    let state_known = object["state"].as_str().is_some_and(|state| {
        matches!(
            state,
            "pending" | "running" | "done" | "failed" | "cancelled"
        )
    });
    let (Some(done), Some(total)) = (object["done"].as_u64(), object["total"].as_u64()) else {
        return Err(errors::unavailable());
    };
    let model_ok = object["model"]
        .as_str()
        .is_some_and(|model| !model.trim().is_empty() && model.len() <= MAX_MODEL_BYTES);
    if !state_known || !model_ok || done > total || total > MAX_TOTAL {
        return Err(errors::unavailable());
    }
    Ok(())
}

/// Exactly the six keys `{projectId, runId, callId, tool, effect, state}`. `tool` is one of the nineteen
/// descriptors and `effect` must equal that descriptor's own `read|write|external`.
pub(in crate::studio) fn activity_event(value: &Value) -> Result<(), ServiceError> {
    let object = exact_object(
        value,
        &["projectId", "runId", "callId", "tool", "effect", "state"],
        &[],
    )?;
    id(&object["projectId"])?;
    id(&object["runId"])?;
    let call_ok = object["callId"]
        .as_str()
        .is_some_and(|call| !call.trim().is_empty() && call.len() <= MAX_CALL_ID_BYTES);
    let effect_ok = object["tool"]
        .as_str()
        .and_then(descriptor_effect)
        .and_then(|effect| serde_json::to_value(effect).ok())
        .is_some_and(|expected| expected == object["effect"]);
    let state_ok = matches!(object["state"].as_str(), Some("started" | "finished"));
    if !call_ok || !effect_ok || !state_ok {
        return Err(errors::unavailable());
    }
    Ok(())
}
