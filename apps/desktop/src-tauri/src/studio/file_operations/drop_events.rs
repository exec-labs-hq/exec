//! The OS callback admits only bounded metadata; authenticated publication runs off-callback.
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde_json::json;
use tauri::{DragDropEvent, Emitter, Manager, Window, WindowEvent};

use crate::studio::{deadline::Deadline, state::StudioState};

pub(crate) fn handle_drop(window: &Window, event: &WindowEvent) {
    if !crate::studio::popout::is_studio_window(window.label()) {
        return;
    }
    let WindowEvent::DragDrop(DragDropEvent::Drop { paths, position }) = event else {
        return;
    };
    if !valid_metadata(paths, position.x, position.y) {
        return;
    }
    let Some(state) = window
        .try_state::<Arc<StudioState>>()
        .map(|state| state.inner().clone())
    else {
        return;
    };
    let epoch = state.auth.transition_epoch();
    if state.require_epoch(epoch).is_err() {
        return;
    }
    let Ok(permit) = state.admission.clone().try_acquire_owned() else {
        return;
    };
    let window = window.clone();
    let paths = paths.clone();
    let physical = (position.x, position.y);
    let deadline = Deadline::command();
    tauri::async_runtime::spawn(async move {
        let _permit = permit;
        let work = async {
            state.auth.ensure(0).await.map_err(|_| ())?;
            state.require_epoch(epoch).map_err(|_| ())?;
            let scale = window.scale_factor().map_err(|_| ())?;
            let (x, y) = css_coordinates(physical, scale).ok_or(())?;
            state.require_epoch(epoch).map_err(|_| ())?;
            let token = state.drops.capture(paths, epoch).map_err(|_| ())?;
            let result = state.require_epoch(epoch).map_err(|_| ()).and_then(|()| {
                window
                    .emit("studio://drop", json!({"dropToken":token,"x":x,"y":y}))
                    .map_err(|_| ())
            });
            if result.is_err() {
                let _ = state.drops.take(&token, epoch);
            }
            result
        };
        if let Ok(remaining) = deadline.remaining(Duration::from_secs(42)) {
            let _ = tokio::time::timeout(remaining, work).await;
        }
    });
}

fn valid_metadata(paths: &[PathBuf], x: f64, y: f64) -> bool {
    x.is_finite()
        && y.is_finite()
        && !paths.is_empty()
        && paths.len() <= 64
        && paths
            .iter()
            .all(|path| path.is_absolute() && path.to_str().is_some_and(|path| path.len() <= 4096))
}

fn css_coordinates((x, y): (f64, f64), scale: f64) -> Option<(f64, f64)> {
    if !x.is_finite() || !y.is_finite() || !scale.is_finite() || scale <= 0.0 {
        return None;
    }
    let (x, y) = (x / scale, y / scale);
    (x.is_finite() && y.is_finite()).then_some((x, y))
}

#[cfg(test)]
mod tests;
