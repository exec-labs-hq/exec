//! Which display a lesson is about: the one under the pointer, else the main one.

use core_graphics::display::CGDisplay;
use core_graphics::event::CGEvent;
use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
use core_graphics::geometry::CGPoint;

use super::display_rect::DisplayRect;

/// A display the capture can name and the overlay can sit exactly on.
#[derive(Clone, Copy, Debug)]
pub struct Target {
    pub id: u32,
    pub rect: DisplayRect,
    /// Pixels per logical point.
    pub scale: f64,
}

pub(crate) fn backing_scale(
    logical_width: f64,
    logical_height: f64,
    pixel_width: u64,
    max_pixels: usize,
) -> f64 {
    if !logical_width.is_finite() || !logical_height.is_finite() {
        return 1.0;
    }
    let w = logical_width.max(1.0);
    let h = logical_height.max(1.0);
    let raw_scale = (pixel_width as f64 / w).max(1.0);
    let area = w * h;
    let scale = if max_pixels > 0 && area * raw_scale * raw_scale > max_pixels as f64 {
        (max_pixels as f64 / area).sqrt()
    } else {
        raw_scale
    };
    if !scale.is_finite() || scale <= 0.0 {
        1.0
    } else if area <= max_pixels as f64 {
        scale.max(1.0)
    } else {
        scale
    }
}

pub(crate) fn find_display_at(point: Option<CGPoint>, displays: &[Target]) -> Option<Target> {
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
}

fn describe(id: u32) -> Target {
    let display = CGDisplay::new(id);
    let bounds = display.bounds();
    let width = bounds.size.width.max(1.0);
    let height = bounds.size.height.max(1.0);
    let pixel_width = display
        .display_mode()
        .map(|m| m.pixel_width())
        .unwrap_or_else(|| display.pixels_wide());
    Target {
        id,
        rect: DisplayRect {
            x: bounds.origin.x,
            y: bounds.origin.y,
            width,
            height: bounds.size.height,
        },
        scale: backing_scale(
            width,
            height,
            pixel_width,
            crate::screen::render::MAX_CAPTURE_PIXELS,
        ),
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
    find_display_at(point, &displays).unwrap_or_else(|| describe(CGDisplay::main().id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screen::render::MAX_CAPTURE_PIXELS;

    #[test]
    fn backing_scale_uses_native_retina_pixels_and_clamps_within_max_capture_pixels() {
        // (a) 2x Retina (14" MacBook Pro: 1512x982 logical, 3024 native pixel width -> 2.0)
        assert_eq!(backing_scale(1512.0, 982.0, 3024, MAX_CAPTURE_PIXELS), 2.0);

        // (b) 5K default (2560x1440 -> 5120x2880 = 14.7M <= 32M -> 2.0) and 6K/8K clamping within MAX_CAPTURE_PIXELS
        assert_eq!(backing_scale(2560.0, 1440.0, 5120, MAX_CAPTURE_PIXELS), 2.0);
        let clamped = backing_scale(3840.0, 2160.0, 7680, MAX_CAPTURE_PIXELS);
        assert!(
            clamped > 1.9 && clamped < 2.0,
            "expected smooth clamp, got {clamped}"
        );
        let w = (3840.0 * clamped) as usize;
        let h = (2160.0 * clamped) as usize;
        assert!(w * h <= MAX_CAPTURE_PIXELS);
    }

    #[test]
    fn find_display_at_hits_negative_origin_secondary_and_falls_back_to_primary() {
        let primary = Target {
            id: 1,
            rect: DisplayRect {
                x: 0.0,
                y: 0.0,
                width: 1512.0,
                height: 982.0,
            },
            scale: 2.0,
        };
        let secondary = Target {
            id: 2,
            rect: DisplayRect {
                x: -1920.0,
                y: -240.0,
                width: 1920.0,
                height: 1080.0,
            },
            scale: 1.0,
        };
        let displays = [primary, secondary];

        let hit_secondary = find_display_at(Some(CGPoint::new(-500.0, -100.0)), &displays).unwrap();
        assert_eq!(hit_secondary.id, 2);
        assert_eq!(hit_secondary.scale, 1.0);

        let out_of_bounds =
            find_display_at(Some(CGPoint::new(9_000.0, 9_000.0)), &displays).unwrap();
        assert_eq!(out_of_bounds.id, 1);
        assert_eq!(find_display_at(None, &displays).unwrap().id, 1);
    }
}
