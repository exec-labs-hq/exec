//! MCP error publication for Canvas tools. Native copy is fixed here: no host text, path or arbitrary field
//! is forwarded. Lease-conflict details are published ONLY after the retained call, current hub principal,
//! account and project authority have been rechecked (contracts 12.1); stale authority exposes nothing.
use std::future::Future;

use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::{ErrorCode, ToolError};
use serde_json::json;

use crate::studio::{
    deadline::Deadline,
    host::{
        invalid_reason::{next_step, NextStep},
        CallFailure,
    },
};

pub(super) const OPEN_VIDEO_WITH_VIDEO_OPEN: &str = "Open this video with video_open.";
pub(super) const OPEN_CANVAS_WITH_CANVAS_OPEN: &str = "Open this canvas with canvas_open.";

#[derive(Clone, Copy, PartialEq, Eq)]
enum GenKind {
    Image,
    Music,
    Voice,
    Sfx,
    Audio,
    Transcribe,
    Neutral,
}

fn infer_gen_kind(msg: &str) -> GenKind {
    let lower = msg.to_ascii_lowercase();
    if lower.contains("transcription") {
        GenKind::Transcribe
    } else if lower.contains("music") {
        GenKind::Music
    } else if lower.contains("voice") {
        GenKind::Voice
    } else if lower.contains("sound") || lower.contains("sfx") {
        GenKind::Sfx
    } else if lower.contains("audio") {
        GenKind::Audio
    } else if lower.contains("image") {
        GenKind::Image
    } else {
        GenKind::Neutral
    }
}

