//! Takes the picture and gets it to the voice: capture the display, paint the lines on, send it to
//! the voice, keep a copy for the coding agent. Runs on its own thread, because capturing waits
//! on the system.

use std::sync::Arc;

use base64::Engine;

use super::context;
use super::drawing::Drawing;
use super::flow::Controller;
use super::machine::Event;
use super::render;
use super::store;
use super::stroke::Stroke;
use crate::ndjson::WriteAcceptance;
use crate::screen::capture::{self, Leave};
use crate::screen::display_rect::DisplayRect;
use crate::voice_input::protocol::host::MAX_SCREEN_IMAGE_CHARS;
use crate::BridgeSlot;
use tauri::Manager;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DeliveryFailure {
    CaptureTimeoutOrDenied,
    EncodeFailed,
    BridgeRejected,
}

impl DeliveryFailure {
    const fn reason(self) -> &'static str {
        match self {
            Self::CaptureTimeoutOrDenied => "capture_timeout_or_denied",
            Self::EncodeFailed => "encode_failed",
            Self::BridgeRejected => "bridge_rejected",
        }
    }
}
/// Tells the machine the picture is over, however this thread ends.
struct Done {
    controller: Arc<Controller>,
    epoch: u64,
}

impl Drop for Done {
    fn drop(&mut self) {
        self.controller.dispatch(Event::CaptureDone(self.epoch));
    }
}

pub(super) fn start(
    controller: Arc<Controller>,
    epoch: u64,
    strokes: Vec<Stroke>,
    area: Option<DisplayRect>,
) {
    let worker = controller.clone();
    let spawned = std::thread::Builder::new()
        .name("ink-capture".into())
        .spawn(move || {
            let _done = Done {
                controller: worker.clone(),
                epoch,
            };
            let result = deliver(&worker, epoch, &strokes, area);
            capture_metric(
                area,
                match &result {
                    Ok(true) => "sent",
                    Ok(false) => "cancelled",
                    Err(_) => "failed",
                },
            );
            if let Err(failure) = result {
                if worker.is_current(epoch) {
                    let event = failure_feedback(area, failure);
                    if let Some(app) = worker.app() {
                        crate::ipc::emit_all(app, crate::ipc::EV_ERROR, event);
                    }
                }
            }
        });
    if spawned.is_err() {
        tracing::warn!(target: "ink", "could not start screen capture");
        capture_metric(area, "failed");
        controller.dispatch(Event::CaptureDone(epoch));
    }
}

fn deliver(
    controller: &Arc<Controller>,
    epoch: u64,
    strokes: &[Stroke],
    area: Option<DisplayRect>,
) -> Result<bool, DeliveryFailure> {
    let Some((target, overlay_window)) = controller.capture_target(epoch) else {
        return Ok(false);
    };
    // Taken first: it is the app the person was looking at when they drew.
    let place = if area.is_some() {
        // A crop grants only its contents. The foreground window may be outside it.
        context::Context {
            app: String::new(),
            window: String::new(),
            display: context::describe_display(&target),
        }
    } else {
        context::describe(&target)
    };
    let image = capture::capture_leaving(&target, Leave::Only(overlay_window))
        .map_err(|_| DeliveryFailure::CaptureTimeoutOrDenied)?;
    let picture = match area {
        Some(selection) => {
            render::render_area(image, target.rect, selection, MAX_SCREEN_IMAGE_CHARS)
                .map_err(|_| DeliveryFailure::EncodeFailed)?
        }
        None => render::render(image, target.rect, strokes, MAX_SCREEN_IMAGE_CHARS)
            .map_err(|_| DeliveryFailure::EncodeFailed)?,
    };
    if !controller.is_current(epoch) {
        return Ok(false); // cancelled while the picture was being taken
    }
    tracing::info!(
        target: "ink",
        width = picture.width,
        height = picture.height,
        kilobytes = picture.jpeg.len() / 1024,
        "screen ink picture captured"
    );
    let data = base64::engine::general_purpose::STANDARD.encode(&picture.jpeg);
    let app = controller.app().ok_or(DeliveryFailure::BridgeRejected)?;
    let Some(bridge) = app
        .try_state::<Arc<BridgeSlot>>()
        .and_then(|slot| slot.get("ink"))
        .filter(|bridge| bridge.has_live_call())
    else {
        return Ok(false);
    };
    let captured = std::time::Instant::now();
    match controller.with_current_capture(epoch, || bridge.screen_image(data)) {
        None => return Ok(false),
        Some(WriteAcceptance::Rejected) => return Err(DeliveryFailure::BridgeRejected),
        Some(_) => {}
    }
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64);
    let path = crate::workspace_paths::visible_roots(app)
        .ok()
        .and_then(|roots| {
            store::save(&roots.root.join("overlay-drawings"), &picture.jpeg, now_ms).ok()
        });
    let Some(path) = path else {
        tracing::warn!(target: "ink", "could not save screen context for the coding agent");
        return Ok(true);
    };
    controller.set_drawing_for_epoch(
        epoch,
        captured,
        Drawing {
            path: path.to_string_lossy().into_owned(),
            app: place.app,
            window: place.window,
            display: place.display,
            tool: Some(if area.is_some() {
                super::ScreenTool::Area
            } else {
                super::ScreenTool::Pencil
            }),
        },
    );
    Ok(true)
}

