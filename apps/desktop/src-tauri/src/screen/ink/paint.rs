//! Paints the lines with CoreGraphics, for the live overlay and for the picture alike.
//!
//! One routine serves both so the picture shows exactly what the person saw: a soft halo, then
//! the core line with a glow, in the app's primary color. `scale` maps display points to the
//! target's pixels; `flip_height` is set for a bitmap, whose origin is the bottom-left.

use std::ffi::c_void;

use core_graphics::geometry::CGSize;

use super::stroke::Stroke;
use super::style::{
    GLOW_ALPHA, GLOW_BLUR_POINTS, HALO_ALPHA, HALO_WIDTH_FACTOR, LINE_POINTS, PRIMARY,
};

/// `kCGLineCapRound` and `kCGLineJoinRound`.
const ROUND: i32 = 1;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGContextSaveGState(context: *mut c_void);
    fn CGContextRestoreGState(context: *mut c_void);
    fn CGContextSetRGBStrokeColor(context: *mut c_void, r: f64, g: f64, b: f64, a: f64);
    fn CGContextSetLineWidth(context: *mut c_void, width: f64);
    fn CGContextSetLineCap(context: *mut c_void, cap: i32);
    fn CGContextSetLineJoin(context: *mut c_void, join: i32);
    fn CGContextBeginPath(context: *mut c_void);
    fn CGContextMoveToPoint(context: *mut c_void, x: f64, y: f64);
    fn CGContextAddLineToPoint(context: *mut c_void, x: f64, y: f64);
    fn CGContextStrokePath(context: *mut c_void);
    fn CGContextSetShadowWithColor(
        context: *mut c_void,
        offset: CGSize,
        blur: f64,
        color: *mut c_void,
    );
    fn CGColorCreateGenericRGB(r: f64, g: f64, b: f64, a: f64) -> *mut c_void;
    fn CGColorRelease(color: *mut c_void);
}

/// Display points to target pixels.
#[derive(Clone, Copy, Debug)]
pub struct Scale {
    pub x: f64,
    pub y: f64,
}

/// Paint `strokes` on `context`, a live CGContext. A line of one point has nothing to show.
///
/// # Safety
/// `context` must be a live CGContext for the whole call.
pub unsafe fn paint(
    context: *mut c_void,
    strokes: &[Stroke],
    scale: Scale,
    flip_height: Option<f64>,
) {
    let at = |p: &super::stroke::Point| {
        let y = p.y * scale.y;
        (p.x * scale.x, flip_height.map_or(y, |h| h - y))
    };
    let draw = |width: f64, alpha: f64, glow: bool| {
        // SAFETY: the caller guarantees `context`; the colour is created and released here.
        unsafe {
            CGContextSaveGState(context);
            CGContextSetLineCap(context, ROUND);
            CGContextSetLineJoin(context, ROUND);
            CGContextSetLineWidth(context, width * scale.x);
            CGContextSetRGBStrokeColor(context, PRIMARY.0, PRIMARY.1, PRIMARY.2, alpha);
            if glow {
                let color = CGColorCreateGenericRGB(PRIMARY.0, PRIMARY.1, PRIMARY.2, GLOW_ALPHA);
                if !color.is_null() {
                    CGContextSetShadowWithColor(
                        context,
                        CGSize::new(0.0, 0.0),
                        GLOW_BLUR_POINTS * scale.x,
                        color,
                    );
                    CGColorRelease(color);
                }
            }
            for stroke in strokes.iter().filter(|s| s.len() >= 2) {
                CGContextBeginPath(context);
                let (x, y) = at(&stroke[0]);
                CGContextMoveToPoint(context, x, y);
                for point in &stroke[1..] {
                    let (x, y) = at(point);
                    CGContextAddLineToPoint(context, x, y);
                }
                CGContextStrokePath(context);
            }
            CGContextRestoreGState(context);
        }
    };
    draw(LINE_POINTS * HALO_WIDTH_FACTOR, HALO_ALPHA, false);
    draw(LINE_POINTS, 1.0, true);
}

#[cfg(test)]
#[path = "paint_tests.rs"]
mod tests;
