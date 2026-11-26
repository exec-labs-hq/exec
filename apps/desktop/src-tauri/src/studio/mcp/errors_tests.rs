//! Owning tests for MCP failure publication. Pure (no host/process/network); new behavior, no historical RED.
use std::sync::atomic::{AtomicUsize, Ordering};

use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::ErrorCode;
use serde_json::json;

use super::{publish, tool, OPEN_CANVAS_WITH_CANVAS_OPEN, OPEN_VIDEO_WITH_VIDEO_OPEN};
use crate::studio::{
    deadline::Deadline,
    host::{errors, CallFailure, LeaseConflict, LeaseScope},
};

fn conflict() -> LeaseConflict {
    LeaseConflict {
        holder: "agent:run-1".into(),
        scope: LeaseScope::Page("0:1".into()),
    }
}
fn busy_failure() -> CallFailure {
    CallFailure {
        error: errors::busy(),
        conflict: Some(Box::new(conflict())),
    }
}

#[test]
fn stale_drawing_revision_returns_a_distinct_conflict() {
    let message = crate::studio::host::errors::response(&json!({"code":"stale_revision"}));
    let published = tool(&message);
    assert_eq!(published.code, ErrorCode::Conflict);
    assert!(published.message.contains("read_drawing"));
}

#[tokio::test]
async fn busy_details_publish_only_after_a_successful_authority_recheck() {
    let calls = AtomicUsize::new(0);
    let published = publish(busy_failure(), Deadline::command(), |_| {
        calls.fetch_add(1, Ordering::SeqCst);
        async { Ok(()) }
    })
    .await;
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(published.code, ErrorCode::Busy);
    assert_eq!(
        published.details,
        Some(json!({"holder": "agent:run-1", "scope": {"page": "0:1"}}))
    );
    assert!(
        !published.message.contains("raw host text"),
        "native copy only"
    );
}

#[tokio::test]
async fn authority_retired_after_the_host_error_refuses_every_detail() {
    for stale in [
        ServiceError::new("not_allowed", "x", false),
        ServiceError::new("signed_out", "x", false),
        ServiceError::new("invalid_arguments", "x", false),
    ] {
        let published = publish(busy_failure(), Deadline::command(), |_| {
            let stale = stale.clone();
            async move { Err(stale) }
        })
        .await;
        assert_eq!(published.code, ErrorCode::NotAllowed, "{stale:?}");
        assert!(published.details.is_none());
        let wire = serde_json::to_string(&published).unwrap();
        assert!(
            !wire.contains("agent:run-1") && !wire.contains("holder") && !wire.contains("0:1"),
            "{wire}"
        );
    }
}

#[tokio::test]
async fn a_recheck_that_merely_times_out_or_is_unavailable_still_publishes_no_details() {
    for (code, expected) in [
        ("timeout", ErrorCode::Timeout),
        ("unavailable", ErrorCode::ProviderUnavailable),
    ] {
        let published = publish(busy_failure(), Deadline::command(), |_| async move {
            Err(ServiceError::new(code, "x", true))
        })
        .await;
        assert_eq!(published.code, expected);
        assert!(published.details.is_none());
    }
}

#[tokio::test]
async fn non_conflict_failures_recheck_first_and_never_gain_details() {
    for error in [
        errors::timeout(),
        errors::unavailable(),
        errors::invalid(),
        errors::busy(),
        errors::too_large(),
    ] {
        let calls = AtomicUsize::new(0);
        let published = publish(
            CallFailure::from(error.clone()),
            Deadline::command(),
            |_| {
                calls.fetch_add(1, Ordering::SeqCst);
                async { Ok(()) }
            },
        )
        .await;
        assert_eq!(calls.load(Ordering::SeqCst), 1, "{error:?}");
        assert_eq!(published.code, tool(&error).code);
        let details = if error.code == "too_large" {
            Some(json!({"reason": "too_large"}))
        } else {
            None
        };
        assert_eq!(published.details, details, "{error:?}");
    }
}

#[tokio::test]
async fn a_conflict_attached_to_a_non_busy_error_is_never_published() {
    let failure = CallFailure {
        error: errors::invalid(),
        conflict: Some(Box::new(conflict())),
    };
    let published = publish(failure, Deadline::command(), |_| async { Ok(()) }).await;
    assert_eq!(published.code, ErrorCode::InvalidArguments);
    assert!(published.details.is_none());
}