fn capture_metric(area: Option<DisplayRect>, outcome: &'static str) {
    exec_runtime_metrics::inc(
        exec_runtime_metrics::APP_VOICE_SCREEN_CONTEXT_TOTAL,
        &[("tool", tool_label(area)), ("outcome", outcome)],
    );
}

fn tool_label(area: Option<DisplayRect>) -> &'static str {
    if area.is_some() {
        "area"
    } else {
        "pencil"
    }
}

fn failure_feedback(area: Option<DisplayRect>, failure: DeliveryFailure) -> crate::ipc::ErrorEvent {
    let reason = failure.reason();
    let tool = tool_label(area);
    tracing::warn!(
        target: "ink",
        reason = %reason,
        tool = %tool,
        "screen context delivery failed"
    );
    crate::voice_cues::play(crate::voice_cues::VoiceCue::Error);
    crate::ipc::ErrorEvent {
        kind: "screen_context_failed".into(),
        message: if area.is_some() {
            "Couldn't share the screen selection. Try again."
        } else {
            "Couldn't share the screen drawing. Try again."
        }
        .into(),
        fix_deeplink: None,
        transient: true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice_cues::{capture_cues, VoiceCue};

    #[test]
    fn delivery_failure_plays_error_cue_and_uses_tool_accurate_copy() {
        assert_eq!(
            DeliveryFailure::CaptureTimeoutOrDenied.reason(),
            "capture_timeout_or_denied"
        );
        assert_eq!(DeliveryFailure::EncodeFailed.reason(), "encode_failed");
        assert_eq!(DeliveryFailure::BridgeRejected.reason(), "bridge_rejected");
        let selection = Some(DisplayRect {
            x: 0.0,
            y: 0.0,
            width: 40.0,
            height: 40.0,
        });
        let mut area_event = None;
        let area_cues = capture_cues(|| {
            area_event = Some(failure_feedback(
                selection,
                DeliveryFailure::CaptureTimeoutOrDenied,
            ));
        });
        assert_eq!(area_cues, vec![VoiceCue::Error]);
        assert_eq!(
            area_event.unwrap().message,
            "Couldn't share the screen selection. Try again."
        );

        let mut pencil_event = None;
        let pencil_cues = capture_cues(|| {
            pencil_event = Some(failure_feedback(None, DeliveryFailure::BridgeRejected));
        });
        assert_eq!(pencil_cues, vec![VoiceCue::Error]);
        assert_eq!(
            pencil_event.unwrap().message,
            "Couldn't share the screen drawing. Try again."
        );
    }

    #[test]
    fn capture_metric_records_screen_context_sent_and_failed_by_tool() {
        let _turn = crate::metrics::global_test_lock();
        exec_runtime_metrics::set_enabled(true);
        let _ = exec_runtime_metrics::drain();

        let area = Some(DisplayRect {
            x: 0.0,
            y: 0.0,
            width: 20.0,
            height: 20.0,
        });
        capture_metric(area, "sent");
        capture_metric(None, "failed");

        let batch = exec_runtime_metrics::drain().expect("recorded screen context metrics");
        exec_runtime_metrics::set_enabled(false);

        let has_sample = |tool: &str, outcome: &str| {
            batch.samples.iter().any(|s| {
                s.name == exec_runtime_metrics::APP_VOICE_SCREEN_CONTEXT_TOTAL
                    && s.labels.get("tool").map(String::as_str) == Some(tool)
                    && s.labels.get("outcome").map(String::as_str) == Some(outcome)
                    && s.value >= 1.0
            })
        };
        assert!(has_sample("area", "sent"));
        assert!(has_sample("pencil", "failed"));
    }
}
