use std::ptr;

use super::*;
use crate::screen::ink::stroke::Point;
use crate::screen::ink::style::PRIMARY;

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
    fn CGBitmapContextGetData(context: *mut c_void) -> *mut u8;
    fn CGBitmapContextGetBytesPerRow(context: *mut c_void) -> usize;
    fn CGContextRelease(context: *mut c_void);
    fn CGContextSetRGBFillColor(context: *mut c_void, r: f64, g: f64, b: f64, a: f64);
    fn CGContextFillRect(context: *mut c_void, rect: core_graphics::geometry::CGRect);
}

const W: usize = 200;
const H: usize = 100;

/// A white canvas, `kCGImageAlphaNoneSkipLast`, with `strokes` painted on it at `scale`.
fn canvas(strokes: &[Vec<Point>], scale: f64) -> (*mut c_void, usize) {
    // SAFETY: plain CoreGraphics calls on objects created and checked here.
    unsafe {
        let space = CGColorSpaceCreateDeviceRGB();
        let context = CGBitmapContextCreate(ptr::null_mut(), W, H, 8, 0, space, 5);
        CGColorSpaceRelease(space);
        assert!(!context.is_null());
        CGContextSetRGBFillColor(context, 1.0, 1.0, 1.0, 1.0);
        CGContextFillRect(
            context,
            core_graphics::geometry::CGRect::new(
                &core_graphics::geometry::CGPoint::new(0.0, 0.0),
                &CGSize::new(W as f64, H as f64),
            ),
        );
        paint(
            context,
            strokes,
            Scale { x: scale, y: scale },
            Some(H as f64),
        );
        (context, CGBitmapContextGetBytesPerRow(context))
    }
}

fn rgb(context: *mut c_void, stride: usize, x: usize, y_from_top: usize) -> [u8; 3] {
    // SAFETY: the bitmap owns `stride * H` bytes and the index is inside them.
    unsafe {
        let at = CGBitmapContextGetData(context).add(y_from_top * stride + x * 4);
        [*at, *at.add(1), *at.add(2)]
    }
}

fn line() -> Vec<Vec<Point>> {
    vec![vec![
        Point { x: 20.0, y: 50.0 },
        Point { x: 180.0, y: 50.0 },
    ]]
}

#[test]
fn the_line_is_the_primary_color_with_a_glow_around_it_and_nothing_elsewhere() {
    let (context, stride) = canvas(&line(), 1.0);
    let core = rgb(context, stride, 100, 50);
    let expect = [PRIMARY.0, PRIMARY.1, PRIMARY.2].map(|c| (c * 255.0).round() as i32);
    for (got, want) in core.iter().zip(expect) {
        assert!(
            (*got as i32 - want).abs() <= 6,
            "core {core:?} vs {expect:?}"
        );
    }
    let glow = rgb(context, stride, 100, 55);
    assert!(
        glow[0] < 250 && glow[0] > core[0],
        "glow {glow:?} is a tint, lighter than the core {core:?}"
    );
    assert_eq!(
        rgb(context, stride, 100, 10),
        [255, 255, 255],
        "far from the line is untouched"
    );
    assert_eq!(
        rgb(context, stride, 5, 50),
        [255, 255, 255],
        "before the line starts is untouched"
    );
    // SAFETY: the context was created by `canvas`.
    unsafe { CGContextRelease(context) };
}

#[test]
fn the_line_is_placed_by_scale_and_from_the_top() {
    // A display half this canvas's size: the point (10, 25) is the pixel (20, 50 from the top).
    let strokes = vec![vec![Point { x: 10.0, y: 25.0 }, Point { x: 90.0, y: 25.0 }]];
    let (context, stride) = canvas(&strokes, 2.0);
    assert!(rgb(context, stride, 100, 50)[0] < 160, "on the line");
    assert_eq!(rgb(context, stride, 100, 90), [255, 255, 255]);
    assert_eq!(
        rgb(context, stride, 100, 10),
        [255, 255, 255],
        "not mirrored to the bottom"
    );
    // SAFETY: the context was created by `canvas`.
    unsafe { CGContextRelease(context) };
}

#[test]
fn a_single_point_paints_nothing() {
    let (context, stride) = canvas(&[vec![Point { x: 50.0, y: 50.0 }]], 1.0);
    assert_eq!(rgb(context, stride, 50, 50), [255, 255, 255]);
    // SAFETY: the context was created by `canvas`.
    unsafe { CGContextRelease(context) };
}
