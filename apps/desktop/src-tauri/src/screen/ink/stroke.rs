//! What the person drew: lines in the display's own points, top-left origin, with hard bounds.
//!
//! Why: the same points paint the live overlay and the screenshot, so the picture always shows
//! what the person saw. A click is not a drawing, so a drag shorter than `MIN_LENGTH` is dropped.

use super::area::Selection;
use super::ScreenTool;
use crate::screen::display_rect::DisplayRect;

/// A place on the display, in logical points from its top-left corner.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

/// One drag of the pointer.
pub type Stroke = Vec<Point>;

/// Most lines kept; later ones are ignored, so one gesture cannot grow without bound.
pub const MAX_STROKES: usize = 24;
/// Most points kept across all lines.
pub const MAX_POINTS: usize = 6_000;
/// A drag whose path is shorter than this, in points, was a click.
pub const MIN_LENGTH: f64 = 12.0;
/// Points closer than this to the last one add nothing a person can see.
const MIN_STEP: f64 = 1.5;

/// What became of a drag when the pointer was lifted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ended {
    Kept,
    Dropped,
    /// There was no drag in progress.
    Nothing,
}

#[derive(Default, Debug)]
pub struct Ink {
    strokes: Vec<Stroke>,
    points: usize,
    open: bool,
    tool: ScreenTool,
    selection: Selection,
}

fn length(stroke: &[Point]) -> f64 {
    stroke
        .windows(2)
        .map(|pair| (pair[1].x - pair[0].x).hypot(pair[1].y - pair[0].y))
        .sum()
}

impl Ink {
    pub(super) fn tool(&self) -> ScreenTool {
        self.tool
    }

    /// Every line, including the one still being drawn.
    pub fn strokes(&self) -> &[Stroke] {
        &self.strokes
    }

    /// Whether a finished line exists. A drag in progress is not yet a drawing.
    pub fn has_drawing(&self) -> bool {
        self.selection.committed().is_some() || self.strokes.len() > usize::from(self.open)
    }

    pub fn clear(&mut self) {
        self.reset(self.tool);
    }

    pub(super) fn reset(&mut self, tool: ScreenTool) {
        *self = Self {
            tool,
            ..Self::default()
        };
    }

    pub(super) fn visible_area(&self) -> Option<DisplayRect> {
        self.selection.visible()
    }

    pub(super) fn committed_area(&self) -> Option<DisplayRect> {
        self.selection.committed()
    }

    /// Start a line at `at`. False when the point is unusable or the bounds are reached.
    pub fn begin(&mut self, at: Point) -> bool {
        if self.tool == ScreenTool::Area {
            return self.selection.begin(at);
        }
        self.end();
        if !at.x.is_finite()
            || !at.y.is_finite()
            || self.strokes.len() >= MAX_STROKES
            || self.points >= MAX_POINTS
        {
            return false;
        }
        self.strokes.push(vec![at]);
        self.points += 1;
        self.open = true;
        true
    }

    /// Extend the line in progress. True when something visible was added.
    pub fn extend(&mut self, to: Point) -> bool {
        if self.tool == ScreenTool::Area {
            return self.selection.extend(to);
        }
        if !self.open || !to.x.is_finite() || !to.y.is_finite() || self.points >= MAX_POINTS {
            return false;
        }
        let Some(stroke) = self.strokes.last_mut() else {
            return false;
        };
        let last = stroke[stroke.len() - 1];
        if (to.x - last.x).hypot(to.y - last.y) < MIN_STEP {
            return false;
        }
        stroke.push(to);
        self.points += 1;
        true
    }

    /// Finish the line in progress, dropping it if it was a click.
    pub fn end(&mut self) -> Ended {
        if self.tool == ScreenTool::Area {
            return match self.selection.end() {
                Some(true) => Ended::Kept,
                Some(false) => Ended::Dropped,
                None => Ended::Nothing,
            };
        }
        if !self.open {
            return Ended::Nothing;
        }
        self.open = false;
        let kept = self.strokes.last().is_some_and(|s| length(s) >= MIN_LENGTH);
        if kept {
            return Ended::Kept;
        }
        if let Some(dropped) = self.strokes.pop() {
            self.points -= dropped.len();
        }
        Ended::Dropped
    }
}

#[cfg(test)]
#[path = "stroke_tests.rs"]
mod tests;
