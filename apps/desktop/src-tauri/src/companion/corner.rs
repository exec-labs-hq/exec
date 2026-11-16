//! A desktop corner is independent of the companion's compact or expanded dimensions.

use serde::{Deserialize, Serialize};

use super::placement::Area;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Corner {
    TopLeft,
    TopRight,
    BottomLeft,
    #[default]
    BottomRight,
}

impl Corner {
    /// Attach both outer edges to the selected area, growing the window inward.
    /// A window larger than an area starts at that area's origin rather than above or left of it.
    pub fn at(self, size: (i32, i32), (left, top, width, height): Area) -> (i32, i32) {
        let right = left + (width - size.0).max(0);
        let bottom = top + (height - size.1).max(0);
        match self {
            Self::TopLeft => (left, top),
            Self::TopRight => (right, top),
            Self::BottomLeft => (left, bottom),
            Self::BottomRight => (right, bottom),
        }
    }

    /// Choose by the window's center, so changing dimensions cannot change the chosen corner.
    pub fn nearest((x, y): (i32, i32), (left, top, width, height): Area) -> Self {
        let right = i64::from(x) * 2 >= i64::from(left) * 2 + i64::from(width);
        let bottom = i64::from(y) * 2 >= i64::from(top) * 2 + i64::from(height);
        match (right, bottom) {
            (false, false) => Self::TopLeft,
            (true, false) => Self::TopRight,
            (false, true) => Self::BottomLeft,
            (true, true) => Self::BottomRight,
        }
    }
}

#[cfg(test)]
#[path = "corner_tests.rs"]
mod tests;