pub(super) fn tool(error: &ServiceError) -> ToolError {
    match error.code.as_str() {
        "not_found" => ToolError::new(ErrorCode::NotFound, "That canvas item was not found."),
        "invalid_arguments" | "invalid_request" => {
            if error.message == OPEN_VIDEO_WITH_VIDEO_OPEN
                || error.message == OPEN_CANVAS_WITH_CANVAS_OPEN
            {
                return ToolError::new(ErrorCode::InvalidArguments, error.message.clone());
            }
            let (what, step) = match next_step(&error.message) {
                Some(step) => (error.message.as_str(), step),
                None => ("The canvas request is not valid.", NextStep::Schema),
            };
            ToolError::new(
                ErrorCode::InvalidArguments,
                format!("{what} {}", step.copy()),
            )
        }
        "model_not_allowed" => {
            let copy = match infer_gen_kind(&error.message) {
                GenKind::Image => {
                    "That image model is not available. Call canvas_models to list available models."
                }
                GenKind::Music => {
                    "That music model is not available. Call video_models to list available models."
                }
                GenKind::Voice => {
                    "That voice model is not available. Call video_models to list available models."
                }
                GenKind::Sfx => {
                    "That sound effects model is not available. Call video_models to list available models."
                }
                GenKind::Audio => {
                    "That audio model is not available. Call video_models to list available models."
                }
                GenKind::Transcribe => {
                    "That transcription model is not available. Call video_models to list available models."
                }
                GenKind::Neutral => {
                    "That model is not available. Call canvas_models or video_models to list available models."
                }
            };
            ToolError::new(ErrorCode::InvalidArguments, copy)
        }
        "generation_not_configured" => {
            let copy = match infer_gen_kind(&error.message) {
                GenKind::Image => {
                    "Image generation requires an OpenRouter API key. Configure OPENROUTER_API_KEY in Settings > General."
                }
                GenKind::Voice => {
                    "Voice generation requires an OpenRouter API key. Configure OPENROUTER_API_KEY in Settings > General."
                }
                GenKind::Music => {
                    "Music generation requires an OpenRouter API key. Configure OPENROUTER_API_KEY in Settings > General."
                }
                GenKind::Sfx => {
                    "Sound effects generation requires an OpenRouter API key. Configure OPENROUTER_API_KEY in Settings > General."
                }
                GenKind::Audio => {
                    "Audio generation requires an OpenRouter API key. Configure OPENROUTER_API_KEY in Settings > General."
                }
                GenKind::Transcribe => {
                    "Caption transcription requires an OpenRouter API key. Configure OPENROUTER_API_KEY in Settings > General."
                }
                GenKind::Neutral => {
                    "Media generation requires an OpenRouter API key. Configure OPENROUTER_API_KEY in Settings > General."
                }
            };
            // Not retryable: waiting never adds a key, so an agent must stop and tell the person
            // instead of looping on a provider-unavailable (retryable) code. Memory does the same.
            ToolError::new(ErrorCode::NotAllowed, copy)
                .with_details(json!({"reason": "generation_not_configured"}))
        }
        "agent_busy" => ToolError::new(ErrorCode::Busy, "The agent is still editing the timeline.")
            .with_details(json!({"reason": "agent_busy"})),
        "busy" | "concurrency_limited" => {
            let msg = if error.message == crate::studio::video::helper_call::BUSY_RENDER_MESSAGE {
                crate::studio::video::helper_call::BUSY_RENDER_MESSAGE
            } else {
                "The canvas is busy. Wait a few seconds, then call again."
            };
            ToolError::new(ErrorCode::Busy, msg)
        }
        "timeout" => ToolError::new(ErrorCode::Timeout, "The canvas did not finish in time."),
        "cancelled" => ToolError::new(ErrorCode::Cancelled, "The operation was cancelled."),
        "not_enough_memory" => ToolError::new(
            ErrorCode::ToolFailed,
            "Not enough free memory to render. Close other apps and try again.",
        )
        .with_details(json!({"reason": "not_enough_memory"})),
        "engine_unavailable" => ToolError::new(
            ErrorCode::ProviderUnavailable,
            "Media processing is unavailable in this build.",
        ),
        "unavailable"
        | "provider_unavailable"
        | "cloud_unavailable"
        | "session_refreshing"
        | "account_changed" => ToolError::new(
            ErrorCode::ProviderUnavailable,
            "The canvas is reconnecting. Try again shortly.",
        ),
        "budget_exceeded" => {
            let copy = match infer_gen_kind(&error.message) {
                GenKind::Image => "Your image generation limit has been reached.",
                GenKind::Transcribe => "Your transcription limit has been reached.",
                GenKind::Music | GenKind::Voice | GenKind::Sfx | GenKind::Audio => {
                    "Your audio generation limit has been reached."
                }
                GenKind::Neutral => "Your generation limit has been reached.",
            };
            ToolError::new(ErrorCode::ToolFailed, copy)
        }
        "provider_rejected" => {
            let copy = match infer_gen_kind(&error.message) {
                GenKind::Image => {
                    "The image model declined this prompt. Revise the prompt and try again."
                }
                GenKind::Transcribe => {
                    "The transcription model could not process this audio. Try another clip or model."
                }
                GenKind::Voice => {
                    "The voice model declined this text. Revise the text and try again."
                }
                GenKind::Music | GenKind::Sfx | GenKind::Audio => {
                    "The audio model declined this prompt. Revise the prompt and try again."
                }
                GenKind::Neutral => {
                    "The generation model declined this request. Revise it and try again."
                }
            };
            ToolError::new(ErrorCode::ToolFailed, copy)
        }
        "too_large" => ToolError::new(ErrorCode::ToolFailed, "That canvas result is too large.")
            .with_details(json!({"reason": "too_large"})),
        "generation_request_conflict" => ToolError::new(
            ErrorCode::Conflict,
            "This request ID already belongs to a different generation. Use a new ID for a different take.",
        ),
        "stale_revision" => ToolError::new(
            ErrorCode::Conflict,
            "This Canvas changed. Read it again with canvas_call and read_drawing.",
        ),
        "conflict" => ToolError::new(
            ErrorCode::ToolFailed,
            "This canvas changed on disk. Ask the person which version to keep.",
        ),
        "not_allowed" | "signed_out" | "forbidden" | "read_only" => not_allowed(),
        _ => ToolError::new(
            ErrorCode::Internal,
            "The canvas could not complete this operation.",
        ),
    }
}

pub(super) fn not_allowed() -> ToolError {
    ToolError::new(ErrorCode::NotAllowed, "This session's access is not valid.")
}

/// Rechecks FIRST, for every failure (not only conflicts), so a revoked call learns nothing about the
/// project, its holders or why the host refused. `recheck` is the same daemon authorization the success
/// path uses; a failed recheck is mapped by `tool` with no private context.
pub(super) async fn publish<R, Fut>(
    failure: CallFailure,
    deadline: Deadline,
    recheck: R,
) -> ToolError
where
    R: Fn(Deadline) -> Fut,
    Fut: Future<Output = Result<(), ServiceError>>,
{
    if let Err(stale) = recheck(deadline).await {
        return match stale.code.as_str() {
            "timeout" | "unavailable" => tool(&stale),
            _ => not_allowed(),
        };
    }
    let CallFailure { error, conflict } = failure;
    let published = tool(&error);
    match conflict {
        Some(conflict) if error.code == "busy" => published.with_details(conflict.to_details()),
        _ => published,
    }
}

#[cfg(test)]
#[path = "errors_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "errors_oss_tests.rs"]
mod oss_tests;
