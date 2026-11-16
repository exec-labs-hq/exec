//! Attach both companion sizes to one of a display's four corners.

#[cfg(test)]
use super::super::corner::Corner;
#[cfg(test)]
use super::super::placement::Area;

#[cfg(test)]
pub(in crate::companion) fn fit(
    remembered: Option<(i32, i32)>,
    size: (i32, i32),
    screens: &[Area],
    fallback: Area,
) -> (i32, i32) {
    let Some(at) = remembered else {
        return Corner::default().at(size, fallback);
    };
    let center = (at.0 + size.0 / 2, at.1 + size.1 / 2);
    // Prefer the center's display when a window straddles two displays. An intersecting display
    // still recovers a partially off-screen old position whose center is just outside its edge.
    let screen = screens
        .iter()
        .find(|&&(x, y, w, h)| {
            center.0 >= x && center.0 < x + w && center.1 >= y && center.1 < y + h
        })
        .or_else(|| {
            screens.iter().find(|&&(x, y, w, h)| {
                at.0 < x + w && at.0 + size.0 > x && at.1 < y + h && at.1 + size.1 > y
            })
        });
    match screen {
        Some(&area) => Corner::nearest(center, area).at(size, area),
        None => Corner::default().at(size, fallback),
    }
}

#[cfg(test)]
pub(in crate::companion) fn resized(
    at: (i32, i32),
    before: (i32, i32),
    after: (i32, i32),
    screens: &[Area],
    fallback: Area,
) -> (i32, i32) {
    fit(Some(centered(at, before, after)), after, screens, fallback)
}

/// Express an origin at another size without changing its center, before corner projection.
pub(in crate::companion) fn centered(
    at: (i32, i32),
    before: (i32, i32),
    after: (i32, i32),
) -> (i32, i32) {
    (
        at.0 + (before.0 - after.0) / 2,
        at.1 + (before.1 - after.1) / 2,
    )
}

#[cfg(test)]
#[path = "launcher_placement_tests.rs"]
mod tests;
