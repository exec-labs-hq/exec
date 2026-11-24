//! The native shell owns screen selection and corner attachment; the page only draws its shape.

use tauri::{AppHandle, Emitter, Manager, Monitor, WebviewWindow};

use super::corner::Corner;
use super::placement::{launcher_area, logical_area, Area};
use super::state::CompanionStore;
use super::window::{area_of, launcher_placement, FULL, LAUNCHER};
use super::{frame, CORNER_EVENT};

// Saved origins are expressed relative to the original window size. Keep their centers stable
// across layout changes so older anchors still select the correct display and corner.
const ANCHOR_SIZE: (i32, i32) = (388, 64);

#[derive(Debug, Clone, Copy)]
struct DisplayArea {
    screen: Area,
    usable: Area,
}

fn display_of(monitor: &Monitor) -> DisplayArea {
    DisplayArea {
        screen: logical_area(
            (monitor.position().x, monitor.position().y),
            (monitor.size().width, monitor.size().height),
            monitor.scale_factor(),
        ),
        usable: area_of(monitor),
    }
}
fn contains((x, y, width, height): Area, point: (i32, i32)) -> bool {
    point.0 >= x && point.0 < x + width && point.1 >= y && point.1 < y + height
}

fn choose_corner(
    remembered: Option<(i32, i32)>,
    saved_corner: Option<Corner>,
    screen: Area,
    infer_corner: bool,
) -> Corner {
    let center = remembered.map(|at| (at.0 + ANCHOR_SIZE.0 / 2, at.1 + ANCHOR_SIZE.1 / 2));
    if infer_corner {
        return center.map_or_else(Corner::default, |point| Corner::nearest(point, screen));
    }
    if let Some(corner) = saved_corner {
        return corner;
    }
    match center {
        Some(point) if contains(screen, point) => Corner::nearest(point, screen),
        _ => Corner::default(),
    }
}

/// Read the final frame after dragging; queued Moved notifications need not have arrived yet.
pub(super) fn remember_current(
    window: &WebviewWindow,
    store: &CompanionStore,
) -> Result<(), String> {
    let scale = window.scale_factor().map_err(|error| error.to_string())?;
    let at = window
        .outer_position()
        .map_err(|error| error.to_string())?
        .to_logical::<i32>(scale);
    let size = window
        .inner_size()
        .map_err(|error| error.to_string())?
        .to_logical::<i32>(scale);
    let size = if (size.width, size.height) == LAUNCHER {
        LAUNCHER
    } else {
        FULL
    };
    store.remember_position(launcher_placement::centered(
        (at.x, at.y),
        size,
        ANCHOR_SIZE,
    ));
    Ok(())
}

struct PreviousPlaced<'a> {
    store: &'a CompanionStore,
    before: Option<Option<(i32, i32)>>,
}

impl Drop for PreviousPlaced<'_> {
    fn drop(&mut self) {
        if let Some(before) = self.before {
            self.store.set_placed(before);
        }
    }
}

fn apply_with(
    store: &CompanionStore,
    displays: &[DisplayArea],
    fallback: Option<DisplayArea>,
    size: (i32, i32),
    infer_corner: bool,
    place: impl FnOnce((i32, i32)) -> Result<(), String>,
) -> Result<Corner, String> {
    let remembered = store.position();
    let center = remembered.map(|at| (at.0 + ANCHOR_SIZE.0 / 2, at.1 + ANCHOR_SIZE.1 / 2));
    let matched_display = center.and_then(|point| {
        displays
            .iter()
            .find(|candidate| contains(candidate.screen, point))
            .copied()
    });
    let on_saved_display = matched_display.is_some();
    let display = matched_display
        .or(fallback)
        .ok_or("Couldn't find a display for voice controls.")?;
    let corner = choose_corner(remembered, store.corner(), display.screen, infer_corner);
    // The tab touches the desktop edges. Expanded controls also clear the Dock.
    let area = if size == LAUNCHER {
        launcher_area(display.screen, display.usable)
    } else {
        display.usable
    };
    let at = corner.at(size, area);
    let placed_pill = launcher_placement::centered(at, size, ANCHOR_SIZE);
    let mut rollback = PreviousPlaced {
        store,
        before: Some(store.placed()),
    };
    store.set_placed(Some(placed_pill));
    place(at)?;
    rollback.before = None;
    // A failed native change must not commit an anchor; an unplugged display keeps its saved coordinates.
    if infer_corner || remembered.is_none() || on_saved_display {
        store.remember_anchor(placed_pill, corner);
    }
    Ok(corner)
}

/// Reuse the saved coordinates to identify the display. Corner identity is explicit.
pub(super) fn apply(
    app: &AppHandle,
    window: &WebviewWindow,
    store: &CompanionStore,
    size: (i32, i32),
    infer_corner: bool,
) -> Result<(), String> {
    let monitors = app
        .available_monitors()
        .map_err(|error| error.to_string())?;
    let displays: Vec<_> = monitors.iter().map(display_of).collect();
    let fallback = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten())
        .as_ref()
        .map(display_of);
    let corner = apply_with(store, &displays, fallback, size, infer_corner, |at| {
        super::panel::set_corner_tab_level(window, size == LAUNCHER);
        if !crate::qa::isolated() {
            frame::place(window, at, size)
        } else {
            // Keep the owned test window on its virtual display while using the same atomic point-size
            // transaction. Queuing a density-scaled resize before QA moves displays can double its size.
            let scale = window.scale_factor().map_err(|error| error.to_string())?;
            let current = window
                .outer_position()
                .map_err(|error| error.to_string())?
                .to_logical::<i32>(scale);
            frame::place(window, (current.x, current.y), size)
        }
    })?;
    window
        .emit_to(super::COMPANION_LABEL, CORNER_EVENT, corner)
        .map_err(|error| error.to_string())
}

fn record_move(store: &CompanionStore, at: (i32, i32), by_user: bool) -> bool {
    let actual = (at.0, at.1 + store.menu_offset());
    if store.placed() == Some(actual)
        || (store.placed().is_none() && store.position() == Some(actual))
    {
        return false;
    }
    store.set_placed(Some(actual));
    if by_user || store.user_moved() {
        store.remember_position(at);
    }
    true
}

/// Record a real move without disk I/O or waiting inside the OS callback.
pub(super) fn moved(window: &WebviewWindow, position: tauri::PhysicalPosition<i32>) {
    let scale = window.scale_factor().unwrap_or(1.0);
    let at = position.to_logical::<f64>(scale);
    let Ok(size) = window.inner_size() else {
        return;
    };
    let size = size.to_logical::<i32>(scale);
    let size = if (size.width, size.height) == LAUNCHER {
        LAUNCHER
    } else {
        FULL
    };
    let at = launcher_placement::centered(
        (at.x.round() as i32, at.y.round() as i32),
        size,
        ANCHOR_SIZE,
    );
    if let Some(store) = window.app_handle().try_state::<CompanionStore>() {
        let by_user = super::dismiss::button_down();
        if record_move(&store, at, by_user) {
            store.persist_after_move(window.app_handle().clone(), by_user);
        }
    }
}

#[cfg(test)]
#[path = "corner_window_tests.rs"]
mod tests;
