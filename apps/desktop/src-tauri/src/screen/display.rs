//! Which display a lesson is about: the one under the pointer, else the main one.

use core_graphics::display::CGDisplay;
use core_graphics::event::CGEvent;
use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};

use super::display_rect::DisplayRect;

/// A display the capture can name and the overlay can sit exactly on.
#[derive(Clone, Copy, Debug)]
pub struct Target {
    pub id: u32,
    pub rect: DisplayRect,
    /// Pixels per logical point.
    pub scale: f64,
}

fn describe(id: u32) -> Target {
    let display = CGDisplay::new(id);
    let bounds = display.bounds();
    let width = bounds.size.width.max(1.0);
    Target {
        id,
        rect: DisplayRect {
            x: bounds.origin.x,
            y: bounds.origin.y,
            width,
            height: bounds.size.height,
        },
        scale: display.pixels_wide() as f64 / width,
    }
}

/// Every display that is on.
pub fn all() -> Vec<Target> {
    CGDisplay::active_displays()
        .unwrap_or_default()
        .into_iter()
        .map(describe)
        .collect()
}

/// The display under the pointer. The pointer position is in the same global points as `bounds`.
pub fn under_pointer() -> Target {
    let point = CGEventSource::new(CGEventSourceStateID::HIDSystemState)
        .ok()
        .and_then(|source| CGEvent::new(source).ok())
        .map(|event| event.location());
    let displays = all();
    point
        .and_then(|p| {
            displays.iter().copied().find(|d| {
                p.x >= d.rect.x
                    && p.x < d.rect.x + d.rect.width
                    && p.y >= d.rect.y
                    && p.y < d.rect.y + d.rect.height
            })
        })
        .or_else(|| displays.first().copied())
        .unwrap_or_else(|| describe(CGDisplay::main().id))
}
