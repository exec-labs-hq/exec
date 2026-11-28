//! `studio://run-activity`: the native provider's activity signal around admitted Canvas work
//! (contracts 4.3 and 12.4.2).
//!
//! The identity is the daemon-verified `WireToolContext` the retained call already carries: project
//! and run come ONLY from `WireToolPrincipal::Canvas`, the call id is `context.call_id`, and the tool
//! and its effect come from the existing nineteen descriptors (`read`, `write`, `external`). Arguments,
//! agent output and UI hints supply no identity. Every other principal emits nothing.

use exec_daemon::wire::{WireToolContext, WireToolPrincipal};
use exec_mcp_protocol::tool::Effect;
use serde_json::{json, Value};

use super::schemas;
use crate::studio::response_validation;

pub(crate) const RUN_ACTIVITY_EVENT: &str = "studio://run-activity";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ActivityState {
    Started,
    Finished,
}

impl ActivityState {
    fn wire(self) -> &'static str {
        match self {
            Self::Started => "started",
            Self::Finished => "finished",
        }
    }
}

/// Human label for the Activity panel for video/media tools.
pub(crate) fn activity_label(tool: &str) -> Option<&'static str> {
    match tool {
        "video_open" => Some("Opening video"),
        "video_timeline_verify" => Some("Checking timeline"),
        "video_media_probe" => Some("Probing media"),
        "video_media_frame" => Some("Extracting frame"),
        "video_media_import" => Some("Importing media"),
        "video_timeline_read" => Some("Reading timeline"),
        "video_timeline_edit" => Some("Editing timeline"),
        "video_generate_audio" => Some("Generating audio"),
        "video_generate" => Some("Generating media"),
        "video_media_transcribe" => Some("Transcribing audio"),
        "video_motion_write" => Some("Writing motion graphic"),
        "video_motion_blocks" => Some("Listing motion blocks"),
        "video_motion_check" => Some("Checking motion graphic"),
        "video_timeline_look" => Some("Inspecting timeline frames"),
        "video_render_start" => Some("Starting video export"),
        "video_render_status" => Some("Checking video export"),
        "video_render_cancel" => Some("Cancelling video export"),
        "video_project_package" => Some("Saving editable project"),
        _ => None,
    }
}

/// The effect the existing descriptor table declares for this tool, or `None` for any other name.
pub(crate) fn descriptor_effect(tool: &str) -> Option<Effect> {
    schemas::descriptors()
        .into_iter()
        .find(|descriptor| descriptor.name == tool)
        .map(|descriptor| descriptor.effect)
}

/// Returns whether an event was published. `false` when the principal is not Canvas, the tool is not
/// one of the nineteen, or the built event fails the native validator.
pub(crate) fn publish_activity(
    app_events: &dyn Fn(&str, Value),
    context: &WireToolContext,
    tool: &str,
    state: ActivityState,
) -> bool {
    let WireToolPrincipal::Canvas {
        project_id, run_id, ..
    } = &context.principal
    else {
        return false;
    };
    let Some(effect) = descriptor_effect(tool) else {
        return false;
    };
    let event = json!({
        "projectId": project_id,
        "runId": run_id,
        "callId": context.call_id,
        "tool": tool,
        "effect": effect,
        "state": state.wire(),
    });
    if response_validation::activity_event(&event).is_err() {
        return false;
    }
    app_events(RUN_ACTIVITY_EVENT, event);
    true
}

#[cfg(test)]
#[path = "activity_tests.rs"]
mod tests;
