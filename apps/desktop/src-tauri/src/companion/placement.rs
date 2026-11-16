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

/// The compact tab uses the display edges while leaving the menu bar available.
pub fn launcher_area(screen: Area, usable: Area) -> Area {
    let top_inset = (usable.1 - screen.1).clamp(0, screen.3);
    (
        screen.0,
        screen.1 + top_inset,
        screen.2,
        screen.3 - top_inset,
    )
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