#[test]
fn an_invalid_call_names_its_reason_only_when_native_produced_it() {
    let reasoned = crate::studio::host::errors::response(&json!({
        "code": "invalid_arguments",
        "details": {"reason": "unknown_icon"}
    }));
    let published = tool(&reasoned);
    assert_eq!(published.code, ErrorCode::InvalidArguments);
    assert!(published
        .message
        .starts_with("An <Icon> name was not found."));
    // An icon name is fixed by searching icons, not by reading a schema.
    assert!(published
        .message
        .ends_with("Find a name with canvas_call and name search_icons."));

    for other in [
        errors::invalid(),
        ServiceError::new("invalid_arguments", "host text: /etc/passwd", false),
    ] {
        assert_eq!(
            tool(&other).message,
            "The canvas request is not valid. Call canvas_tool_schema for this tool's exact arguments."
        );
    }
}

#[test]
fn generation_and_cloud_failures_map_to_actionable_mcp_codes() {
    for code in [
        "provider_unavailable",
        "cloud_unavailable",
        "session_refreshing",
        "account_changed",
    ] {
        let published = tool(&ServiceError::new(code, "upstream detail", true));
        assert_eq!(published.code, ErrorCode::ProviderUnavailable, "{code}");
    }
    let model = tool(&ServiceError::new("model_not_allowed", "x", false));
    assert_eq!(model.code, ErrorCode::InvalidArguments);
    assert!(model.message.contains("canvas_models"));
    let limited = tool(&ServiceError::new("concurrency_limited", "x", true));
    assert_eq!(limited.code, ErrorCode::Busy);
    let budget = tool(&ServiceError::new("budget_exceeded", "x", false));
    assert_eq!(budget.code, ErrorCode::ToolFailed);
}

#[test]
fn every_reasoned_refusal_ends_with_its_own_next_step_and_never_a_circular_one() {
    for (details, step) in [
        (
            json!({"reason": "bad_value", "field": "limit"}),
            "Call canvas_tool_schema for this tool's exact arguments.",
        ),
        (
            json!({"reason": "unknown_tool"}),
            "Call canvas_tools to list the tools.",
        ),
    ] {
        let reasoned = crate::studio::host::errors::response(&json!({
            "code": "invalid_arguments",
            "details": details
        }));
        let message = tool(&reasoned).message;
        assert!(message.ends_with(step), "{message}");
        assert_eq!(message.matches("Call canvas_").count(), 1, "{message}");
    }
}

#[test]
fn native_refusals_publish_their_next_step() {
    let option = tool(&crate::studio::host::invalid_reason::bad_option(
        "params.aspect_ratio",
    ));
    assert_eq!(option.code, ErrorCode::InvalidArguments);
    assert!(option
        .message
        .ends_with("Call canvas_models for the allowed values."));
    let open = tool(&crate::studio::host::invalid_reason::bad_open("create"));
    assert!(open.message.contains("{\"create\":{\"title\""));
}

#[test]
fn surface_mismatch_and_kind_aware_generation_errors_publish_accurate_copy() {
    let vid_err = tool(&ServiceError::new(
        "invalid_arguments",
        OPEN_VIDEO_WITH_VIDEO_OPEN,
        false,
    ));
    assert_eq!(vid_err.code, ErrorCode::InvalidArguments);
    assert_eq!(vid_err.message, OPEN_VIDEO_WITH_VIDEO_OPEN);

    let canvas_err = tool(&ServiceError::new(
        "invalid_arguments",
        OPEN_CANVAS_WITH_CANVAS_OPEN,
        false,
    ));
    assert_eq!(canvas_err.code, ErrorCode::InvalidArguments);
    assert_eq!(canvas_err.message, OPEN_CANVAS_WITH_CANVAS_OPEN);

    let music_model = tool(&ServiceError::new(
        "model_not_allowed",
        "That music model is not available.",
        false,
    ));
    assert!(music_model.message.contains("music model"));
    assert!(music_model.message.contains("video_models"));

    let audio_budget = tool(&ServiceError::new(
        "budget_exceeded",
        "Your audio budget is used up.",
        false,
    ));
    assert_eq!(
        audio_budget.message,
        "Your audio generation limit has been reached."
    );
    let neutral_budget = tool(&ServiceError::new(
        "budget_exceeded",
        "Your generation budget is used up for now.",
        false,
    ));
    assert_eq!(
        neutral_budget.message,
        "Your generation limit has been reached."
    );

    let audio_rejected = tool(&ServiceError::new(
        "provider_rejected",
        "The audio service couldn't make that audio.",
        false,
    ));
    assert!(audio_rejected.message.contains("audio model"));
    assert!(!audio_rejected.message.contains("image"));

    let tx_rejected = tool(&ServiceError::new(
        "provider_rejected",
        "The transcription service couldn't transcribe that audio.",
        false,
    ));
    assert!(tx_rejected.message.contains("transcription model"));
}
