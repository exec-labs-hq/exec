//! The picture an agent may be shown: its bounds, and the pixel rectangles that are blacked out.
//!
//! Why: text filters alone leave a password field visible in the pixels. Every secure field the
//! accessibility tree names is turned into a rectangle of the output image and painted over
//! BEFORE the picture is encoded, so unmasked pixels never exist outside this computer's memory.
//! A field whose place is unknown or unusable refuses the picture; it is never guessed around.

use super::display_rect::DisplayRect;
use super::reading::Rect;

/// The longest side of the picture an agent gets, in pixels.
pub const MAX_LONG_EDGE: usize = 1280;
/// Extra room painted around each password field, in logical points.
const MASK_MARGIN_POINTS: f64 = 6.0;

/// A rectangle of the output image, in pixels from its top-left corner.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PixelRect {
    pub x: usize,
    pub y: usize,
    pub width: usize,
    pub height: usize,
}

/// A finished picture: JPEG or PNG bytes, base64-encoded, small enough to return in one result.
#[derive(Clone, PartialEq, Eq)]
pub struct RenderedImage {
    pub mime_type: String,
    pub data: String,
    pub width: usize,
    pub height: usize,
}

/// Debug never prints the picture, so a log line or a failed assertion cannot leak it.
impl std::fmt::Debug for RenderedImage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RenderedImage")
            .field("mime_type", &self.mime_type)
            .field("bytes", &self.data.len())
            .field("width", &self.width)
            .field("height", &self.height)
            .finish()
    }
}

/// Output size for a capture of `width` x `height` pixels: the long edge is at most
/// `MAX_LONG_EDGE`, the shape is kept, and a small capture is never enlarged.
pub fn fit(width: usize, height: usize) -> Option<(usize, usize)> {
    fit_within(width, height, MAX_LONG_EDGE)
}

/// Like `fit`, for a picture whose long edge may be up to `max_edge`.
pub fn fit_within(width: usize, height: usize, max_edge: usize) -> Option<(usize, usize)> {
    if width == 0 || height == 0 {
        return None;
    }
    let long = width.max(height);
    if long <= max_edge {
        return Some((width, height));
    }
    // u128 so no usize product can overflow.
    let scale = |side: usize| {
        let scaled = (side as u128 * max_edge as u128).div_ceil(long as u128);
        (scaled as usize).max(1)
    };
    Some((scale(width), scale(height)))
}

/// Whether `rect` can be trusted as the place of a private field.
pub fn is_usable(rect: Rect) -> bool {
    [rect.x, rect.y, rect.width, rect.height]
        .iter()
        .all(|v| v.is_finite())
        && rect.width > 0.0
        && rect.height > 0.0
}

/// The pixels to paint for `secure` fields on a `width` x `height` picture of `display`. A field
/// that lies wholly off this display needs nothing. An unusable rectangle is an error.
pub fn mask_pixels(
    secure: &[Rect],
    display: DisplayRect,
    width: usize,
    height: usize,
) -> Result<Vec<PixelRect>, String> {
    let finite = [display.x, display.y, display.width, display.height]
        .iter()
        .all(|v| v.is_finite());
    if !finite || display.width <= 0.0 || display.height <= 0.0 || width == 0 || height == 0 {
        return Err("The screen has no usable size.".to_owned());
    }
    let (sx, sy) = (width as f64 / display.width, height as f64 / display.height);
    let mut out = Vec::new();
    for rect in secure {
        if !is_usable(*rect) {
            return Err("A private field could not be placed.".to_owned());
        }
        let left = ((rect.x - MASK_MARGIN_POINTS - display.x) * sx)
            .floor()
            .max(0.0);
        let top = ((rect.y - MASK_MARGIN_POINTS - display.y) * sy)
            .floor()
            .max(0.0);
        let right = ((rect.x + rect.width + MASK_MARGIN_POINTS - display.x) * sx)
            .ceil()
            .min(width as f64);
        let bottom = ((rect.y + rect.height + MASK_MARGIN_POINTS - display.y) * sy)
            .ceil()
            .min(height as f64);
        if right > left && bottom > top {
            out.push(PixelRect {
                x: left as usize,
                y: top as usize,
                width: (right - left) as usize,
                height: (bottom - top) as usize,
            });
        }
    }
    Ok(out)
}

#[cfg(test)]
#[path = "picture_tests.rs"]
mod tests;
