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
use crate::screen::capture::{self, Leave};
use crate::voice_input::protocol::host::MAX_SCREEN_IMAGE_CHARS;
use crate::BridgeSlot;
use tauri::Manager;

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

pub(super) fn start(controller: Arc<Controller>, epoch: u64, strokes: Vec<Stroke>) {
    let worker = controller.clone();
    let spawned = std::thread::Builder::new()
        .name("ink-capture".into())
        .spawn(move || {
            let _done = Done {
                controller: worker.clone(),
                epoch,
            };
            if deliver(&worker, epoch, &strokes).is_err() {
                tracing::warn!(target: "ink", "screen ink capture failed");
            }
        });
    if spawned.is_err() {
        controller.dispatch(Event::CaptureDone(epoch));
    }
}

fn deliver(controller: &Arc<Controller>, epoch: u64, strokes: &[Stroke]) -> Result<(), String> {
    let target = controller.target().ok_or("no display")?;
    // Taken first: it is the app the person was looking at when they drew.
    let place = context::describe(&target);
    let image = capture::capture_leaving(&target, Leave::Only(controller.overlay_window()))?;
    let picture = render::render(image, target.rect, strokes, MAX_SCREEN_IMAGE_CHARS)?;
    if !controller.is_current(epoch) {
        return Ok(()); // cancelled while the picture was being taken
    }
    tracing::info!(
        target: "ink",
        width = picture.width,
        height = picture.height,
        kilobytes = picture.jpeg.len() / 1024,
        "screen ink picture captured"
    );
    let data = base64::engine::general_purpose::STANDARD.encode(&picture.jpeg);
    let app = controller.app().ok_or("no app")?;
    let Some(bridge) = app
        .try_state::<Arc<BridgeSlot>>()
        .and_then(|slot| slot.get("ink"))
        .filter(|bridge| bridge.has_live_call())
    else {
        return Ok(());
    };
    if !controller.is_current(epoch) {
        return Ok(());
    }
    bridge.screen_image(data);
    let dir = crate::workspace_paths::visible_roots(app)
        .map_err(|_| "no storage folder".to_owned())?
        .root
        .join("overlay-drawings");
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64);
    let path = store::save(&dir, &picture.jpeg, now_ms).map_err(|error| error.to_string())?;
    controller.set_drawing_for_epoch(
        epoch,
        Drawing {
            path: path.to_string_lossy().into_owned(),
            app: place.app,
            window: place.window,
            display: place.display,
        },
    );
    Ok(())
}
