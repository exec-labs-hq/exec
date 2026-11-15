//! Where a display is, so a picture of it and the fractions read from it agree.

/// A display's rectangle in logical points, top-left origin, the space windows are placed in.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DisplayRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}
