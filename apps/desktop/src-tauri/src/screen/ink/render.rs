//! The picture the voice is shown: the whole display, with the person's drawing on it.
//!
//! The overlay is left out of the capture (it is one of Exec's windows), so the lines are painted
//! onto the pixels here, from the same points, the same way the overlay painted them. Nothing is
//! masked: the person chose what to draw on. The picture lives in memory and is returned as JPEG
//! bytes small enough for the voice host's frame limit.

use super::paint::{paint, Scale};
use super::stroke::Stroke;
use crate::screen::capture::Image;
use crate::screen::display_rect::DisplayRect;
use crate::screen::picture::fit_within;
use crate::screen::render::{compose, image_of, jpeg, own, MAX_CAPTURE_PIXELS, QUALITIES};

/// Longest side of the picture. Enough to read ordinary text, small enough to cost few tokens.
pub const LONG_EDGE: usize = 1_600;

/// A finished picture.
pub struct Inked {
    pub jpeg: Vec<u8>,
    pub width: usize,
    pub height: usize,
}

/// Base64 length of `bytes` bytes.
pub fn base64_len(bytes: usize) -> usize {
    bytes.div_ceil(3) * 4
}

/// `image`, a capture of `display`, scaled to `LONG_EDGE`, with `strokes` painted on, as the best
/// JPEG whose base64 is at most `max_chars`.
pub fn render(
    image: Image,
    display: DisplayRect,
    strokes: &[Stroke],
    max_chars: usize,
) -> Result<Inked, String> {
    if !(display.width > 0.0 && display.height > 0.0) {
        return Err("The screen has no usable size.".to_owned());
    }
    let (source, full_w, full_h) = own(&image);
    if full_w
        .checked_mul(full_h)
        .is_none_or(|n| n > MAX_CAPTURE_PIXELS)
    {
        return Err("The screen is too large to look at safely.".to_owned());
    }
    let (width, height) = fit_within(full_w, full_h, LONG_EDGE)
        .ok_or_else(|| "The screen picture was empty.".to_owned())?;
    let canvas = compose(&source, width, height, &[])?;
    drop(source);
    drop(image);
    let scale = Scale {
        x: width as f64 / display.width,
        y: height as f64 / display.height,
    };
    // SAFETY: `canvas` is a live bitmap context for the whole call.
    unsafe { paint(canvas.0, strokes, scale, Some(height as f64)) };
    let flat = image_of(&canvas)?;
    let bytes = QUALITIES
        .iter()
        .filter_map(|quality| jpeg(&flat, *quality))
        .find(|bytes| base64_len(bytes.len()) <= max_chars)
        .ok_or_else(|| "The screen picture was too large to send.".to_owned())?;
    Ok(Inked {
        jpeg: bytes,
        width,
        height,
    })
}

#[cfg(test)]
#[path = "render_tests.rs"]
mod tests;
