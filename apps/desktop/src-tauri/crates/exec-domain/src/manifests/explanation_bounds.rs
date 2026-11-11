//! Bound checks for one value of a board script: a point, a box, an id, some text.
//!
//! Each returns an error naming where the value is (`at`) so the agent can fix exactly that
//! mark. Nothing is clamped or repaired.
use super::explanation::{Point, Rect, MAX_FRAME_ID_CHARS, MAX_LABEL_CHARS, MAX_POINTS};

/// Float slack for `x + width <= 1`, so a rectangle ending exactly on the edge is accepted.
const EPSILON: f64 = 1e-6;
/// Two points closer than this are the same point for drawing purposes.
const MIN_SEGMENT: f64 = 0.005;
const MIN_EXTENT: f64 = 0.001;

pub(super) fn unit(value: f64) -> bool {
    value.is_finite() && (0.0..=1.0).contains(&value)
}

pub(super) fn check_point(point: &Point, at: &str) -> Result<(), String> {
    if unit(point[0]) && unit(point[1]) {
        Ok(())
    } else {
        Err(format!("{at}: points must be between 0 and 1."))
    }
}

fn distance(a: &Point, b: &Point) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

pub(super) fn check_segment(from: &Point, to: &Point, at: &str) -> Result<(), String> {
    check_point(from, at)?;
    check_point(to, at)?;
    if distance(from, to) < MIN_SEGMENT {
        return Err(format!("{at}: \"from\" and \"to\" are the same point."));
    }
    Ok(())
}

pub(super) fn check_corner(
    vertex: &Point,
    from: &Point,
    to: &Point,
    at: &str,
) -> Result<(), String> {
    check_segment(vertex, from, at)?;
    check_segment(vertex, to, at)
}

pub(super) fn check_points(points: &[Point], minimum: usize, at: &str) -> Result<(), String> {
    if points.len() < minimum || points.len() > MAX_POINTS {
        return Err(format!(
            "{at}: needs between {minimum} and {MAX_POINTS} points."
        ));
    }
    points.iter().try_for_each(|point| check_point(point, at))
}

pub(super) fn check_rect(rect: &Rect, at: &str) -> Result<(), String> {
    let [x, y, width, height] = *rect;
    let inside = unit(x)
        && unit(y)
        && width.is_finite()
        && height.is_finite()
        && width >= MIN_EXTENT
        && height >= MIN_EXTENT
        && x + width <= 1.0 + EPSILON
        && y + height <= 1.0 + EPSILON;
    if inside {
        Ok(())
    } else {
        Err(format!(
            "{at}: a rect must be [x, y, width, height] inside 0 to 1."
        ))
    }
}

pub(super) fn check_id(id: &str, max: usize, at: &str) -> Result<(), String> {
    let valid = !id.is_empty()
        && id.len() <= max
        && id
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-');
    if valid {
        Ok(())
    } else {
        Err(format!(
            "{at}: use 1 to {max} characters from a-z, 0-9 and -."
        ))
    }
}

pub(super) fn check_frame_id(id: &str, at: &str) -> Result<(), String> {
    let valid = !id.is_empty()
        && id.len() <= MAX_FRAME_ID_CHARS
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_');
    if valid {
        Ok(())
    } else {
        Err(format!(
            "{at}: frameId must be the id returned by screen_read."
        ))
    }
}

pub(super) fn check_text(text: &str, max: usize, at: &str) -> Result<(), String> {
    if text.trim().is_empty() || text.chars().count() > max || text.chars().any(char::is_control) {
        return Err(format!(
            "{at}: text must be 1 to {max} printable characters."
        ));
    }
    Ok(())
}

pub(super) fn check_optional_label(label: &Option<String>, at: &str) -> Result<(), String> {
    label
        .as_deref()
        .map_or(Ok(()), |text| check_text(text, MAX_LABEL_CHARS, at))
}
