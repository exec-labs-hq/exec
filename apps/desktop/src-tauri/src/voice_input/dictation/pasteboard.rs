//! Paste dictated text without losing what the person had copied.
//!
//! Why: pasting goes through the clipboard, so the clipboard is borrowed for a moment. The
//! person's own contents are saved first and put back afterwards, unless something else wrote to
//! the clipboard in between, in which case the newer copy is theirs to keep. The borrowed text is
//! marked transient so clipboard history tools skip it.
//! How it fits: `insert` calls [`paste_with`] with the keystroke that does the paste.

use std::time::Duration;

/// The clipboard held something too large to save, so it is not borrowed.
const MAX_SAVED_BYTES: usize = 16 << 20;
const MAX_SAVED_ITEMS: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Pasted,
    /// The keystroke could not be sent, or the clipboard would not take the text.
    Failed,
    /// The clipboard is too large to put back, so it was left alone and nothing was pasted.
    TooLarge,
}

/// Borrow the clipboard, run `paste`, wait `settle` for the target to read it, then put the
/// person's clipboard back.
pub fn paste_with(text: &str, paste: impl FnOnce() -> bool, settle: Duration) -> Outcome {
    imp::paste_with(text, paste, settle)
}

/// Put `text` on the clipboard for the person to paste themselves. Not marked transient: they
/// asked for it, and a clipboard history should keep it.
pub fn copy_text(text: &str) -> bool {
    imp::copy_text(text)
}

#[cfg(target_os = "macos")]
mod imp {
    use std::sync::Mutex;
    use std::time::Duration;

    use objc2::rc::Retained;
    use objc2::runtime::ProtocolObject;
    use objc2_app_kit::{
        NSPasteboard, NSPasteboardItem, NSPasteboardTypeString, NSPasteboardWriting,
    };
    use objc2_foundation::{NSArray, NSData, NSString};

    use super::{Outcome, MAX_SAVED_BYTES, MAX_SAVED_ITEMS};

    /// Clipboard managers that honour this convention do not record the item.
    const TRANSIENT_TYPE: &str = "org.nspasteboard.TransientType";

    /// One paste at a time, so two quick takes cannot restore each other's text.
    static PASTING: Mutex<()> = Mutex::new(());

    type SavedItem = Vec<(Retained<NSString>, Retained<NSData>)>;

    /// Every item on the clipboard, with all its types, or `None` when that is too much to keep.
    fn save(board: &NSPasteboard) -> Option<Vec<SavedItem>> {
        let items = board
            .pasteboardItems()
            .map(|items| items.to_vec())
            .unwrap_or_default();
        if items.len() > MAX_SAVED_ITEMS {
            return None;
        }
        let mut bytes = 0_usize;
        let mut saved = Vec::with_capacity(items.len());
        for item in items {
            let mut kept = SavedItem::new();
            for kind in item.types().to_vec() {
                if let Some(data) = item.dataForType(&kind) {
                    bytes += data.len();
                    if bytes > MAX_SAVED_BYTES {
                        return None;
                    }
                    kept.push((kind, data));
                }
            }
            saved.push(kept);
        }
        Some(saved)
    }

    pub(super) fn write(board: &NSPasteboard, items: Vec<Retained<NSPasteboardItem>>) -> bool {
        board.clearContents();
        if items.is_empty() {
            return true;
        }
        let array = NSArray::from_retained_slice(&items);
        // SAFETY: `NSPasteboardItem` conforms to `NSPasteboardWriting`.
        let writing = unsafe {
            Retained::cast_unchecked::<NSArray<ProtocolObject<dyn NSPasteboardWriting>>>(array)
        };
        board.writeObjects(writing.as_ref())
    }

    fn text_item(text: &str, transient: bool) -> Option<Retained<NSPasteboardItem>> {
        let item = NSPasteboardItem::new();
        // SAFETY: `NSPasteboardTypeString` is an AppKit constant.
        if !item.setString_forType(&NSString::from_str(text), unsafe { NSPasteboardTypeString }) {
            return None;
        }
        if transient {
            let marked = item.setData_forType(
                &NSData::with_bytes(&[]),
                &NSString::from_str(TRANSIENT_TYPE),
            );
            if !marked {
                return None;
            }
        }
        Some(item)
    }

    pub(super) fn paste_with(
        text: &str,
        paste: impl FnOnce() -> bool,
        settle: Duration,
    ) -> Outcome {
        let _one_at_a_time = PASTING
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        objc2::rc::autoreleasepool(|_| {
            paste_on(&NSPasteboard::generalPasteboard(), text, paste, settle)
        })
    }

    /// The whole borrow on a given board, so tests can use a private one and never touch the real clipboard.
    pub(super) fn paste_on(
        board: &NSPasteboard,
        text: &str,
        paste: impl FnOnce() -> bool,
        settle: Duration,
    ) -> Outcome {
        let Some(saved) = save(board) else {
            return Outcome::TooLarge;
        };
        let Some(item) = text_item(text, true) else {
            return Outcome::Failed;
        };
        if !write(board, vec![item]) {
            restore(board, saved);
            return Outcome::Failed;
        }
        let ours = board.changeCount();
        let pasted = paste();
        std::thread::sleep(settle);
        // Anything newer than our own write is the person's, and is never overwritten.
        if board.changeCount() == ours {
            restore(board, saved);
        }
        if pasted {
            Outcome::Pasted
        } else {
            Outcome::Failed
        }
    }

    fn restore(board: &NSPasteboard, saved: Vec<SavedItem>) {
        let items = saved
            .into_iter()
            .filter(|kept| !kept.is_empty())
            .map(|kept| {
                let item = NSPasteboardItem::new();
                for (kind, data) in kept {
                    item.setData_forType(&data, &kind);
                }
                item
            })
            .collect();
        write(board, items);
    }

    pub(super) fn copy_text(text: &str) -> bool {
        let _one_at_a_time = PASTING
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        objc2::rc::autoreleasepool(|_| match text_item(text, false) {
            Some(item) => write(&NSPasteboard::generalPasteboard(), vec![item]),
            None => false,
        })
    }
}

#[cfg(not(target_os = "macos"))]
mod imp {
    use std::time::Duration;

    use super::Outcome;

    pub(super) fn paste_with(_: &str, _: impl FnOnce() -> bool, _: Duration) -> Outcome {
        Outcome::Failed
    }

    pub(super) fn copy_text(_: &str) -> bool {
        false
    }
}

#[cfg(all(test, target_os = "macos"))]
#[path = "pasteboard_tests.rs"]
mod tests;
