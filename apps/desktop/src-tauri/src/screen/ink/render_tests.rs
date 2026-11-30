use std::ffi::c_void;

use base64::Engine as _;
use std::ptr;

use objc2::rc::Retained;
use objc2_core_graphics::CGImage;

use super::*;
use crate::screen::ink::stroke::Point;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGColorSpaceCreateDeviceRGB() -> *mut c_void;
    fn CGColorSpaceRelease(space: *mut c_void);
    fn CGBitmapContextCreate(
        data: *mut c_void,
        width: usize,
        height: usize,
        bits: usize,
        row: usize,
        space: *mut c_void,
        info: u32,
    ) -> *mut c_void;
    fn CGBitmapContextCreateImage(context: *mut c_void) -> *mut c_void;
    fn CGContextRelease(context: *mut c_void);
}

/// A blank capture of `width` x `height` pixels, as the screen capture hands one over.
fn capture_of(width: usize, height: usize) -> Image {
    // SAFETY: plain CoreGraphics calls on objects created and checked here.
    unsafe {
        let space = CGColorSpaceCreateDeviceRGB();
        let context = CGBitmapContextCreate(ptr::null_mut(), width, height, 8, 0, space, 5);
        CGColorSpaceRelease(space);
        assert!(!context.is_null());
        let image = CGBitmapContextCreateImage(context);
        CGContextRelease(context);
        Image(Retained::from_raw(image.cast::<CGImage>()).expect("an image"))
    }
}

const DISPLAY: DisplayRect = DisplayRect {
    x: 0.0,
    y: 0.0,
    width: 1600.0,
    height: 900.0,
};
const LIMIT: usize = 360_000;

fn line() -> Vec<Stroke> {
    vec![vec![
        Point { x: 100.0, y: 450.0 },
        Point {
            x: 1500.0,
            y: 450.0,
        },
    ]]
}

#[test]
fn a_retina_capture_becomes_a_bounded_jpeg_of_the_display_s_shape() {
    let picture = render(capture_of(3200, 1800), DISPLAY, &line(), LIMIT).unwrap();
    assert_eq!((picture.width, picture.height), (LONG_EDGE, 900));
    assert_eq!(&picture.jpeg[..3], &[0xFF, 0xD8, 0xFF]);
    assert!(base64_len(picture.jpeg.len()) <= LIMIT);
}

#[test]
fn a_small_capture_is_not_enlarged() {
    let picture = render(capture_of(800, 450), DISPLAY, &line(), LIMIT).unwrap();
    assert_eq!((picture.width, picture.height), (800, 450));
}

#[test]
fn a_picture_that_cannot_fit_the_limit_is_refused_not_sent_oversized() {
    assert!(render(capture_of(3200, 1800), DISPLAY, &line(), 10).is_err());
}

#[test]
fn a_display_with_no_size_is_refused() {
    let empty = DisplayRect {
        width: 0.0,
        ..DISPLAY
    };
    assert!(render(capture_of(100, 100), empty, &line(), LIMIT).is_err());
}

#[test]
fn base64_length_is_exact() {
    for bytes in [0, 1, 2, 3, 4, 100] {
        let encoded = base64::engine::general_purpose::STANDARD.encode(vec![0u8; bytes]);
        assert_eq!(base64_len(bytes), encoded.len());
    }
}

#[test]
fn select_area_encodes_only_the_clipped_retina_crop() {
    let selection = DisplayRect {
        x: -20.0,
        y: 12.0,
        width: 180.0,
        height: 76.0,
    };
    let picture = render_area(capture_of(3200, 1800), DISPLAY, selection, LIMIT).unwrap();
    assert_eq!((picture.width, picture.height), (320, 152));
    assert_eq!(&picture.jpeg[..3], &[0xFF, 0xD8, 0xFF]);
    assert!(base64_len(picture.jpeg.len()) <= LIMIT);
}
