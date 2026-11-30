//! What the coding agent is told about a picture the person drew on: where it is, and where on
//! their computer it was taken. Plain text only, taken from the system when they drew.

use serde::Serialize;

#[cfg(target_os = "macos")]
use std::time::{Duration, Instant};

/// The most characters of an app or window name passed on.
pub const MAX_NAME_CHARS: usize = 160;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Drawing {
    /// The saved picture, for the agent to open.
    pub path: String,
    pub app: String,
    pub window: String,
    pub display: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool: Option<super::ScreenTool>,
}

/// Keep a delegated attachment for its question, including hands-free turns with no key release.
#[cfg(target_os = "macos")]
#[derive(Default)]
pub(super) struct DrawingSlot {
    pending: Option<(Instant, Drawing)>,
    replied_through: Option<Instant>,
}

#[cfg(target_os = "macos")]
impl DrawingSlot {
    pub(super) fn store(&mut self, captured: Instant, drawing: Drawing) -> Option<String> {
        if self.replied_through.is_none_or(|cutoff| captured > cutoff) {
            let new_path = drawing.path.clone();
            self.pending
                .replace((captured, drawing))
                .map(|(_, old)| old.path)
                .filter(|old| old != &new_path)
        } else {
            Some(drawing.path)
        }
    }

    pub(super) fn take_or_expire(&mut self) -> (Option<Drawing>, Option<String>) {
        let Some((captured, drawing)) = self.pending.take() else {
            return (None, None);
        };
        if captured.elapsed() <= Duration::from_secs(30) {
            (Some(drawing), None)
        } else {
            (None, Some(drawing.path))
        }
    }

    #[cfg(test)]
    pub(super) fn take(&mut self) -> Option<Drawing> {
        let (kept, expired) = self.take_or_expire();
        cleanup_orphan(expired);
        kept
    }

    pub(super) fn retire_through(&mut self, cutoff: Instant) -> Option<String> {
        self.replied_through = Some(self.replied_through.map_or(cutoff, |prev| prev.max(cutoff)));
        if self
            .pending
            .as_ref()
            .is_some_and(|(captured, _)| *captured <= cutoff)
        {
            return self.pending.take().map(|(_, old)| old.path);
        }
        None
    }

    pub(super) fn clear(&mut self) -> Option<String> {
        self.pending.take().map(|(_, old)| old.path)
    }
}

#[cfg(target_os = "macos")]
pub(super) fn cleanup_orphan(path: Option<String>) {
    let Some(path) = path else { return };
    let candidate = std::path::Path::new(&path);
    let in_overlay_dir = candidate
        .parent()
        .and_then(|p| p.file_name())
        .is_some_and(|dir| dir == "overlay-drawings");
    let is_drawing_jpg = candidate
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.starts_with("drawing-") && n.ends_with(".jpg"));
    if in_overlay_dir
        && is_drawing_jpg
        && std::fs::symlink_metadata(candidate).is_ok_and(|meta| meta.file_type().is_file())
    {
        let _ = std::fs::remove_file(candidate);
    }
}

/// `text` as one short line: control characters become spaces and the length is bounded, so a
/// window title cannot carry anything but its words into the agent's request.
pub fn clean(text: &str, max_chars: usize) -> String {
    let line: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    line.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max_chars)
        .collect()
}

/// "display 2 of 3": which screen it was, for a person with more than one.
pub fn display_label(index: usize, total: usize) -> String {
    format!("display {index} of {total}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_title_becomes_one_bounded_line() {
        assert_eq!(clean("a\nb\t c\u{7}d", 50), "a b c d");
        assert_eq!(clean("  spaced   out  ", 50), "spaced out");
        assert_eq!(
            clean(&"é".repeat(300), MAX_NAME_CHARS).chars().count(),
            MAX_NAME_CHARS
        );
        assert_eq!(clean("", 5), "");
    }

    #[test]
    fn the_display_is_named_by_position() {
        assert_eq!(display_label(2, 3), "display 2 of 3");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn take_preserves_file_while_overwrite_retire_and_clear_delete_superseded_overlay_drawings() {
        use crate::screen::ink::{store, ScreenTool};

        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("overlay-drawings");
        let save_one = |ms: u64| -> Drawing {
            let path = store::save(&dir, &[0xFF, 0xD8, 0xFF, 0xD9], ms).unwrap();
            Drawing {
                path: path.to_string_lossy().into_owned(),
                app: "Cursor".into(),
                window: "lib.rs".into(),
                display: "display 1 of 1".into(),
                tool: Some(ScreenTool::Pencil),
            }
        };

        let mut slot = DrawingSlot::default();
        let now = Instant::now();

        // Overwrite removes first, keeps second; take() preserves second on disk for coding agent.
        let first = save_one(1_000);
        let first_path = std::path::PathBuf::from(&first.path);
        let second = save_one(1_001);
        let second_path = std::path::PathBuf::from(&second.path);
        assert_eq!(slot.store(now, first), None);
        let evicted = slot.store(now + Duration::from_millis(1), second.clone());
        cleanup_orphan(evicted);
        assert!(!first_path.exists(), "overwritten drawing must be unlinked");
        assert!(second_path.exists());
        assert_eq!(slot.take(), Some(second));
        assert!(
            second_path.exists(),
            "taken drawing must remain on disk for the coding agent"
        );

        // retire_through removes unconsumed drawing.
        let third = save_one(1_002);
        let third_path = std::path::PathBuf::from(&third.path);
        let t3 = now + Duration::from_millis(2);
        assert_eq!(slot.store(t3, third), None);
        cleanup_orphan(slot.retire_through(t3));
        assert!(
            !third_path.exists(),
            "retired unconsumed drawing must be unlinked"
        );

        // clear removes unconsumed drawing, while non-overlay paths are never unlinked.
        let fourth = save_one(1_003);
        let fourth_path = std::path::PathBuf::from(&fourth.path);
        assert_eq!(slot.store(now + Duration::from_millis(3), fourth), None);
        cleanup_orphan(slot.clear());
        assert!(
            !fourth_path.exists(),
            "cleared unconsumed drawing must be unlinked"
        );

        let outside = tmp.path().join("keep.txt");
        std::fs::write(&outside, b"keep").unwrap();
        cleanup_orphan(Some(outside.to_string_lossy().into_owned()));
        assert!(
            outside.exists(),
            "cleanup_orphan must never delete files outside overlay-drawings"
        );
    }
}
