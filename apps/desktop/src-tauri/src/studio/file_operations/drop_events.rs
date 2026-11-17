//! The OS callback admits only bounded metadata; authenticated publication runs off-callback.
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::json;
use tauri::{DragDropEvent, Emitter, Manager, Window, WindowEvent};

use crate::studio::{
    deadline::Deadline,
    media_registry::{MAX_IMPORT_FILES, MAX_PATH_BYTES},
    state::StudioState,
};

const DRAG_THROTTLE: Duration = Duration::from_millis(32);

pub(crate) fn handle_drop(window: &Window, event: &WindowEvent) {
    let label = window.label();
    if !crate::studio::popout::is_studio_window(label) {
        return;
    }
    let WindowEvent::DragDrop(drag) = event else {
        return;
    };
    let Some(state) = window.try_state::<Arc<StudioState>>() else {
        return;
    };
    match drag {
        DragDropEvent::Enter { paths, position } => {
            let valid = valid_metadata(paths, position.x, position.y);
            if state.drops.drag_enter(label, valid, Instant::now()) {
                emit_drag_over(window, (position.x, position.y));
            }
        }
        DragDropEvent::Over { position } => {
            if state.drops.drag_over(label, Instant::now(), DRAG_THROTTLE) {
                emit_drag_over(window, (position.x, position.y));
            }
        }
        DragDropEvent::Leave => {
            state.drops.drag_leave(label);
            let _ = window.emit_to(label, "studio://drag", json!({"kind": "leave"}));
        }
        DragDropEvent::Drop { paths, position } => {
            state.drops.drag_leave(label);
            let _ = window.emit_to(label, "studio://drag", json!({"kind": "leave"}));
            handle_drop_commit(
                window,
                state.inner().clone(),
                paths,
                (position.x, position.y),
            );
        }
        _ => {}
    }
}

fn emit_drag_over(window: &Window, physical: (f64, f64)) {
    let Ok(scale) = window.scale_factor() else {
        return;
    };
    let Some((x, y)) = css_coordinates(physical, scale) else {
        return;
    };
    let _ = window.emit_to(
        window.label(),
        "studio://drag",
        json!({"kind": "over", "x": x, "y": y}),
    );
}

fn handle_drop_commit(
    window: &Window,
    state: Arc<StudioState>,
    paths: &[PathBuf],
    physical: (f64, f64),
) {
    if !valid_metadata(paths, physical.0, physical.1) {
        return;
    }
    let epoch = state.auth.transition_epoch();
    if state.require_epoch(epoch).is_err() {
        return;
    }
    let Ok(permit) = state.admission.clone().try_acquire_owned() else {
        return;
    };
    let window = window.clone();
    let paths = paths.to_vec();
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
                    .emit_to(
                        window.label(),
                        "studio://drop",
                        json!({"dropToken": token, "x": x, "y": y}),
                    )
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
        && paths.len() <= MAX_IMPORT_FILES
        && paths.iter().all(|path| {
            path.is_absolute()
                && path
                    .to_str()
                    .is_some_and(|path| path.len() <= MAX_PATH_BYTES)
        })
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
