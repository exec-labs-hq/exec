//! How the ink looks: the app's primary color with a soft glow, the same on the overlay and in the
//! picture the voice is shown.

/// `--primary` in `ui/styles/index.css`, as 0-1 channels. A test keeps the two in step.
pub const PRIMARY: (f64, f64, f64) = (
    0x7b as f64 / 255.0,
    0x87 as f64 / 255.0,
    0xf5 as f64 / 255.0,
);
/// Width of the line, in display points.
pub const LINE_POINTS: f64 = 3.0;
/// The soft wide line under the core line, as a multiple of `LINE_POINTS`, and how opaque it is.
pub const HALO_WIDTH_FACTOR: f64 = 2.8;
pub const HALO_ALPHA: f64 = 0.22;
/// The glow around the core line: blur radius in display points, and its opacity.
pub const GLOW_BLUR_POINTS: f64 = 9.0;
pub const GLOW_ALPHA: f64 = 0.65;
/// The layer is painted this faintly everywhere, because macOS passes the mouse through a window
/// pixel that is fully clear. One part in a hundred cannot be seen and cannot be clicked through.
pub const HIT_SURFACE_ALPHA: f64 = 0.01;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_ink_is_the_apps_primary_color() {
        let css = include_str!("../../../../ui/styles/index.css");
        let hex = css
            .lines()
            .find_map(|line| line.trim().strip_prefix("--primary: #"))
            .and_then(|rest| rest.strip_suffix(';'))
            .expect("--primary is defined");
        let channel = |i: usize| u8::from_str_radix(&hex[i..i + 2], 16).unwrap() as f64 / 255.0;
        assert_eq!(PRIMARY, (channel(0), channel(2), channel(4)));
    }
}
