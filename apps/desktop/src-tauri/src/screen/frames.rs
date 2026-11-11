//! The captures a lesson may draw on: what was captured, and where that screen is.
//!
//! A frame is a number for "that moment on that display". The picture itself is never kept: marks
//! only need to know which display the coordinates are fractions of, and where that display sits.

use std::collections::VecDeque;

/// Captures kept at once. A lesson uses a few; older ones are forgotten so memory stays flat.
const MAX_FRAMES: usize = 16;

/// A display's rectangle in logical points, top-left origin, the space windows are placed in.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DisplayRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Frame {
    pub id: String,
    /// The operating system's number for the display, so marks go to the same one.
    pub display_id: u32,
    pub display: DisplayRect,
}

#[derive(Default)]
pub struct FrameStore {
    frames: VecDeque<Frame>,
    next: u64,
}

impl FrameStore {
    pub fn insert(&mut self, display_id: u32, display: DisplayRect) -> Frame {
        self.next += 1;
        let frame = Frame {
            id: format!("f{}", self.next),
            display_id,
            display,
        };
        if self.frames.len() == MAX_FRAMES {
            self.frames.pop_front();
        }
        self.frames.push_back(frame.clone());
        frame
    }

    pub fn get(&self, id: &str) -> Option<&Frame> {
        self.frames.iter().find(|frame| frame.id == id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RECT: DisplayRect = DisplayRect {
        x: -1920.0,
        y: 0.0,
        width: 1920.0,
        height: 1080.0,
    };

    #[test]
    fn frames_get_distinct_ids_and_remember_where_their_display_is() {
        let mut store = FrameStore::default();
        let a = store.insert(1, RECT);
        let b = store.insert(2, DisplayRect { x: 0.0, ..RECT });
        assert_ne!(a.id, b.id);
        assert_eq!(
            store.get(&a.id).unwrap().display.x,
            -1920.0,
            "a display left of the main one keeps its negative origin"
        );
        assert_eq!((a.display_id, b.display_id), (1, 2));
        assert_eq!(store.get("nope"), None);
    }

    #[test]
    fn only_the_most_recent_frames_are_kept() {
        let mut store = FrameStore::default();
        let first = store.insert(1, RECT);
        for _ in 0..MAX_FRAMES {
            store.insert(1, RECT);
        }
        assert_eq!(store.get(&first.id), None);
        assert_eq!(store.frames.len(), MAX_FRAMES);
    }
}
