use core_graphics::base::kCGImageAlphaPremultipliedLast;
use core_graphics::color_space::CGColorSpace;
use core_graphics::context::CGContext;
use core_graphics::display::{CGPoint, CGSize};
use foreign_types::ForeignType;

use super::*;

#[test]
fn an_independent_ready_display_keeps_its_live_capture_region() {
    let ready = DisplayGeometry {
        is_virtual: true,
        ..DisplayGeometry::default()
    };
    let live = CGRect::new(&CGPoint::new(1512.0, 0.0), &CGSize::new(1920.0, 1080.0));
    let captured = capture_bounds(&ready, live).expect("ready virtual region");
    assert_eq!(
        (
            captured.origin.x,
            captured.origin.y,
            captured.size.width,
            captured.size.height
        ),
        (1512.0, 0.0, 1920.0, 1080.0)
    );
}

#[test]
fn capture_refuses_a_primary_display() {
    let primary = DisplayGeometry::default();
    let live = CGRect::new(&CGPoint::new(0.0, 0.0), &CGSize::new(1512.0, 982.0));
    assert!(capture_bounds(&primary, live).is_none());
}

#[test]
fn invalidated_geometry_cannot_be_replaced_by_positive_live_bounds() {
    let mirrored = DisplayGeometry {
        is_virtual: true,
        width: 0.0,
        height: 0.0,
        ..DisplayGeometry::default()
    };
    let live = CGRect::new(&CGPoint::new(0.0, 0.0), &CGSize::new(1512.0, 982.0));
    assert!(capture_bounds(&mirrored, live).is_none());
}

#[test]
fn unavailable_live_bounds_never_fall_back_to_stored_geometry() {
    let ready = DisplayGeometry {
        is_virtual: true,
        ..DisplayGeometry::default()
    };
    assert!(capture_bounds(
        &ready,
        CGRect::new(&CGPoint::new(0.0, 0.0), &CGSize::new(0.0, 0.0))
    )
    .is_none());
}

/// A detailed image drawn in memory: a grid of varied colors, so a
/// lower quality visibly shrinks it.
fn detailed_frame() -> Frame {
    let context = CGContext::create_bitmap_context(
        None,
        256,
        256,
        8,
        0,
        &CGColorSpace::create_device_rgb(),
        kCGImageAlphaPremultipliedLast,
    );
    for cell in 0..(64 * 64) {
        let (x, y) = (f64::from(cell % 64), f64::from(cell / 64));
        let shade = |seed: u32| f64::from((cell * seed + 17) % 251) / 251.0;
        context.set_rgb_fill_color(shade(31), shade(57), shade(97), 1.0);
        context.fill_rect(CGRect::new(
            &CGPoint::new(x * 4.0, y * 4.0),
            &CGSize::new(4.0, 4.0),
        ));
    }
    let image = context.create_image().expect("an image from the context");
    let raw = image.as_ptr().cast::<c_void>();
    // The frame takes over the created reference and releases it.
    std::mem::forget(image);
    Frame(raw)
}

#[test]
fn a_frame_encodes_to_jpeg_and_quality_bounds_its_size() {
    let frame = detailed_frame();
    let best = frame.jpeg(1.0).expect("encodes at full quality");
    let small = frame.jpeg(0.1).expect("encodes at low quality");
    assert_eq!(&best[..2], &[0xFF, 0xD8], "a JPEG starts with SOI");
    assert!(small.len() < best.len());
}
