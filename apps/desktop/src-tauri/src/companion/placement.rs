//! Where the pill goes. Pure arithmetic in logical points, so it can be tested without a screen.

/// A screen area: left, top, width, height.
pub type Area = (i32, i32, i32, i32);

/// A screen's usable rectangle, reported in that screen's own pixels, as logical points.
///
/// Physical pixels are not comparable between screens of different density: a 1x and a 2x screen
/// side by side each report positions in their own pixels. Logical points are one space for all.
pub fn logical_area(position: (i32, i32), size: (u32, u32), scale: f64) -> Area {
    let points = |value: f64| (value / scale).round() as i32;
    (
        points(f64::from(position.0)),
        points(f64::from(position.1)),
        points(f64::from(size.0)),
        points(f64::from(size.1)),
    )
}

/// Gap kept between the pill and the bottom of the usable screen, in points.
const BOTTOM_GAP: i32 = 48;

/// The top-left corner for a window of `size` (width, height).
///
/// The person's last position is kept while any of the window is still on one of the `screens`;
/// otherwise the pill goes bottom-center of `fallback`, so it can never be lost off-screen after a
/// display is unplugged.
pub fn place(
    remembered: Option<(i32, i32)>,
    size: (i32, i32),
    screens: &[Area],
    fallback: Area,
) -> (i32, i32) {
    if let Some((x, y)) = remembered {
        let center = (x + size.0 / 2, y + size.1 / 2);
        if screens.iter().any(|&area| contains(area, center)) {
            return (x, y);
        }
    }
    let (left, top, width, height) = fallback;
    let x = left + (width - size.0) / 2;
    let y = top + height - size.1 - BOTTOM_GAP;
    (x, y.max(top))
}

/// Which side of the pill its menu opens on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MenuSide {
    Above,
    Below,
}

/// Above the pill when its screen has `extra` points of room over it, else below. A pill that is
/// on no known screen gets the menu below, which is where the window already has room to grow.
pub fn menu_side(pill: (i32, i32), size: (i32, i32), extra: i32, screens: &[Area]) -> MenuSide {
    let center = (pill.0 + size.0 / 2, pill.1 + size.1 / 2);
    match screens.iter().find(|&&area| contains(area, center)) {
        Some(&(_, top, _, _)) if pill.1 - extra >= top => MenuSide::Above,
        _ => MenuSide::Below,
    }
}

fn contains((left, top, width, height): Area, (x, y): (i32, i32)) -> bool {
    x >= left && x < left + width && y >= top && y < top + height
}

#[cfg(test)]
#[path = "placement_tests.rs"]
mod tests;
